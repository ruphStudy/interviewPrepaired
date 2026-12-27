/**
 * QA Phase 2 (group H) — regression tests for confirmed product defects in
 * organization interviews, integrations, collaboration and knowledge bases.
 * Each test asserts the CORRECT behaviour and is expected to FAIL while its
 * defect is open. Placeholder bug ids are renumbered centrally.
 */
import http from 'http';
import { AddressInfo } from 'net';
import { api } from '../api/helpers/app';
import { addMember, authHeader, createOrganization, createUserWithToken, tokenFor } from '../api/helpers/factories';
import { OrganizationMemberRole } from '../../src/constants/organizationMember';
import { OrganizationType } from '../../src/constants/organization';
import Interview from '../../src/models/interview.model';
import EmployerHiringAnswerReasoningSignal from '../../src/models/EmployerHiringAnswerReasoningSignal.model';
import EmployerIntegrationConnection from '../../src/models/EmployerIntegrationConnection.model';
import EmployerIntegrationDelivery from '../../src/models/EmployerIntegrationDelivery.model';
import EmployerIntegrationEvent from '../../src/models/EmployerIntegrationEvent.model';
import OrganizationKnowledgeDocument from '../../src/models/OrganizationKnowledgeDocument.model';
import { INTEGRATION_DELIVERY_VERSION } from '../../src/services/EmployerIntegrationDeliveryService';
import { aiFailsOnce, aiRepliesOnceWith, createHiringInterview } from '../api/intelligence/fixtures';

let receiver: http.Server;
let receiverUrl: string;
let hits = 0;

beforeAll(async () => {
  receiver = http.createServer((req, res) => {
    req.resume();
    req.on('end', () => {
      hits += 1;
      res.writeHead(200);
      res.end('{}');
    });
  });
  await new Promise<void>((resolve) => receiver.listen(0, '127.0.0.1', resolve));
  receiverUrl = `http://127.0.0.1:${(receiver.address() as AddressInfo).port}/hook`;
});

afterAll(async () => {
  await new Promise<void>((resolve) => receiver.close(() => resolve()));
});

afterEach(() => {
  jest.restoreAllMocks();
});

describe('Phase 2 group H defects — integrations', () => {
  it('[TC-INTG-901] QA-BL-066: process-deliveries called by org B never attempts org A\'s pending webhook deliveries', async () => {
    const a = await createOrganization({ type: OrganizationType.COMPANY });
    const b = await createOrganization({ type: OrganizationType.COMPANY });
    const aToken = await tokenFor(a.owner);
    const created = await api()
      .post(`/api/v1/organizations/${a.organization._id}/integrations`)
      .set(authHeader(aToken))
      .send({ type: 'webhook', provider: 'generic', name: 'Org A hook', config: { baseUrl: receiverUrl } })
      .expect(201);
    // A due, pending delivery for org A, exactly as the outbox leaves one after a retryable failure.
    const event = await EmployerIntegrationEvent.create({
      organizationId: a.organization._id,
      eventType: 'report_ready',
      eventVersion: 'integration-event-v1',
      payloadVersion: INTEGRATION_DELIVERY_VERSION,
      occurredAt: new Date(),
    });
    const delivery = await EmployerIntegrationDelivery.create({
      organizationId: a.organization._id,
      connectionId: created.body.data.id,
      integrationEventId: event._id,
      status: 'pending',
      attemptCount: 0,
      nextAttemptAt: new Date(Date.now() - 1000),
      deliveryVersion: INTEGRATION_DELIVERY_VERSION,
    });
    const before = hits;

    const res = await api().post(`/api/v1/organizations/${b.organization._id}/integrations/process-deliveries`).set(authHeader(await tokenFor(b.owner))).expect(200);

    expect(res.body.data).toEqual({ processed: 0 });
    expect(hits).toBe(before);
    expect(await EmployerIntegrationDelivery.findById(delivery._id).lean()).toMatchObject({ status: 'pending', attemptCount: 0 });
  });

  it('[TC-INTG-902] QA-BL-099: validating a disabled integration does not silently re-enable it', async () => {
    const { organization, owner } = await createOrganization({ type: OrganizationType.COMPANY });
    const token = await tokenFor(owner);
    const base = `/api/v1/organizations/${organization._id}/integrations`;
    const created = await api().post(base).set(authHeader(token)).send({ type: 'webhook', provider: 'generic', name: 'Hook', config: { baseUrl: receiverUrl } }).expect(201);
    await api().post(`${base}/${created.body.data.id}/disable`).set(authHeader(token)).expect(200);

    const res = await api().post(`${base}/${created.body.data.id}/validate`).set(authHeader(token)).expect(200);

    expect(res.body.data.status).toBe('disabled');
    expect((await EmployerIntegrationConnection.findById(created.body.data.id).lean())?.status).toBe('disabled');
  });
});

