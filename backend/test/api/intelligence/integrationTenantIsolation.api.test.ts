/**
 * QA Phase 2B — QA-BL-066 (P0): webhook delivery processing is tenant-isolated
 * at the route, service, database-query and background-processing levels.
 *
 * Real HTTP receivers on 127.0.0.1 count what each organization's endpoint
 * actually receives, so "processed" is verified by delivery, not by a mock.
 */
import http from 'http';
import { AddressInfo } from 'net';
import { api } from '../helpers/app';
import { addMember, authHeader, createOrganization, createUserWithToken, tokenFor } from '../helpers/factories';
import { OrganizationMemberRole } from '../../../src/constants/organizationMember';
import { OrganizationType } from '../../../src/constants/organization';
import EmployerIntegrationDelivery from '../../../src/models/EmployerIntegrationDelivery.model';
import EmployerIntegrationEvent from '../../../src/models/EmployerIntegrationEvent.model';
import { employerIntegrationDeliveryService, INTEGRATION_DELIVERY_VERSION } from '../../../src/services/EmployerIntegrationDeliveryService';

interface Receiver {
  server: http.Server;
  url: string;
  bodies: Array<Record<string, unknown>>;
}

const startReceiver = async (): Promise<Receiver> => {
  const bodies: Array<Record<string, unknown>> = [];
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (chunk) => {
      raw += chunk;
    });
    req.on('end', () => {
      try {
        bodies.push(JSON.parse(raw));
      } catch {
        bodies.push({ raw });
      }
      res.writeHead(200);
      res.end('{}');
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return { server, url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/hook`, bodies };
};

let receiverA: Receiver;
let receiverB: Receiver;

beforeAll(async () => {
  receiverA = await startReceiver();
  receiverB = await startReceiver();
});

afterAll(async () => {
  await Promise.all([receiverA, receiverB].map((r) => new Promise<void>((resolve) => r.server.close(() => resolve()))));
});

const path = (orgId: string): string => `/api/v1/organizations/${orgId}/integrations`;

/** An organization with an active webhook connection and `count` due, pending deliveries. */
const orgWithDueDeliveries = async (receiver: Receiver, count: number) => {
  const created = await createOrganization({ type: OrganizationType.COMPANY });
  const orgId = created.organization._id.toString();
  const ownerToken = await tokenFor(created.owner);
  const connection = await api()
    .post(path(orgId))
    .set(authHeader(ownerToken))
    .send({ type: 'webhook', provider: 'generic', name: 'Hook', config: { baseUrl: receiver.url } })
    .expect(201);
  const deliveryIds: string[] = [];
  for (let i = 0; i < count; i++) {
    // eslint-disable-next-line no-await-in-loop
    const event = await EmployerIntegrationEvent.create({
      organizationId: created.organization._id,
      eventType: 'report_ready',
      eventVersion: 'integration-event-v1',
      payloadVersion: INTEGRATION_DELIVERY_VERSION,
      occurredAt: new Date(),
    });
    // eslint-disable-next-line no-await-in-loop
    const delivery = await EmployerIntegrationDelivery.create({
      organizationId: created.organization._id,
      connectionId: connection.body.data.id,
      integrationEventId: event._id,
      status: 'pending',
      attemptCount: 0,
      nextAttemptAt: new Date(Date.now() - 1000),
      deliveryVersion: INTEGRATION_DELIVERY_VERSION,
    });
    deliveryIds.push(delivery._id.toString());
  }
  return { ...created, orgId, ownerToken, connectionId: connection.body.data.id as string, deliveryIds };
};

const statuses = async (ids: string[]): Promise<string[]> =>
  (await EmployerIntegrationDelivery.find({ _id: { $in: ids } }).lean()).map((d) => d.status);

describe('QA-BL-066 — process-deliveries is scoped to the calling organization', () => {
  it('[TC-INTG-TEN-001] an organization processes its own due deliveries and none of another organization\'s', async () => {
    const a = await orgWithDueDeliveries(receiverA, 2);
    const b = await orgWithDueDeliveries(receiverB, 1);
    const aBefore = receiverA.bodies.length;
    const bBefore = receiverB.bodies.length;

    const res = await api().post(`${path(b.orgId)}/process-deliveries`).set(authHeader(b.ownerToken)).expect(200);

    expect(res.body.data).toEqual({ processed: 1 });
    expect(receiverB.bodies.length).toBe(bBefore + 1);
    expect(receiverA.bodies.length).toBe(aBefore);
    expect(await statuses(b.deliveryIds)).toEqual(['delivered']);
    expect(await statuses(a.deliveryIds)).toEqual(['pending', 'pending']);
    const untouched = await EmployerIntegrationDelivery.find({ _id: { $in: a.deliveryIds } }).lean();
    expect(untouched.every((d) => d.attemptCount === 0)).toBe(true);
  });

  it('[TC-INTG-TEN-002] every organization role: only owner and admin may trigger processing; others and non-members are refused and nothing is sent', async () => {
    const org = await orgWithDueDeliveries(receiverA, 1);
    const before = receiverA.bodies.length;
    for (const role of [OrganizationMemberRole.TRAINER, OrganizationMemberRole.RECRUITER, OrganizationMemberRole.MEMBER]) {
      // eslint-disable-next-line no-await-in-loop
      const { user, token } = await createUserWithToken();
      // eslint-disable-next-line no-await-in-loop
      await addMember(org.organization, user, role);
      // eslint-disable-next-line no-await-in-loop
      await api().post(`${path(org.orgId)}/process-deliveries`).set(authHeader(token)).expect(403);
    }
    const outsider = await orgWithDueDeliveries(receiverB, 0);
    await api().post(`${path(org.orgId)}/process-deliveries`).set(authHeader(outsider.ownerToken)).expect(403);
    await api().post(`${path(org.orgId)}/process-deliveries`).expect(401);
    expect(receiverA.bodies.length).toBe(before);
    expect(await statuses(org.deliveryIds)).toEqual(['pending']);

    const { user: adminUser, token: adminToken } = await createUserWithToken();
    await addMember(org.organization, adminUser, OrganizationMemberRole.ADMIN);
    const res = await api().post(`${path(org.orgId)}/process-deliveries`).set(authHeader(adminToken)).expect(200);
    expect(res.body.data).toEqual({ processed: 1 });
    expect(receiverA.bodies.length).toBe(before + 1);
  });

  it('[TC-INTG-TEN-003] an organization cannot inspect or retry another organization\'s deliveries through its own organization path', async () => {
    const a = await orgWithDueDeliveries(receiverA, 1);
    const b = await orgWithDueDeliveries(receiverB, 0);
    const before = receiverA.bodies.length;

    // Org B's owner addresses org A's connection and delivery under org B's own id.
    const list = await api().get(`${path(b.orgId)}/${a.connectionId}/deliveries`).set(authHeader(b.ownerToken));
    expect(list.status).toBe(404);
    const retry = await api().post(`${path(b.orgId)}/${a.connectionId}/deliveries/${a.deliveryIds[0]}/retry`).set(authHeader(b.ownerToken));
    expect(retry.status).toBe(404);
    // ...and under org A's id, where org B's owner is not a member.
    await api().get(`${path(a.orgId)}/${a.connectionId}/deliveries`).set(authHeader(b.ownerToken)).expect(403);
    await api().post(`${path(a.orgId)}/${a.connectionId}/deliveries/${a.deliveryIds[0]}/retry`).set(authHeader(b.ownerToken)).expect(403);

    expect(receiverA.bodies.length).toBe(before);
    expect(await statuses(a.deliveryIds)).toEqual(['pending']);
  });

  it('[TC-INTG-TEN-004] concurrent processing by two organizations delivers each organization\'s rows exactly once, to its own endpoint only', async () => {
    const a = await orgWithDueDeliveries(receiverA, 3);
    const b = await orgWithDueDeliveries(receiverB, 3);
    const aBefore = receiverA.bodies.length;
    const bBefore = receiverB.bodies.length;

    const results = await Promise.all([
      api().post(`${path(a.orgId)}/process-deliveries`).set(authHeader(a.ownerToken)),
      api().post(`${path(b.orgId)}/process-deliveries`).set(authHeader(b.ownerToken)),
      api().post(`${path(a.orgId)}/process-deliveries`).set(authHeader(a.ownerToken)),
      api().post(`${path(b.orgId)}/process-deliveries`).set(authHeader(b.ownerToken)),
    ]);
    expect(results.map((r) => r.status)).toEqual([200, 200, 200, 200]);

    expect(receiverA.bodies.length).toBe(aBefore + 3);
    expect(receiverB.bodies.length).toBe(bBefore + 3);
    const aPayloads = receiverA.bodies.slice(aBefore);
    const bPayloads = receiverB.bodies.slice(bBefore);
    expect(aPayloads.every((p) => JSON.stringify(p).includes(a.orgId) && !JSON.stringify(p).includes(b.orgId))).toBe(true);
    expect(bPayloads.every((p) => JSON.stringify(p).includes(b.orgId) && !JSON.stringify(p).includes(a.orgId))).toBe(true);
    expect(await statuses(a.deliveryIds)).toEqual(['delivered', 'delivered', 'delivered']);
    expect(await statuses(b.deliveryIds)).toEqual(['delivered', 'delivered', 'delivered']);
    const rows = await EmployerIntegrationDelivery.find({ _id: { $in: [...a.deliveryIds, ...b.deliveryIds] } }).lean();
    expect(rows.every((d) => d.attemptCount === 1)).toBe(true);
  });

  it('[TC-INTG-TEN-005] background processing never pairs a delivery with another organization\'s connection or event (tampered row fails closed, nothing is sent)', async () => {
    const a = await orgWithDueDeliveries(receiverA, 0);
    const b = await orgWithDueDeliveries(receiverB, 0);
    const bEvent = await EmployerIntegrationEvent.create({
      organizationId: b.organization._id,
      eventType: 'report_ready',
      eventVersion: 'integration-event-v1',
      payloadVersion: INTEGRATION_DELIVERY_VERSION,
      occurredAt: new Date(),
    });
    // A row claiming to belong to org A but pointing at org B's connection, and
    // one pointing at org B's event through org A's connection.
    const crossConnection = await EmployerIntegrationDelivery.create({
      organizationId: a.organization._id,
      connectionId: b.connectionId,
      integrationEventId: bEvent._id,
      status: 'pending',
      attemptCount: 0,
      nextAttemptAt: new Date(Date.now() - 1000),
      deliveryVersion: INTEGRATION_DELIVERY_VERSION,
    });
    const crossEvent = await EmployerIntegrationDelivery.create({
      organizationId: a.organization._id,
      connectionId: a.connectionId,
      integrationEventId: bEvent._id,
      status: 'pending',
      attemptCount: 0,
      nextAttemptAt: new Date(Date.now() - 1000),
      deliveryVersion: INTEGRATION_DELIVERY_VERSION,
    });
    const aBefore = receiverA.bodies.length;
    const bBefore = receiverB.bodies.length;

    await employerIntegrationDeliveryService.processPendingDeliveries(100, { organizationId: a.orgId });

    expect(receiverA.bodies.length).toBe(aBefore);
    expect(receiverB.bodies.length).toBe(bBefore);
    expect(await statuses([crossConnection._id.toString(), crossEvent._id.toString()])).toEqual(['failed', 'failed']);
  });

  it('[TC-INTG-TEN-006] the internal unscoped worker path still processes every organization\'s due deliveries', async () => {
    const a = await orgWithDueDeliveries(receiverA, 1);
    const b = await orgWithDueDeliveries(receiverB, 1);

    await employerIntegrationDeliveryService.processPendingDeliveries(100);

    expect(await statuses(a.deliveryIds)).toEqual(['delivered']);
    expect(await statuses(b.deliveryIds)).toEqual(['delivered']);
  });
});
