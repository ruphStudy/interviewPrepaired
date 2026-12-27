/**
 * QA Phase 2 (group H, M13) — employer integrations (31D/31E): connection
 * CRUD, secret handling, SSRF-safe endpoint validation, provider adapters,
 * signed test webhooks and the delivery outbox (fan-out, retry, idempotency).
 *
 * The external boundary is replaced by a local HTTP receiver on 127.0.0.1
 * (loopback endpoints are allowed outside production; the QA network guard
 * blocks everything else). Named ATS/calendar vendors have no real adapter
 * in the product and are verified as honest `provider_not_implemented`.
 */
import crypto from 'crypto';
import http from 'http';
import { AddressInfo } from 'net';
import { Types } from 'mongoose';
import { api } from '../helpers/app';
import { addMember, authHeader, createOrganization, createUserWithToken, tokenFor } from '../helpers/factories';
import { OrganizationMemberRole } from '../../../src/constants/organizationMember';
import { OrganizationType } from '../../../src/constants/organization';
import { IOrganization } from '../../../src/models/Organization.model';
import EmployerIntegrationConnection from '../../../src/models/EmployerIntegrationConnection.model';
import EmployerIntegrationDelivery from '../../../src/models/EmployerIntegrationDelivery.model';
import { decryptSecret } from '../../../src/utils/integrationSecretEncryption';
import { employerIntegrationEventService } from '../../../src/services/EmployerIntegrationEventService';

interface Received {
  headers: http.IncomingHttpHeaders;
  body: string;
  path: string;
}

let receiver: http.Server;
let receiverUrl: string;
const received: Received[] = [];
/** Status the receiver answers with, per path (default 200). */
const statusByPath = new Map<string, number>();

const intPath = (orgId: string) => `/api/v1/organizations/${orgId}/integrations`;

let org: IOrganization;
let ownerToken: string;
let adminToken: string;
let recruiterToken: string;
let memberToken: string;
let otherOrg: IOrganization;
let otherOwnerToken: string;

beforeAll(async () => {
  receiver = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      const path = req.url ?? '/';
      received.push({ headers: req.headers, body: Buffer.concat(chunks).toString('utf8'), path });
      res.writeHead(statusByPath.get(path) ?? 200, { 'Content-Type': 'application/json' });
      res.end('{}');
    });
  });
  await new Promise<void>((resolve) => receiver.listen(0, '127.0.0.1', resolve));
  receiverUrl = `http://127.0.0.1:${(receiver.address() as AddressInfo).port}`;

  const a = await createOrganization({ type: OrganizationType.COMPANY });
  org = a.organization;
  ownerToken = await tokenFor(a.owner);
  const admin = await createUserWithToken({ label: 'intg-admin' });
  await addMember(org, admin.user, OrganizationMemberRole.ADMIN);
  adminToken = admin.token;
  const recruiter = await createUserWithToken({ label: 'intg-recruiter' });
  await addMember(org, recruiter.user, OrganizationMemberRole.RECRUITER);
  recruiterToken = recruiter.token;
  const member = await createUserWithToken({ label: 'intg-member' });
  await addMember(org, member.user, OrganizationMemberRole.MEMBER);
  memberToken = member.token;
  const b = await createOrganization({ type: OrganizationType.COMPANY });
  otherOrg = b.organization;
  otherOwnerToken = await tokenFor(b.owner);
});

afterAll(async () => {
  await new Promise<void>((resolve) => receiver.close(() => resolve()));
});

async function waitFor<T>(probe: () => Promise<T | null | undefined>, timeoutMs = 5000): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await probe();
    if (value) return value;
    if (Date.now() > deadline) throw new Error('waitFor timed out');
    await new Promise((r) => setTimeout(r, 50));
  }
}

const verifySignature = (secret: string, r: Received): boolean => {
  const expected = `sha256=${crypto.createHmac('sha256', secret).update(`${r.headers['x-enterskill-timestamp']}.${r.body}`).digest('hex')}`;
  return r.headers['x-enterskill-signature'] === expected;
};

async function createWebhook(path: string, extra: Record<string, unknown> = {}, token = ownerToken, orgId = org._id.toString()): Promise<{ id: string; secret: string }> {
  const res = await api()
    .post(intPath(orgId))
    .set(authHeader(token))
    .send({ type: 'webhook', provider: 'generic', name: `Hook ${path}`, config: { baseUrl: `${receiverUrl}${path}`, ...extra } })
    .expect(201);
  return { id: res.body.data.id, secret: res.body.data.signingSecret };
}

