/**
 * QA-6C2 — QA-BL-442 (approved policy): authorized, audited integration disconnection and reconnection, securely
 * removing obsolete credentials.
 *  - POST .../integrations/:id/disconnect (organization:update, like enable/disable) unsets the stored signing secret and
 *    clears the provider configuration, marks the connection `disconnected` (who/when), fails its pending deliveries and
 *    writes an `integration_connection_disconnected` audit row without any secret or URL.
 *  - A disconnected connection never blocks a new connection for its provider (a disabled one does, QA-BL-420).
 *  - POST .../integrations/:id/reconnect re-configures it with fresh configuration, validated by the same provider
 *    check as enable (422 INTEGRATION_VALIDATION_FAILED), issues a NEW signing secret once, and is audited.
 * Webhook targets are a local 127.0.0.1 receiver; no real network.
 */
jest.mock('express-rate-limit', () => require('../helpers/rateLimitPassthrough'));

import http from 'http';
import { AddressInfo } from 'net';
import { Types } from 'mongoose';
import { api } from '../helpers/app';
import { as, companyWithStaff } from './fixtures';
import EmployerIntegrationConnection from '../../../src/models/EmployerIntegrationConnection.model';
import EmployerIntegrationDelivery from '../../../src/models/EmployerIntegrationDelivery.model';
import { OrganizationProvisioningAudit, OrganizationProvisioningAction } from '../../../src/models/OrganizationProvisioningAudit.model';

let receiver: http.Server;
let receiverUrl: string;
beforeAll(async () => {
  receiver = http.createServer((req, res) => {
    req.resume();
    req.on('end', () => {
      res.writeHead(200);
      res.end('{}');
    });
  });
  await new Promise<void>((resolve) => receiver.listen(0, '127.0.0.1', resolve));
  receiverUrl = `http://127.0.0.1:${(receiver.address() as AddressInfo).port}/hook?token=qa-url-token`;
});
afterAll(async () => {
  await new Promise<void>((resolve) => receiver.close(() => resolve()));
});
afterEach(() => jest.restoreAllMocks());

type Ctx = Awaited<ReturnType<typeof companyWithStaff>>;
const audits = (orgId: string, action: OrganizationProvisioningAction) =>
  OrganizationProvisioningAudit.find({ organizationId: orgId, action }).sort({ createdAt: 1, _id: 1 }).lean();
const rawDoc = (id: string) => EmployerIntegrationConnection.collection.findOne({ _id: new Types.ObjectId(id) });

async function webhookConnection(ctx: Ctx, name = 'Hook'): Promise<{ id: string; secret: string }> {
  const res = await api().post(`${ctx.base}/integrations`).set(as(ctx.staff.owner)).send({ type: 'webhook', provider: 'generic', name, config: { baseUrl: receiverUrl, enabledEventTypes: ['candidate.created'] } });
  expect(res.status).toBe(201);
  expect(res.body.data.signingSecret).toEqual(expect.any(String));
  return { id: res.body.data.id, secret: res.body.data.signingSecret };
}

