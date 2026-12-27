/**
 * QA Phase 2C, workstream E — regressions for the fixes of QA-BL-122 (knowledge indexing claim with a lease),
 * QA-BL-089 (coding summary over the full test-case set), QA-BL-094 (workflow rule entries), QA-BL-099 (validate never
 * re-enables), QA-BL-067 (follow-up question schema), QA-BL-111 (portal expiry), QA-BL-098 (AI provider outages are a
 * safe 502) and QA-BL-019 (anonymized candidate email uses the reserved .invalid domain).
 *
 * Real records over HTTP. AI: the run-wide local OpenAI mock plus one-call SDK spies (no paid calls). Code execution:
 * the in-process fake sandbox. Email: captured, never sent.
 */
jest.mock('express-rate-limit', () => require('../api/helpers/rateLimitPassthrough'));

import http from 'http';
import { AddressInfo } from 'net';
import { Types } from 'mongoose';
import { api } from '../api/helpers/app';
import { addMember, authHeader, createOrganization, createUserWithToken, tokenFor } from '../api/helpers/factories';
import { OrganizationType } from '../../src/constants/organization';
import { OrganizationMemberRole } from '../../src/constants/organizationMember';
import OrganizationKnowledgeChunk from '../../src/models/OrganizationKnowledgeChunk.model';
import OrganizationKnowledgeDocument from '../../src/models/OrganizationKnowledgeDocument.model';
import EmployerCodingExecution from '../../src/models/EmployerCodingExecution.model';
import EmployerHiringWorkflowRule from '../../src/models/EmployerHiringWorkflowRule.model';
import EmployerIntegrationConnection from '../../src/models/EmployerIntegrationConnection.model';
import EmployerHiringAnswerReasoningSignal from '../../src/models/EmployerHiringAnswerReasoningSignal.model';
import EmployerCandidate from '../../src/models/EmployerCandidate.model';
import Interview from '../../src/models/interview.model';
import { openAIClient } from '../api/knowledge/fixtures';
import { aiFailsOnce, aiRepliesOnceWith, createHiringInterview } from '../api/intelligence/fixtures';
import { hiringChain, orgWithStaff, seedCodingQuestion, startedCodingSession, submittedAttempt } from '../api/questions/fixtures';
import { installFakeProvider } from '../api/questions/fakeExecutionProvider';
import { as, companyWithStaff, createCandidateViaApi, createJobViaApi } from '../api/employer/fixtures';
import { raceBarrier, restoreRaceBarriers, sameId } from './helpers/raceBarrier';

afterEach(() => {
  restoreRaceBarriers();
  jest.restoreAllMocks();
});

const kbPath = (orgId: string) => `/api/v1/organizations/${orgId}/knowledge-bases`;
const longText = Array.from({ length: 30 }, (_, p) => Array.from({ length: 50 }, (_, w) => `p${p}w${w}`).join(' ') + '.').join('\n\n');

async function knowledgeDoc(text = longText) {
  const { organization, owner } = await createOrganization({ type: OrganizationType.COMPANY });
  const token = await tokenFor(owner);
  const orgId = organization._id.toString();
  const kb = await api().post(kbPath(orgId)).set(authHeader(token)).send({ name: 'P2C KB' }).expect(201);
  const doc = await api().post(`${kbPath(orgId)}/${kb.body.data.id}/documents/text`).set(authHeader(token)).send({ title: 'P2C doc', text }).expect(201);
  const kbId = kb.body.data.id as string;
  const docId = doc.body.data.id as string;
  const index = (t = token) => api().post(`${kbPath(orgId)}/${kbId}/documents/${docId}/index`).set(authHeader(t));
  return { organization, orgId, token, kbId, docId, index };
}