describe('Connection CRUD and secret handling (31D)', () => {
  let hookId: string;
  let secret: string;

  it('[TC-INTG-001] owner creates a generic webhook; the signing secret is returned once and stored only encrypted', async () => {
    const res = await api()
      .post(intPath(org._id.toString()))
      .set(authHeader(ownerToken))
      .send({ type: 'webhook', provider: 'generic', name: '  Pipeline hook  ', config: { baseUrl: `${receiverUrl}/crud`, enabledEventTypes: ['report_ready', 'report_ready'] }, secretConfigEncrypted: 'client-value' })
      .expect(201);
    const data = res.body.data;
    expect(data).toMatchObject({ type: 'webhook', provider: 'generic', name: 'Pipeline hook', status: 'active', hasSigningSecret: true, connectionVersion: 'employer-integration-v1' });
    expect(data.config).toMatchObject({ baseUrl: `${receiverUrl}/crud`, enabledEventTypes: ['report_ready'] });
    expect(data.signingSecret).toMatch(/^[0-9a-f]{64}$/);
    expect(data).not.toHaveProperty('secretConfigEncrypted');
    hookId = data.id;
    secret = data.signingSecret;
    const row = await EmployerIntegrationConnection.findById(hookId).select('+secretConfigEncrypted').lean();
    expect(row?.secretConfigEncrypted).not.toContain(secret);
    expect(decryptSecret(row!.secretConfigEncrypted!)).toBe(secret);
  });

  it('[TC-INTG-002] list and detail never expose the secret (plaintext or encrypted) to any role', async () => {
    const encrypted = (await EmployerIntegrationConnection.findById(hookId).select('+secretConfigEncrypted').lean())!.secretConfigEncrypted!;
    for (const token of [ownerToken, recruiterToken, memberToken]) {
      const list = await api().get(intPath(org._id.toString())).set(authHeader(token)).expect(200);
      const one = await api().get(`${intPath(org._id.toString())}/${hookId}`).set(authHeader(token)).expect(200);
      const text = JSON.stringify([list.body, one.body]);
      expect(text).not.toContain(secret);
      expect(text).not.toContain(encrypted);
      expect(one.body.data.hasSigningSecret).toBe(true);
    }
  });

  it('[TC-INTG-003] PATCH without regenerateSecret updates config but returns no secret; with it, a new secret replaces the old one', async () => {
    const plain = await api().patch(`${intPath(org._id.toString())}/${hookId}`).set(authHeader(adminToken)).send({ name: 'Renamed hook' }).expect(200);
    expect(plain.body.data.name).toBe('Renamed hook');
    expect(plain.body.data).not.toHaveProperty('signingSecret');
    const regen = await api().patch(`${intPath(org._id.toString())}/${hookId}`).set(authHeader(ownerToken)).send({ regenerateSecret: true }).expect(200);
    const newSecret = regen.body.data.signingSecret;
    expect(newSecret).toMatch(/^[0-9a-f]{64}$/);
    expect(newSecret).not.toBe(secret);
    const row = await EmployerIntegrationConnection.findById(hookId).select('+secretConfigEncrypted').lean();
    expect(decryptSecret(row!.secretConfigEncrypted!)).toBe(newSecret);
    secret = newSecret;
  });

  it('[TC-INTG-004] invalid connections are rejected with 400 and nothing is stored (type, provider, name, unsafe URLs)', async () => {
    const before = await EmployerIntegrationConnection.countDocuments({});
    const cases: Array<[Record<string, unknown>, string]> = [
      [{ type: 'ftp', provider: 'generic', name: 'x' }, 'Validation Error'],
      [{ type: 'webhook', provider: 'acme', name: 'x' }, 'Validation Error'],
      [{ type: 'webhook', provider: 'generic', name: '   ' }, 'Validation Error'],
      [{ type: 'webhook', provider: 'generic', name: 'x', config: 'http://127.0.0.1' }, 'Validation Error'],
      [{ type: 'webhook', provider: 'generic', name: 'x', config: { baseUrl: 'not a url' } }, 'Invalid URL'],
      [{ type: 'webhook', provider: 'generic', name: 'x', config: { baseUrl: 'ftp://127.0.0.1/hook' } }, 'URL must use http or https'],
      [{ type: 'webhook', provider: 'generic', name: 'x', config: { baseUrl: 'http://qa-user:qa-fake@hooks.example.com/hook' } }, 'URL must not contain embedded credentials'],
      [{ type: 'webhook', provider: 'generic', name: 'x', config: { baseUrl: 'http://10.0.0.5/hook' } }, 'This URL resolves to a disallowed network address'],
      [{ type: 'webhook', provider: 'generic', name: 'x', config: { baseUrl: 'http://169.254.169.254/latest/meta-data' } }, 'This URL resolves to a disallowed network address'],
      [{ type: 'ats', provider: 'custom', name: 'x', config: { baseUrl: 'http://192.168.1.10/ats' } }, 'This URL resolves to a disallowed network address'],
    ];
    for (const [body, message] of cases) {
      const res = await api().post(intPath(org._id.toString())).set(authHeader(ownerToken)).send(body);
      expect({ status: res.status, message: res.body.message }).toEqual({ status: 400, message });
    }
    expect(await EmployerIntegrationConnection.countDocuments({})).toBe(before);
  });

  it('[TC-INTG-005] only organization:update roles manage integrations: recruiter and member can read but not create/update/disable/test', async () => {
    await api().post(intPath(org._id.toString())).set(authHeader(recruiterToken)).send({ type: 'webhook', provider: 'generic', name: 'r' }).expect(403);
    await api().patch(`${intPath(org._id.toString())}/${hookId}`).set(authHeader(recruiterToken)).send({ name: 'r' }).expect(403);
    await api().post(`${intPath(org._id.toString())}/${hookId}/disable`).set(authHeader(memberToken)).expect(403);
    await api().post(`${intPath(org._id.toString())}/${hookId}/test`).set(authHeader(recruiterToken)).expect(403);
    await api().post(`${intPath(org._id.toString())}/${hookId}/validate`).set(authHeader(recruiterToken)).expect(403);
    await api().get(`${intPath(org._id.toString())}/${hookId}/deliveries`).set(authHeader(memberToken)).expect(200);
    expect((await EmployerIntegrationConnection.findById(hookId).lean())?.name).toBe('Renamed hook');
  });

  it('[TC-INTG-006] org B cannot read, update, test, validate or disable org A connections (404 through its own path)', async () => {
    const base = `${intPath(otherOrg._id.toString())}/${hookId}`;
    await api().get(base).set(authHeader(otherOwnerToken)).expect(404);
    await api().patch(base).set(authHeader(otherOwnerToken)).send({ regenerateSecret: true }).expect(404);
    await api().post(`${base}/test`).set(authHeader(otherOwnerToken)).expect(404);
    await api().post(`${base}/validate`).set(authHeader(otherOwnerToken)).expect(404);
    await api().post(`${base}/disable`).set(authHeader(otherOwnerToken)).expect(404);
    await api().get(`${base}/deliveries`).set(authHeader(otherOwnerToken)).expect(404);
    const list = await api().get(intPath(otherOrg._id.toString())).set(authHeader(otherOwnerToken)).expect(200);
    expect(list.body.data.connections).toEqual([]);
    expect((await EmployerIntegrationConnection.findById(hookId).lean())?.status).toBe('active');
  });

  it('[TC-INTG-007] malformed and unknown connection ids are 400 and 404', async () => {
    await api().get(`${intPath(org._id.toString())}/not-an-id`).set(authHeader(ownerToken)).expect(400);
    await api().get(`${intPath(org._id.toString())}/${new Types.ObjectId().toString()}`).set(authHeader(ownerToken)).expect(404);
  });

  it('[TC-INTG-008] a signed test event reaches the endpoint with an HMAC the employer can verify using the shown secret', async () => {
    received.length = 0;
    const res = await api().post(`${intPath(org._id.toString())}/${hookId}/test`).set(authHeader(ownerToken)).expect(200);
    expect(res.body.data).toEqual({ success: true, responseStatus: 200 });
    expect(received).toHaveLength(1);
    const hit = received[0];
    expect(hit.path).toBe('/crud');
    expect(hit.headers['x-enterskill-event']).toBe('integration.test');
    expect(verifySignature(secret, hit)).toBe(true);
    const payload = JSON.parse(hit.body);
    expect(payload).toMatchObject({ type: 'integration.test', organizationId: org._id.toString(), data: {} });
  });

  it('[TC-INTG-009] a failing endpoint is reported honestly by the test action (no fake success)', async () => {
    statusByPath.set('/down', 503);
    const { id } = await createWebhook('/down');
    const res = await api().post(`${intPath(org._id.toString())}/${id}/test`).set(authHeader(ownerToken)).expect(200);
    expect(res.body.data).toEqual({ success: false, responseStatus: 503, errorMessage: 'Endpoint responded with status 503' });
  });
});