describe('Phase 2 group H defects — collaboration', () => {
  it('[TC-COLLAB-901] QA-BL-082: a negative page on the notification inbox is a 400 validation error, never a 500 leaking a database error', async () => {
    const { organization, owner } = await createOrganization({ type: OrganizationType.COMPANY });
    const token = await tokenFor(owner);
    const res = await api().get(`/api/v1/organizations/${organization._id}/collaboration/notifications`).set(authHeader(token)).query({ page: -1 });
    expect(res.status).toBe(400);
    expect(JSON.stringify(res.body)).not.toContain('BSON');
  });

  it('[TC-COLLAB-902] QA-BL-082: negative page/limit on the mentions inbox are rejected (400), not echoed back as pagination', async () => {
    const { organization, owner } = await createOrganization({ type: OrganizationType.COMPANY });
    const token = await tokenFor(owner);
    const res = await api().get(`/api/v1/organizations/${organization._id}/collaboration/mentions`).set(authHeader(token)).query({ page: -2, limit: -5 });
    expect(res.status).toBe(400);
  });
});

describe('Phase 2 group H defects — knowledge documents', () => {
  const setup = async (): Promise<{ path: string; token: string; kbId: string }> => {
    const { organization, owner } = await createOrganization({ type: OrganizationType.COMPANY });
    const token = await tokenFor(owner);
    const kb = await api().post(`/api/v1/organizations/${organization._id}/knowledge-bases`).set(authHeader(token)).send({ name: 'KB' }).expect(201);
    return { path: `/api/v1/organizations/${organization._id}/knowledge-bases/${kb.body.data.id}/documents/upload`, token, kbId: kb.body.data.id };
  };

  it('[TC-KB-901] QA-BL-064: an unsupported file type is rejected with 400 (not 500) and nothing is stored', async () => {
    const { path, token, kbId } = await setup();
    const res = await api().post(path).set(authHeader(token)).attach('file', Buffer.from('MZ binary'), { filename: 'tool.exe', contentType: 'application/octet-stream' });
    expect(res.status).toBe(400);
    expect(await OrganizationKnowledgeDocument.countDocuments({ knowledgeBaseId: kbId })).toBe(0);
  });

  it('[TC-KB-902] QA-BL-064: a file whose MIME type contradicts its extension is rejected with 400 (not 500)', async () => {
    const { path, token } = await setup();
    const res = await api().post(path).set(authHeader(token)).attach('file', Buffer.from('<html></html>'), { filename: 'page.pdf', contentType: 'text/html' });
    expect(res.status).toBe(400);
  });

  it('[TC-KB-903] QA-BL-064: a file above the 5 MB limit is rejected with 413 Payload Too Large (not 500)', async () => {
    const { path, token } = await setup();
    const res = await api().post(path).set(authHeader(token)).attach('file', Buffer.alloc(5 * 1024 * 1024 + 1, 0x61), { filename: 'big.txt', contentType: 'text/plain' });
    expect(res.status).toBe(413);
  });
});

describe('Phase 2 group H defects — employer interview intelligence', () => {
  it('[TC-OIV-901] QA-BL-098: an AI provider outage on an intelligence generate endpoint is a 502 with a safe message, not a raw 500', async () => {
    const { organization, owner, ownerMember } = await createOrganization({ type: OrganizationType.COMPANY });
    const token = await tokenFor(owner);
    const fx = await createHiringInterview(organization, ownerMember, { answered: true, evaluated: true });
    aiFailsOnce('Connection error.');
    const res = await api()
      .post(`/api/v1/organizations/${organization._id.toString()}/interviews/${fx.interviewId}/questions/0/reasoning-signals/generate`)
      .set(authHeader(token));
    expect(res.status).toBe(502);
    expect(res.body.success).toBe(false);
    expect(JSON.stringify(res.body)).not.toContain('OpenAI API error');
    // The claim row is still released as failed so a retry is possible.
    const row = await EmployerHiringAnswerReasoningSignal.findOne({ interviewId: fx.interview._id, questionIndex: 0 }).lean();
    expect(row?.status).toBe('failed');
  });

  it('[TC-OIV-902] QA-BL-067: an AI follow-up question shorter than the Interview schema minimum is rejected and never appended', async () => {
    const { organization, owner, ownerMember } = await createOrganization({ type: OrganizationType.COMPANY });
    const token = await tokenFor(owner);
    const recruiter = await createUserWithToken({ label: 'def-h-recruiter' });
    await addMember(organization, recruiter.user, OrganizationMemberRole.RECRUITER);
    const fx = await createHiringInterview(organization, ownerMember, { answered: true, evaluated: true });
    const base = `/api/v1/organizations/${organization._id.toString()}/interviews/${fx.interviewId}`;
    await api().post(`${base}/graph/build`).set(authHeader(token)).expect(200);
    aiRepliesOnceWith({
      decision: 'follow_up',
      reasonType: 'insufficient_evidence',
      targetCompetencyName: 'Debugging',
      followUpQuestion: 'Why?',
    });
    const res = await api().post(`${base}/questions/0/follow-up-route`).set(authHeader(recruiter.token));
    expect(res.status).toBe(502);
    const interview = await Interview.findById(fx.interview._id);
    expect(interview?.questions).toHaveLength(3);
    // The stored interview must remain valid so later saves (e.g. candidate answer submission) keep working.
    await expect(interview?.validate()).resolves.toBeUndefined();
  });
});