describe('QA-BL-122 — knowledge document indexing claim', () => {
  it('[TC-KB-P2CE-001] QA-BL-122: three simultaneous index requests — exactly one indexes, the others get 409 "in progress", one consistent chunk set', async () => {
    const { docId, index } = await knowledgeDoc();
    raceBarrier({ model: 'OrganizationKnowledgeDocument', op: 'findOneAndUpdate', parties: 3, where: (f) => sameId(f._id, docId) });
    const results = await Promise.all([index(), index(), index()]);
    expect(results.map((r) => r.status).sort()).toEqual([200, 409, 409]);
    for (const r of results.filter((x) => x.status === 409)) expect(r.body.message).toMatch(/already in progress/i);
    const doc = await OrganizationKnowledgeDocument.findById(docId).lean();
    const chunks = await OrganizationKnowledgeChunk.find({ documentId: docId }).lean();
    expect(doc).toMatchObject({ indexStatus: 'ready' });
    expect(chunks).toHaveLength(doc!.chunkCount!);
    expect(new Set(chunks.map((c) => c.chunkIndex)).size).toBe(chunks.length);
    expect(chunks.every((c) => c.indexStatus === 'ready')).toBe(true);
  });

  it('[TC-KB-P2CE-002] QA-BL-122: a live claim held by another run refuses a new request with 409 and changes nothing', async () => {
    const { docId, index } = await knowledgeDoc('A short document that fits in one chunk.');
    await index().expect(200);
    const before = await OrganizationKnowledgeChunk.find({ documentId: docId }).lean();
    await OrganizationKnowledgeDocument.updateOne(
      { _id: docId },
      { $set: { indexStatus: 'processing', indexingClaimId: new Types.ObjectId(), indexingLeaseExpiresAt: new Date(Date.now() + 60_000) } }
    );
    const res = await index();
    expect(res.status).toBe(409);
    expect(res.body.message).toBe('Indexing of this document is already in progress. Please try again shortly.');
    const after = await OrganizationKnowledgeChunk.find({ documentId: docId }).lean();
    expect(after.map((c) => String(c._id))).toEqual(before.map((c) => String(c._id)));
  });

  it('[TC-KB-P2CE-003] QA-BL-122: a crashed run (expired lease, or a legacy "processing" row without a lease) is recoverable — the next request re-indexes and releases the claim', async () => {
    const { docId, index } = await knowledgeDoc('Recovery text for a crashed indexing run.');
    await OrganizationKnowledgeDocument.updateOne(
      { _id: docId },
      { $set: { indexStatus: 'processing', indexingClaimId: new Types.ObjectId(), indexingLeaseExpiresAt: new Date(Date.now() - 1000) } }
    );
    const recovered = await index();
    expect(recovered.status).toBe(200);
    expect(recovered.body.data).toMatchObject({ indexStatus: 'ready', indexed: 1, failed: 0 });
    const stored = await OrganizationKnowledgeDocument.findById(docId).lean();
    expect(stored).toMatchObject({ indexStatus: 'ready', chunkCount: 1, indexedChunkCount: 1 });
    expect(stored!.indexingClaimId).toBeUndefined();
    expect(stored!.indexingLeaseExpiresAt).toBeUndefined();

    // Legacy: stuck in processing before claims existed (no lease fields at all).
    await OrganizationKnowledgeDocument.updateOne({ _id: docId }, { $set: { indexStatus: 'processing' }, $unset: { indexingClaimId: 1, indexingLeaseExpiresAt: 1 } });
    expect((await index()).status).toBe(200);
    expect(await OrganizationKnowledgeChunk.countDocuments({ documentId: docId })).toBe(1);
  });

  it('[TC-KB-P2CE-004] QA-BL-122: an embedding outage releases the claim (status failed) so an immediate retry succeeds; the response never leaks the provider error', async () => {
    const { docId, index } = await knowledgeDoc('Outage recovery text for the claim release.');
    jest.spyOn(openAIClient().embeddings, 'create').mockRejectedValueOnce(new Error('simulated provider outage'));
    const failed = await index();
    expect(failed.status).toBe(502);
    expect(JSON.stringify(failed.body)).not.toContain('simulated provider outage');
    const stored = await OrganizationKnowledgeDocument.findById(docId).lean();
    expect(stored).toMatchObject({ indexStatus: 'failed' });
    expect(stored!.indexingLeaseExpiresAt).toBeUndefined();
    expect((await index()).status).toBe(200);
  });

  it('[TC-KB-P2CE-005] QA-BL-122: another organization cannot index (404) and its request never touches the claim', async () => {
    const { docId, kbId, orgId } = await knowledgeDoc('Tenant isolation text for the indexing claim.');
    const other = await createOrganization({ type: OrganizationType.COMPANY });
    const otherToken = await tokenFor(other.owner);
    const res = await api().post(`${kbPath(other.organization._id.toString())}/${kbId}/documents/${docId}/index`).set(authHeader(otherToken));
    expect(res.status).toBe(404);
    const crossPath = await api().post(`${kbPath(orgId)}/${kbId}/documents/${docId}/index`).set(authHeader(otherToken));
    expect([403, 404]).toContain(crossPath.status);
    expect(await OrganizationKnowledgeDocument.findById(docId).lean()).toMatchObject({ indexStatus: 'not_indexed' });
  });

  it('[TC-KB-P2CE-006] QA-BL-098: an embedding outage during knowledge retrieval search is a safe 502, not a raw 500', async () => {
    const { orgId, token, kbId, index } = await knowledgeDoc('Searchable knowledge text for the outage test.');
    await index().expect(200);
    jest.spyOn(openAIClient().embeddings, 'create').mockRejectedValueOnce(new Error('simulated provider outage'));
    const res = await api().post(`/api/v1/organizations/${orgId}/knowledge-retrieval/search`).set(authHeader(token)).send({ query: 'Searchable knowledge', knowledgeBaseIds: [kbId] });
    expect(res.status).toBe(502);
    expect(res.body.code).toMatch(/^AI_/);
    expect(JSON.stringify(res.body)).not.toMatch(/OpenAI|simulated provider outage/);
  });
});