describe('Provider adapters and validation (31D/31E)', () => {
  it('[TC-INTG-010] named ATS/calendar vendors are honest stubs: validate never reports success (ATS provider_not_implemented, calendar not_configured) and marks the connection error', async () => {
    const cases: Array<[Record<string, unknown>, string]> = [
      [{ type: 'ats', provider: 'greenhouse', name: 'GH', config: { externalAccountId: 'acct-1' } }, 'provider_not_implemented'],
      [{ type: 'calendar', provider: 'google_calendar', name: 'GCal', config: { calendarId: 'primary' } }, 'not_configured'],
    ];
    for (const [body, reason] of cases) {
      const created = await api().post(intPath(org._id.toString())).set(authHeader(ownerToken)).send(body).expect(201);
      expect(created.body.data).not.toHaveProperty('signingSecret');
      expect(created.body.data.hasSigningSecret).toBe(false);
      const v = await api().post(`${intPath(org._id.toString())}/${created.body.data.id}/validate`).set(authHeader(ownerToken)).expect(200);
      expect(v.body.data).toMatchObject({ available: false, reason, status: 'error', lastError: reason });
      const t = await api().post(`${intPath(org._id.toString())}/${created.body.data.id}/test`).set(authHeader(ownerToken)).expect(200);
      expect(t.body.data).toEqual({ success: false, errorMessage: 'provider_not_implemented' });
    }
  });

  it('[TC-INTG-011] a configured generic webhook validates as available; one without an endpoint is not_configured', async () => {
    const { id } = await createWebhook('/validate');
    const ok = await api().post(`${intPath(org._id.toString())}/${id}/validate`).set(authHeader(adminToken)).expect(200);
    expect(ok.body.data).toMatchObject({ available: true, reason: 'ok', status: 'active' });
    expect(ok.body.data.lastValidatedAt).toBeTruthy();
    const bare = await api().post(intPath(org._id.toString())).set(authHeader(ownerToken)).send({ type: 'webhook', provider: 'generic', name: 'No URL' }).expect(201);
    expect(bare.body.data.hasSigningSecret).toBe(false);
    const nc = await api().post(`${intPath(org._id.toString())}/${bare.body.data.id}/validate`).set(authHeader(ownerToken)).expect(200);
    expect(nc.body.data).toMatchObject({ available: false, reason: 'not_configured', status: 'error' });
  });

  it('[TC-INTG-012] institute organizations cannot use integrations (400)', async () => {
    const inst = await createOrganization({ type: OrganizationType.INSTITUTE });
    const res = await api().get(intPath(inst.organization._id.toString())).set(authHeader(await tokenFor(inst.owner))).expect(400);
    expect(res.body.message).toBe('This organization is not a company');
  });
});