describe('QA-BL-442 (QA-6C2 approved policy) — integration disconnect', () => {
  it('[TC-QA6C2-POL-020] QA-BL-442: only organization:update roles can disconnect; recruiter, member, outsider and another organization are refused and nothing changes', async () => {
    const ctx = await companyWithStaff();
    const other = await companyWithStaff();
    const { id } = await webhookConnection(ctx);
    for (const who of [ctx.staff.recruiter, ctx.staff.member]) {
      const res = await api().post(`${ctx.base}/integrations/${id}/disconnect`).set(as(who));
      expect({ status: res.status, message: res.body.message }).toEqual({ status: 403, message: 'You do not have permission to perform this action' });
    }
    expect((await api().post(`${ctx.base}/integrations/${id}/disconnect`).set(as(ctx.outsider))).status).toBe(403);
    // Another organization's owner cannot reach this connection through their own organization.
    expect((await api().post(`${other.base}/integrations/${id}/disconnect`).set(as(other.staff.owner))).status).toBe(404);
    const doc = await rawDoc(id);
    expect(doc!.status).toBe('active');
    expect(doc!.secretConfigEncrypted).toEqual(expect.any(String));
    expect(await audits(ctx.orgId, 'integration_connection_disconnected')).toHaveLength(0);
  });

  it('[TC-QA6C2-POL-021] QA-BL-442: disconnect removes the secret and configuration from the stored document, keeps an audit row without secrets, fails pending deliveries, and a repeat is 409', async () => {
    const ctx = await companyWithStaff();
    const { id, secret } = await webhookConnection(ctx);
    const pending = await EmployerIntegrationDelivery.create({
      organizationId: ctx.organization._id,
      connectionId: new Types.ObjectId(id),
      integrationEventId: new Types.ObjectId(),
      deliveryVersion: 'qa-6c2',
      status: 'pending',
      attemptCount: 0,
      nextAttemptAt: new Date(),
    } as Record<string, unknown>);

    const res = await api().post(`${ctx.base}/integrations/${id}/disconnect`).set(as(ctx.staff.admin));
    expect(res.status).toBe(200);
    expect(res.body.message).toBe('Integration connection disconnected. Its stored credentials were removed.');
    expect(res.body.data).toMatchObject({ id, status: 'disconnected', previousStatus: 'active', hasSigningSecret: false, config: {} });
    expect(res.body.data.disconnectedAt).toEqual(expect.any(String));
    const body = JSON.stringify(res.body);
    expect(body).not.toContain(secret);
    expect(body).not.toContain('qa-url-token');

    const doc = await rawDoc(id);
    expect(doc).not.toHaveProperty('secretConfigEncrypted');
    expect(doc!.config).toEqual({});
    expect(doc!.status).toBe('disconnected');
    expect(String(doc!.disconnectedByMembershipId)).toBe(ctx.staff.admin.member._id.toString());
    expect(JSON.stringify(doc)).not.toContain('qa-url-token');

    const read = await api().get(`${ctx.base}/integrations/${id}`).set(as(ctx.staff.owner));
    expect(read.status).toBe(200);
    expect(read.body.data).toMatchObject({ status: 'disconnected', hasSigningSecret: false });
    expect(JSON.stringify(read.body)).not.toContain('qa-url-token');

    expect(await EmployerIntegrationDelivery.findById(pending._id).lean()).toMatchObject({ status: 'failed', errorMessage: 'Connection was disconnected.' });

    const rows = await audits(ctx.orgId, 'integration_connection_disconnected');
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ status: 'success', actorUserId: ctx.staff.admin.user._id });
    expect(rows[0].metadata).toMatchObject({
      connectionId: id,
      provider: 'generic',
      connectionType: 'webhook',
      previousStatus: 'active',
      hadSigningSecret: true,
      clearedConfigFields: ['baseUrl', 'enabledEventTypes'],
      outcome: 'disconnected',
      failedPendingDeliveries: 1,
      actorMembershipId: ctx.staff.admin.member._id.toString(),
    });
    const auditJson = JSON.stringify(rows[0]);
    expect(auditJson).not.toContain(secret);
    expect(auditJson).not.toContain('qa-url-token');

    const again = await api().post(`${ctx.base}/integrations/${id}/disconnect`).set(as(ctx.staff.owner));
    expect(again.status).toBe(409);
    expect(again.body.code).toBe('INTEGRATION_ALREADY_DISCONNECTED');
    // A disconnected connection cannot be edited, disabled, enabled or test-sent.
    for (const [method, path, code] of [
      ['patch', '', 'INTEGRATION_DISCONNECTED'],
      ['post', '/disable', 'INTEGRATION_DISCONNECTED'],
      ['post', '/enable', 'INTEGRATION_NOT_DISABLED'],
      ['post', '/test', 'INTEGRATION_DISCONNECTED'],
    ] as const) {
      const r = await (api() as any)[method](`${ctx.base}/integrations/${id}${path}`).set(as(ctx.staff.owner)).send({ name: 'x', regenerateSecret: true });
      expect({ path, status: r.status, code: r.body.code }).toEqual({ path, status: 409, code });
    }
    // Validate never brings it back either.
    expect((await api().post(`${ctx.base}/integrations/${id}/validate`).set(as(ctx.staff.owner))).body.data.status).toBe('disconnected');
    expect((await rawDoc(id))).not.toHaveProperty('secretConfigEncrypted');
  });

  it('[TC-QA6C2-POL-022] QA-BL-442: a disconnected connection (even a disabled one whose provider never validates) unblocks creating a new connection for that provider; other organizations are unaffected', async () => {
    const ctx = await companyWithStaff();
    const other = await companyWithStaff();
    const ats = await api().post(`${ctx.base}/integrations`).set(as(ctx.staff.owner)).send({ type: 'ats', provider: 'greenhouse', name: 'Greenhouse', config: { externalAccountId: 'acct-1' } });
    expect(ats.status).toBe(201);
    const atsId = ats.body.data.id as string;
    const otherAts = await api().post(`${other.base}/integrations`).set(as(other.staff.owner)).send({ type: 'ats', provider: 'greenhouse', name: 'Greenhouse', config: { externalAccountId: 'acct-2' } });
    await api().post(`${ctx.base}/integrations/${atsId}/disable`).set(as(ctx.staff.owner)).expect(200);
    expect((await api().post(`${ctx.base}/integrations/${atsId}/enable`).set(as(ctx.staff.owner))).status).toBe(422);
    const blocked = await api().post(`${ctx.base}/integrations`).set(as(ctx.staff.owner)).send({ type: 'ats', provider: 'greenhouse', name: 'Greenhouse 2' });
    expect(blocked.body.code).toBe('INTEGRATION_PROVIDER_DISABLED');

    const disc = await api().post(`${ctx.base}/integrations/${atsId}/disconnect`).set(as(ctx.staff.owner));
    expect(disc.status).toBe(200);
    expect(disc.body.data).toMatchObject({ status: 'disconnected', previousStatus: 'disabled' });

    const created = await api().post(`${ctx.base}/integrations`).set(as(ctx.staff.owner)).send({ type: 'ats', provider: 'greenhouse', name: 'Greenhouse 2', config: { externalAccountId: 'acct-3' } });
    expect(created.status).toBe(201);
    expect((await EmployerIntegrationConnection.findById(otherAts.body.data.id).lean())).toMatchObject({ status: 'active', config: { externalAccountId: 'acct-2' } });
    const list = await api().get(`${ctx.base}/integrations`).set(as(ctx.staff.owner));
    expect(list.body.data.connections.map((c: { status: string }) => c.status).sort()).toEqual(['active', 'disconnected']);
  });
});