describe('QA-BL-089 — coding execution summary covers every expected test case', () => {
  async function runWith(behaviour: (ids: string[]) => Array<Record<string, unknown>>) {
    const org = await orgWithStaff(OrganizationType.COMPANY);
    const chain = await hiringChain(org.organization, org.owner.member);
    const { question, testCases } = await seedCodingQuestion(org.organization, org.owner.member, chain.jobId);
    const session = await startedCodingSession(org.organization, chain, [question._id]);
    const submission = await submittedAttempt(org.organization, chain, session, question._id);
    const fake = installFakeProvider();
    const ids = testCases.map((t) => t._id.toString());
    fake.behaviour = () => ({ available: true, results: behaviour(ids) as never });
    const res = await api().post(`/api/v1/public/employer-interview-invitations/${chain.token}/session/coding/${question._id}/submissions/${submission._id}/run`);
    return { res, ids, execution: await EmployerCodingExecution.findOne({ submissionId: submission._id }).lean() };
  }

  it('[TC-CODE-P2CE-001] QA-BL-089: a duplicated sample result and an unknown test case id never inflate the pass rate; the missing hidden result counts as errored', async () => {
    const { res, ids, execution } = await runWith((ids) => [
      { testCaseId: ids[0], status: 'passed', actualOutput: '3' },
      { testCaseId: ids[0], status: 'passed', actualOutput: '3' },
      { testCaseId: new Types.ObjectId().toString(), status: 'passed', actualOutput: '3' },
    ]);
    expect(res.status).toBe(200);
    expect(execution!.summary).toMatchObject({ totalTests: ids.length, passedTests: 1, failedTests: ids.length - 1, passPercent: Math.round((1 / ids.length) * 10000) / 100 });
    const missing = execution!.results.filter((r) => r.errorMessage === 'No result was returned for this test case.');
    expect(missing.map((r) => [String(r.testCaseId), r.status])).toEqual(ids.slice(1).map((id) => [id, 'runtime_error']));
  });

  it('[TC-CODE-P2CE-002] QA-BL-089: a complete, all-passing provider response still reports 100%', async () => {
    const { res, ids, execution } = await runWith((ids) => ids.map((id) => ({ testCaseId: id, status: 'passed', actualOutput: 'ok' })));
    expect(res.status).toBe(200);
    expect(execution!.summary).toMatchObject({ totalTests: ids.length, passedTests: ids.length, passPercent: 100 });
  });
});

describe('QA-BL-094 — workflow rule entries must be objects', () => {
  it('[TC-JOB-P2CE-005] QA-BL-094: scalar or array entries are a 400 naming the entry; nothing is stored; a valid rule with conditions is still created', async () => {
    const ctx = await companyWithStaff();
    const jobId = await createJobViaApi(ctx);
    const url = `${ctx.base}/jobs/${jobId}/workflow-rules`;
    const badActions = await api().post(url).set(as(ctx.staff.owner)).send({ name: 'Bad', trigger: 'report_ready', actions: ['notify_hiring_team'] });
    expect(badActions.status).toBe(400);
    expect(badActions.body.message).toBe('actions[0] must be an object');
    const badConditions = await api()
      .post(url)
      .set(as(ctx.staff.owner))
      .send({ name: 'Bad', trigger: 'report_ready', conditions: [[]], actions: [{ type: 'notify_hiring_team' }] });
    expect(badConditions.status).toBe(400);
    expect(await EmployerHiringWorkflowRule.countDocuments({ jobId })).toBe(0);
    const created = await api().post(url).set(as(ctx.staff.owner)).send({ name: 'Valid', trigger: 'report_ready', actions: [{ type: 'notify_hiring_team' }] });
    expect(created.status).toBe(201);
  });

  it('[TC-JOB-P2CE-006] QA-BL-094: a PATCH with a null action entry is a 400 and the stored actions are unchanged', async () => {
    const ctx = await companyWithStaff();
    const jobId = await createJobViaApi(ctx);
    const url = `${ctx.base}/jobs/${jobId}/workflow-rules`;
    const created = await api().post(url).set(as(ctx.staff.owner)).send({ name: 'Valid', trigger: 'report_ready', actions: [{ type: 'notify_hiring_team' }] });
    const res = await api().patch(`${url}/${created.body.data.id}`).set(as(ctx.staff.owner)).send({ actions: [{ type: 'notify_hiring_team' }, null] });
    expect(res.status).toBe(400);
    expect(res.body.message).toBe('actions[1] must be an object');
    expect((await EmployerHiringWorkflowRule.findById(created.body.data.id).lean())!.actions.map((a) => a.type)).toEqual(['notify_hiring_team']);
  });
});