describe('Delivery outbox (31D)', () => {
  it('[TC-INTG-013] an emitted milestone fans out to every eligible active webhook, delivers a signed bounded payload and records it', async () => {
    const orgB = await createOrganization({ type: OrganizationType.COMPANY });
    const token = await tokenFor(orgB.owner);
    const all = await createWebhook('/fan-all', {}, token, orgB.organization._id.toString());
    await createWebhook('/fan-filtered', { enabledEventTypes: ['report_ready'] }, token, orgB.organization._id.toString());
    received.length = 0;
    const applicationId = new Types.ObjectId();
    await employerIntegrationEventService.emitEvent({ organizationId: orgB.organization._id, eventType: 'application_created', applicationId, data: { status: 'applied' } });

    const delivery = await waitFor(() => EmployerIntegrationDelivery.findOne({ connectionId: all.id, status: 'delivered' }).lean());
    expect(delivery).toMatchObject({ attemptCount: 1, responseStatus: 200 });
    expect(await EmployerIntegrationDelivery.countDocuments({ organizationId: orgB.organization._id })).toBe(1);
    const hits = received.filter((r) => r.path.startsWith('/fan-'));
    expect(hits.map((h) => h.path)).toEqual(['/fan-all']);
    expect(verifySignature(all.secret, hits[0])).toBe(true);
    const payload = JSON.parse(hits[0].body);
    expect(payload).toMatchObject({ type: 'application_created', organizationId: orgB.organization._id.toString(), data: { applicationId: applicationId.toString(), status: 'applied' } });
    expect(Object.keys(payload).sort()).toEqual(['data', 'id', 'occurredAt', 'organizationId', 'type', 'version']);

    const list = await api().get(`${intPath(orgB.organization._id.toString())}/${all.id}/deliveries`).set(authHeader(token)).expect(200);
    expect(list.body.data.deliveries).toHaveLength(1);
    expect(list.body.data.deliveries[0]).toMatchObject({ status: 'delivered', eventType: 'application_created', attemptCount: 1 });
  });

  it('[TC-INTG-014] a 5xx endpoint leaves the delivery pending with backoff; a manual retry after recovery delivers it; retrying a delivered row never re-sends', async () => {
    const orgC = await createOrganization({ type: OrganizationType.COMPANY });
    const token = await tokenFor(orgC.owner);
    statusByPath.set('/flaky', 500);
    const hook = await createWebhook('/flaky', {}, token, orgC.organization._id.toString());
    await employerIntegrationEventService.emitEvent({ organizationId: orgC.organization._id, eventType: 'report_ready' });
    const pending = await waitFor(() => EmployerIntegrationDelivery.findOne({ connectionId: hook.id, attemptCount: 1, status: 'pending' }).lean());
    expect(pending.responseStatus).toBe(500);
    expect(pending.errorMessage).toBe('Endpoint responded with status 500');
    expect(pending.nextAttemptAt!.getTime()).toBeGreaterThan(Date.now() + 20_000);

    statusByPath.set('/flaky', 200);
    const retryPath = `${intPath(orgC.organization._id.toString())}/${hook.id}/deliveries/${pending._id.toString()}/retry`;
    const retried = await api().post(retryPath).set(authHeader(token)).expect(200);
    expect(retried.body.data).toMatchObject({ status: 'pending' });
    const delivered = await EmployerIntegrationDelivery.findById(pending._id).lean();
    expect(delivered).toMatchObject({ status: 'delivered', attemptCount: 2, responseStatus: 200 });
    expect(delivered?.errorMessage).toBeUndefined();

    const before = received.filter((r) => r.path === '/flaky').length;
    const again = await api().post(retryPath).set(authHeader(token)).expect(200);
    expect(again.body.data.status).toBe('delivered');
    expect(received.filter((r) => r.path === '/flaky').length).toBe(before);
  });

  it('[TC-INTG-015] a 4xx endpoint fails permanently (not retried); a disabled connection receives nothing', async () => {
    const orgD = await createOrganization({ type: OrganizationType.COMPANY });
    const token = await tokenFor(orgD.owner);
    statusByPath.set('/gone', 410);
    const gone = await createWebhook('/gone', {}, token, orgD.organization._id.toString());
    const off = await createWebhook('/off', {}, token, orgD.organization._id.toString());
    await api().post(`${intPath(orgD.organization._id.toString())}/${off.id}/disable`).set(authHeader(token)).expect(200);
    await employerIntegrationEventService.emitEvent({ organizationId: orgD.organization._id, eventType: 'interview_completed' });
    const failed = await waitFor(() => EmployerIntegrationDelivery.findOne({ connectionId: gone.id, status: 'failed' }).lean());
    expect(failed).toMatchObject({ attemptCount: 1, responseStatus: 410 });
    expect(await EmployerIntegrationDelivery.countDocuments({ connectionId: off.id })).toBe(0);
    expect(received.filter((r) => r.path === '/off')).toHaveLength(0);
  });

  it('[TC-INTG-016] retry is scoped to the connection and organization: wrong connection or org B is 404', async () => {
    const orgE = await createOrganization({ type: OrganizationType.COMPANY });
    const token = await tokenFor(orgE.owner);
    statusByPath.set('/scoped', 500);
    const hook = await createWebhook('/scoped', {}, token, orgE.organization._id.toString());
    const other = await createWebhook('/scoped-other', {}, token, orgE.organization._id.toString());
    await employerIntegrationEventService.emitEvent({ organizationId: orgE.organization._id, eventType: 'report_ready' });
    const d = await waitFor(() => EmployerIntegrationDelivery.findOne({ connectionId: hook.id, attemptCount: 1 }).lean());
    await api().post(`${intPath(orgE.organization._id.toString())}/${other.id}/deliveries/${d._id.toString()}/retry`).set(authHeader(token)).expect(404);
    await api().post(`${intPath(otherOrg._id.toString())}/${hook.id}/deliveries/${d._id.toString()}/retry`).set(authHeader(otherOwnerToken)).expect(404);
    expect((await EmployerIntegrationDelivery.findById(d._id).lean())?.attemptCount).toBe(1);
  });

  it('[TC-INTG-017] process-deliveries is restricted to organization:update roles; with nothing due it processes nothing and sends nothing', async () => {
    await api().post(`${intPath(org._id.toString())}/process-deliveries`).set(authHeader(recruiterToken)).expect(403);
    const before = received.length;
    const res = await api().post(`${intPath(org._id.toString())}/process-deliveries`).set(authHeader(ownerToken)).expect(200);
    expect(res.body.data).toEqual({ processed: 0 });
    expect(received.length).toBe(before);
  });
});