describe('QA-BL-442 (QA-6C2 approved policy) — integration reconnect', () => {
  it('[TC-QA6C2-POL-023] QA-BL-442: reconnect validates the fresh configuration (422 keeps it disconnected), then activates it with a NEW signing secret shown once; audited; recruiters are refused', async () => {
    const ctx = await companyWithStaff();
    const { id, secret } = await webhookConnection(ctx);
    await api().post(`${ctx.base}/integrations/${id}/disconnect`).set(as(ctx.staff.owner)).expect(200);

    expect((await api().post(`${ctx.base}/integrations/${id}/reconnect`).set(as(ctx.staff.recruiter)).send({ config: { baseUrl: receiverUrl } })).status).toBe(403);

    const missing = await api().post(`${ctx.base}/integrations/${id}/reconnect`).set(as(ctx.staff.owner)).send({});
    expect(missing.status).toBe(422);
    expect(missing.body).toMatchObject({ code: 'INTEGRATION_VALIDATION_FAILED', message: 'Integration validation failed: not_configured' });
    expect((await rawDoc(id))!.status).toBe('disconnected');

    const ok = await api().post(`${ctx.base}/integrations/${id}/reconnect`).set(as(ctx.staff.admin)).send({ name: 'Hook v2', config: { baseUrl: receiverUrl } });
    expect(ok.status).toBe(200);
    expect(ok.body.data).toMatchObject({ id, status: 'active', name: 'Hook v2', available: true, previousStatus: 'disconnected', hasSigningSecret: true });
    expect(ok.body.data.signingSecret).toEqual(expect.any(String));
    expect(ok.body.data.signingSecret).not.toBe(secret);
    const doc = await rawDoc(id);
    expect(doc!.secretConfigEncrypted).toEqual(expect.any(String));
    expect(doc).not.toHaveProperty('disconnectedAt');
    // Shown once: never in a later read.
    expect(JSON.stringify((await api().get(`${ctx.base}/integrations/${id}`).set(as(ctx.staff.owner))).body)).not.toContain(ok.body.data.signingSecret);

    const rows = await audits(ctx.orgId, 'integration_connection_reconnected');
    expect(rows.map((r) => `${r.status}:${(r.metadata as Record<string, unknown>).outcome}`)).toEqual(['failed:validation_failed', 'success:reconnected']);
    expect(rows[1].metadata).toMatchObject({ provider: 'generic', previousStatus: 'disconnected', issuedSigningSecret: true, validation: { available: true } });
    expect(JSON.stringify(rows)).not.toContain(ok.body.data.signingSecret);

    const notDisconnected = await api().post(`${ctx.base}/integrations/${id}/reconnect`).set(as(ctx.staff.owner)).send({ config: { baseUrl: receiverUrl } });
    expect(notDisconnected.status).toBe(409);
    expect(notDisconnected.body.code).toBe('INTEGRATION_NOT_DISCONNECTED');
  });

  it('[TC-QA6C2-POL-024] QA-BL-442: reconnect follows the QA-BL-420 rule (409 while another connection for the provider is disabled) and the SSRF check', async () => {
    const ctx = await companyWithStaff();
    const first = await webhookConnection(ctx, 'First');
    await api().post(`${ctx.base}/integrations/${first.id}/disconnect`).set(as(ctx.staff.owner)).expect(200);
    const second = await webhookConnection(ctx, 'Second');
    await api().post(`${ctx.base}/integrations/${second.id}/disable`).set(as(ctx.staff.owner)).expect(200);

    const blocked = await api().post(`${ctx.base}/integrations/${first.id}/reconnect`).set(as(ctx.staff.owner)).send({ config: { baseUrl: receiverUrl } });
    expect(blocked.status).toBe(409);
    expect(blocked.body).toMatchObject({ code: 'INTEGRATION_PROVIDER_DISABLED', errors: { disabledConnectionId: second.id } });

    await api().post(`${ctx.base}/integrations/${second.id}/disconnect`).set(as(ctx.staff.owner)).expect(200);
    const unsafe = await api().post(`${ctx.base}/integrations/${first.id}/reconnect`).set(as(ctx.staff.owner)).send({ config: { baseUrl: 'http://10.0.0.5/hook' } });
    expect(unsafe.status).toBeGreaterThanOrEqual(400);
    expect(unsafe.status).toBeLessThan(500);
    expect((await rawDoc(first.id))!.status).toBe('disconnected');
    expect((await api().post(`${ctx.base}/integrations/${first.id}/reconnect`).set(as(ctx.staff.owner)).send({ config: { baseUrl: receiverUrl } })).status).toBe(200);
  });
});