describe('QA-BL-099 — validating an integration never changes a disabled status', () => {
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
    receiverUrl = `http://127.0.0.1:${(receiver.address() as AddressInfo).port}/hook`;
  });
  afterAll(async () => {
    await new Promise<void>((resolve) => receiver.close(() => resolve()));
  });

  it('[TC-INTG-P2CE-005] QA-BL-099: an active connection validates as active; an errored one recovers to active; a disabled one stays disabled but records the check', async () => {
    const { organization, owner } = await createOrganization({ type: OrganizationType.COMPANY });
    const token = await tokenFor(owner);
    const base = `/api/v1/organizations/${organization._id}/integrations`;
    const created = await api().post(base).set(authHeader(token)).send({ type: 'webhook', provider: 'generic', name: 'Hook', config: { baseUrl: receiverUrl } }).expect(201);
    const id = created.body.data.id as string;

    const active = await api().post(`${base}/${id}/validate`).set(authHeader(token)).expect(200);
    expect(active.body.data).toMatchObject({ available: true, status: 'active' });

    await EmployerIntegrationConnection.updateOne({ _id: id }, { $set: { status: 'error', lastError: 'earlier failure' } });
    const recovered = await api().post(`${base}/${id}/validate`).set(authHeader(token)).expect(200);
    expect(recovered.body.data.status).toBe('active');
    expect((await EmployerIntegrationConnection.findById(id).lean())!.lastError).toBeUndefined();

    await api().post(`${base}/${id}/disable`).set(authHeader(token)).expect(200);
    const before = (await EmployerIntegrationConnection.findById(id).lean())!.lastValidatedAt;
    const disabled = await api().post(`${base}/${id}/validate`).set(authHeader(token)).expect(200);
    expect(disabled.body.data).toMatchObject({ available: true, status: 'disabled' });
    const stored = (await EmployerIntegrationConnection.findById(id).lean())!;
    expect(stored.status).toBe('disabled');
    expect(stored.lastValidatedAt!.getTime()).toBeGreaterThanOrEqual(before!.getTime());
  });

  it('[TC-INTG-P2CE-006] QA-BL-099: another organization cannot validate (and so cannot change) the connection', async () => {
    const a = await createOrganization({ type: OrganizationType.COMPANY });
    const b = await createOrganization({ type: OrganizationType.COMPANY });
    const tokenA = await tokenFor(a.owner);
    const tokenB = await tokenFor(b.owner);
    const created = await api()
      .post(`/api/v1/organizations/${a.organization._id}/integrations`)
      .set(authHeader(tokenA))
      .send({ type: 'webhook', provider: 'generic', name: 'Hook', config: { baseUrl: receiverUrl } })
      .expect(201);
    await api().post(`/api/v1/organizations/${a.organization._id}/integrations/${created.body.data.id}/disable`).set(authHeader(tokenA)).expect(200);
    const res = await api().post(`/api/v1/organizations/${b.organization._id}/integrations/${created.body.data.id}/validate`).set(authHeader(tokenB));
    expect(res.status).toBe(404);
    expect((await EmployerIntegrationConnection.findById(created.body.data.id).lean())!.status).toBe('disabled');
  });
});

describe('QA-BL-067 / QA-BL-098 — interview intelligence AI output and outages', () => {
  async function followUpSetup() {
    const { organization, owner, ownerMember } = await createOrganization({ type: OrganizationType.COMPANY });
    const token = await tokenFor(owner);
    const recruiter = await createUserWithToken({ label: 'p2ce-recruiter' });
    await addMember(organization, recruiter.user, OrganizationMemberRole.RECRUITER);
    const fx = await createHiringInterview(organization, ownerMember, { answered: true, evaluated: true });
    const base = `/api/v1/organizations/${organization._id.toString()}/interviews/${fx.interviewId}`;
    await api().post(`${base}/graph/build`).set(authHeader(token)).expect(200);
    return { fx, base, token, recruiterToken: recruiter.token };
  }

  it('[TC-OIV-P2CE-001] QA-BL-067: a 9-character follow-up question is refused (502) and the interview stays valid; a valid one (>= 10 characters) is appended', async () => {
    const { fx, base, recruiterToken } = await followUpSetup();
    aiRepliesOnceWith({ decision: 'follow_up', reasonType: 'insufficient_evidence', targetCompetencyName: 'Debugging', followUpQuestion: 'Why that?' });
    const refused = await api().post(`${base}/questions/0/follow-up-route`).set(authHeader(recruiterToken));
    expect(refused.status).toBe(502);
    expect((await Interview.findById(fx.interview._id))!.questions).toHaveLength(3);

    aiRepliesOnceWith({
      decision: 'follow_up',
      reasonType: 'insufficient_evidence',
      targetCompetencyName: 'Debugging',
      followUpQuestion: 'How did you confirm the root cause of that outage?',
    });
    const accepted = await api().post(`${base}/questions/0/follow-up-route`).set(authHeader(recruiterToken));
    expect(accepted.status).toBe(200);
    const interview = (await Interview.findById(fx.interview._id))!;
    expect(interview.questions).toHaveLength(4);
    expect(interview.questions[3].questionText).toBe('How did you confirm the root cause of that outage?');
    await expect(interview.validate()).resolves.toBeUndefined();
  });

  it('[TC-OIV-P2CE-002] QA-BL-098: a provider outage on the reasoning-signal stage is a 502 with an AI_ code and a fixed message; the stage is released for a retry', async () => {
    const { organization, owner, ownerMember } = await createOrganization({ type: OrganizationType.COMPANY });
    const token = await tokenFor(owner);
    const fx = await createHiringInterview(organization, ownerMember, { answered: true, evaluated: true });
    const url = `/api/v1/organizations/${organization._id.toString()}/interviews/${fx.interviewId}/questions/0/reasoning-signals/generate`;
    aiFailsOnce('OpenAI internal detail that must not leak');
    const res = await api().post(url).set(authHeader(token));
    expect(res.status).toBe(502);
    expect(res.body).toMatchObject({ success: false, message: 'The AI service is temporarily unavailable. Please try again shortly.' });
    expect(res.body.code).toMatch(/^AI_/);
    expect(JSON.stringify(res.body)).not.toContain('must not leak');
    // The claim row is released as failed, so the stage is not stuck: a retry is accepted for processing (not refused
    // as "already being prepared").
    expect((await EmployerHiringAnswerReasoningSignal.findOne({ interviewId: fx.interview._id, questionIndex: 0 }).lean())!.status).toBe('failed');
    const retry = await api().post(url).set(authHeader(token));
    expect(retry.status).not.toBe(409);
  });
});

describe('QA-BL-019 — anonymized candidate email uses the reserved .invalid domain', () => {
  it('[TC-CAND-P2CE-001] QA-BL-019: two candidates anonymized in one organization get distinct deleted.<id>@deleted.invalid addresses', async () => {
    const ctx = await companyWithStaff();
    const ids = [await createCandidateViaApi(ctx), await createCandidateViaApi(ctx)];
    for (const id of ids) {
      const res = await api().delete(`${ctx.base}/candidates/${id}/privacy`).set(as(ctx.staff.owner));
      expect(res.status).toBe(200);
      expect(res.body.data.candidate.email).toBe(`deleted.${id}@deleted.invalid`);
    }
  });

  it('[TC-CAND-P2CE-002] QA-BL-019: a candidate anonymized before the fix (legacy @deleted.inv) can be anonymized again without a unique-index conflict and moves to the reserved domain', async () => {
    const ctx = await companyWithStaff();
    const id = await createCandidateViaApi(ctx);
    await EmployerCandidate.updateOne({ _id: id }, { $set: { firstName: 'Deleted', lastName: 'Candidate', email: `deleted.${id}@deleted.inv` }, $unset: { phone: 1 } });
    const res = await api().delete(`${ctx.base}/candidates/${id}/privacy`).set(as(ctx.staff.owner));
    expect(res.status).toBe(200);
    expect((await EmployerCandidate.findById(id).lean())!.email).toBe(`deleted.${id}@deleted.invalid`);
  });
});
