/**
 * QA Phase 2 (group H, M13) — knowledge chunking/embedding (29C) and
 * org-scoped retrieval. Embeddings come from the run-wide local OpenAI mock
 * (deterministic unit vectors derived from the text), so a query equal to a
 * chunk's text scores 1.0 against that chunk. Provider failures are
 * simulated with jest.spyOn on the OpenAI SDK client inside the real
 * OpenAIService (the provider boundary).
 */
import { api } from '../helpers/app';
import { addMember, authHeader, createOrganization, createUserWithToken, tokenFor } from '../helpers/factories';
import { OrganizationMemberRole } from '../../../src/constants/organizationMember';
import { OrganizationType } from '../../../src/constants/organization';
import { IOrganization } from '../../../src/models/Organization.model';
import OrganizationKnowledgeChunk from '../../../src/models/OrganizationKnowledgeChunk.model';
import OrganizationKnowledgeDocument from '../../../src/models/OrganizationKnowledgeDocument.model';
import { openAIClient } from './fixtures';

const kbPath = (orgId: string) => `/api/v1/organizations/${orgId}/knowledge-bases`;
const searchPath = (orgId: string) => `/api/v1/organizations/${orgId}/knowledge-retrieval/search`;

let org: IOrganization;
let ownerToken: string;
let recruiterToken: string;
let memberToken: string;
let otherOrg: IOrganization;
let otherOwnerToken: string;

beforeAll(async () => {
  const a = await createOrganization({ type: OrganizationType.COMPANY });
  org = a.organization;
  ownerToken = await tokenFor(a.owner);
  const recruiter = await createUserWithToken({ label: 'kbi-recruiter' });
  await addMember(org, recruiter.user, OrganizationMemberRole.RECRUITER);
  recruiterToken = recruiter.token;
  const member = await createUserWithToken({ label: 'kbi-member' });
  await addMember(org, member.user, OrganizationMemberRole.MEMBER);
  memberToken = member.token;
  const b = await createOrganization({ type: OrganizationType.COMPANY });
  otherOrg = b.organization;
  otherOwnerToken = await tokenFor(b.owner);
});

afterEach(() => {
  jest.restoreAllMocks();
});

async function kbWithDoc(token: string, organizationId: string, text: string, name = 'KB'): Promise<{ kbId: string; docId: string }> {
  const kb = await api().post(kbPath(organizationId)).set(authHeader(token)).send({ name }).expect(201);
  const doc = await api().post(`${kbPath(organizationId)}/${kb.body.data.id}/documents/text`).set(authHeader(token)).send({ title: `${name} doc`, text }).expect(201);
  return { kbId: kb.body.data.id, docId: doc.body.data.id };
}

const indexDoc = (token: string, organizationId: string, kbId: string, docId: string) =>
  api().post(`${kbPath(organizationId)}/${kbId}/documents/${docId}/index`).set(authHeader(token));

/** ~1500 words in paragraphs of 50, so the chunker must produce several overlapping chunks. */
const longText = Array.from({ length: 30 }, (_, p) => Array.from({ length: 50 }, (_, w) => `p${p}w${w}`).join(' ') + '.').join('\n\n');

describe('Indexing (29C)', () => {
  it('[TC-KB-101] indexing a ready document persists embedded chunks and rolls the status up onto the document', async () => {
    const text = 'Escalation policy: page the on-call lead after fifteen minutes.';
    const { kbId, docId } = await kbWithDoc(ownerToken, org._id.toString(), text, 'Policies');
    const res = await indexDoc(ownerToken, org._id.toString(), kbId, docId).expect(200);
    expect(res.body.data).toEqual({ documentId: docId, indexStatus: 'ready', totalChunks: 1, indexed: 1, failed: 0 });
    const chunks = await OrganizationKnowledgeChunk.find({ documentId: docId }).lean();
    expect(chunks).toHaveLength(1);
    expect(chunks[0]).toMatchObject({ chunkIndex: 0, text, indexStatus: 'ready', embeddingDimensions: 1536, chunkVersion: 'knowledge-chunk-v1' });
    expect(chunks[0].embedding).toHaveLength(1536);
    expect(chunks[0].organizationId.toString()).toBe(org._id.toString());
    const doc = await OrganizationKnowledgeDocument.findById(docId).lean();
    expect(doc).toMatchObject({ indexStatus: 'ready', chunkCount: 1, indexedChunkCount: 1, indexingVersion: 'knowledge-chunk-v1' });
  });

  it('[TC-KB-102] a long document is split into ordered chunks that together cover the text; re-indexing replaces them (no duplicates)', async () => {
    const { kbId, docId } = await kbWithDoc(ownerToken, org._id.toString(), longText, 'Long');
    const first = await indexDoc(ownerToken, org._id.toString(), kbId, docId).expect(200);
    const n = first.body.data.totalChunks;
    expect(n).toBeGreaterThan(1);
    const chunks = await OrganizationKnowledgeChunk.find({ documentId: docId }).sort({ chunkIndex: 1 }).lean();
    expect(chunks.map((c) => c.chunkIndex)).toEqual(Array.from({ length: n }, (_, i) => i));
    expect(chunks[0].text.startsWith('p0w0')).toBe(true);
    expect(chunks[n - 1].text.endsWith('p29w49.')).toBe(true);
    await indexDoc(ownerToken, org._id.toString(), kbId, docId).expect(200);
    expect(await OrganizationKnowledgeChunk.countDocuments({ documentId: docId })).toBe(n);
  });

  it('[TC-KB-103] knowledge-base level indexing indexes every READY document and skips failed/archived ones', async () => {
    const { kbId } = await kbWithDoc(ownerToken, org._id.toString(), 'First ready document text', 'Bulk');
    await api().post(`${kbPath(org._id.toString())}/${kbId}/documents/text`).set(authHeader(ownerToken)).send({ title: 'second', text: 'Second ready document text' }).expect(201);
    const archived = await api().post(`${kbPath(org._id.toString())}/${kbId}/documents/text`).set(authHeader(ownerToken)).send({ title: 'gone', text: 'Archived document text' }).expect(201);
    await api().post(`${kbPath(org._id.toString())}/${kbId}/documents/${archived.body.data.id}/archive`).set(authHeader(ownerToken)).expect(200);
    const res = await api().post(`${kbPath(org._id.toString())}/${kbId}/index`).set(authHeader(ownerToken)).expect(200);
    expect(res.body.data.documentCount).toBe(2);
    expect(res.body.data.results.map((r: { indexStatus: string }) => r.indexStatus)).toEqual(['ready', 'ready']);
    expect(await OrganizationKnowledgeChunk.countDocuments({ knowledgeBaseId: kbId })).toBe(2);
    expect(await OrganizationKnowledgeChunk.countDocuments({ documentId: archived.body.data.id })).toBe(0);
  });

  it('[TC-KB-104] only parsed documents can be indexed: failed is 409, archived is 400, and nothing is chunked', async () => {
    const kb = await api().post(kbPath(org._id.toString())).set(authHeader(ownerToken)).send({ name: 'Preconditions' }).expect(201);
    const kbId = kb.body.data.id;
    const failed = await api()
      .post(`${kbPath(org._id.toString())}/${kbId}/documents/upload`)
      .set(authHeader(ownerToken))
      .attach('file', Buffer.from('garbage'), { filename: 'bad.pdf', contentType: 'application/pdf' })
      .expect(201);
    expect(failed.body.data.status).toBe('failed');
    const r1 = await indexDoc(ownerToken, org._id.toString(), kbId, failed.body.data.id).expect(409);
    expect(r1.body.message).toBe('Document must be parsed successfully before indexing.');
    const text = await api().post(`${kbPath(org._id.toString())}/${kbId}/documents/text`).set(authHeader(ownerToken)).send({ title: 'a', text: 'to archive' }).expect(201);
    await api().post(`${kbPath(org._id.toString())}/${kbId}/documents/${text.body.data.id}/archive`).set(authHeader(ownerToken)).expect(200);
    await indexDoc(ownerToken, org._id.toString(), kbId, text.body.data.id).expect(400);
    expect(await OrganizationKnowledgeChunk.countDocuments({ knowledgeBaseId: kbId })).toBe(0);
  });

  it('[TC-KB-105] embedding provider failure: 502, every chunk marked failed, document index status failed; a retry recovers', async () => {
    const { kbId, docId } = await kbWithDoc(ownerToken, org._id.toString(), 'Provider failure recovery text', 'Failure');
    jest.spyOn(openAIClient().embeddings, 'create').mockRejectedValueOnce(new Error('simulated provider outage'));
    const res = await indexDoc(ownerToken, org._id.toString(), kbId, docId).expect(502);
    expect(res.body.message).toBe('Embedding generation failed for every chunk of this document.');
    const chunks = await OrganizationKnowledgeChunk.find({ documentId: docId }).lean();
    expect(chunks.map((c) => c.indexStatus)).toEqual(['failed']);
    expect(chunks[0].embedding ?? []).toEqual([]);
    expect(await OrganizationKnowledgeDocument.findById(docId).lean()).toMatchObject({ indexStatus: 'failed', indexedChunkCount: 0 });
    const search = await api().post(searchPath(org._id.toString())).set(authHeader(ownerToken)).send({ query: 'Provider failure recovery text', knowledgeBaseIds: [kbId] }).expect(200);
    expect(search.body.data.results).toEqual([]);

    const retry = await indexDoc(ownerToken, org._id.toString(), kbId, docId).expect(200);
    expect(retry.body.data).toMatchObject({ indexStatus: 'ready', indexed: 1, failed: 0 });
    expect(await OrganizationKnowledgeChunk.countDocuments({ documentId: docId, indexStatus: 'ready' })).toBe(1);
  });

  it('[TC-KB-106] a partially missing embedding batch yields a partial index with per-chunk failures recorded', async () => {
    const { kbId, docId } = await kbWithDoc(ownerToken, org._id.toString(), longText, 'Partial');
    const client = openAIClient();
    const original = client.embeddings.create.bind(client.embeddings);
    jest.spyOn(client.embeddings, 'create').mockImplementationOnce((async (body: Parameters<typeof original>[0]) => {
      const real = await original(body);
      return { ...real, data: real.data.slice(0, 1) };
    }) as unknown as typeof original);
    const res = await indexDoc(ownerToken, org._id.toString(), kbId, docId).expect(200);
    expect(res.body.data.indexStatus).toBe('partial');
    expect(res.body.data.indexed).toBe(1);
    expect(res.body.data.failed).toBe(res.body.data.totalChunks - 1);
    expect(await OrganizationKnowledgeDocument.findById(docId).lean()).toMatchObject({ indexStatus: 'partial', indexedChunkCount: 1 });
    expect(await OrganizationKnowledgeChunk.countDocuments({ documentId: docId, indexStatus: 'failed', errorMessage: 'No embedding was returned for this chunk.' })).toBe(
      res.body.data.totalChunks - 1
    );
  });

  it('[TC-KB-113] two concurrent index requests for the same document leave one consistent chunk set matching the document rollup', async () => {
    const { kbId, docId } = await kbWithDoc(ownerToken, org._id.toString(), longText, 'Concurrent');
    const results = await Promise.all([indexDoc(ownerToken, org._id.toString(), kbId, docId), indexDoc(ownerToken, org._id.toString(), kbId, docId)]);
    const statuses = results.map((r) => r.status);
    const doc = await OrganizationKnowledgeDocument.findById(docId).lean();
    const chunks = await OrganizationKnowledgeChunk.find({ documentId: docId }).lean();
    expect({ statuses, server5xx: statuses.filter((s) => s >= 500).length }).toEqual({ statuses, server5xx: 0 });
    expect(chunks).toHaveLength(doc!.chunkCount!);
    expect(chunks.every((c) => c.indexStatus === 'ready')).toBe(true);
    expect(doc?.indexStatus).toBe('ready');
  });

  it('[TC-KB-107] recruiter (view only) cannot index; member cannot search; org B cannot index org A documents', async () => {
    const { kbId, docId } = await kbWithDoc(ownerToken, org._id.toString(), 'Permission boundary text', 'Perms');
    await indexDoc(recruiterToken, org._id.toString(), kbId, docId).expect(403);
    await api().post(`${kbPath(org._id.toString())}/${kbId}/index`).set(authHeader(recruiterToken)).expect(403);
    await api().post(searchPath(org._id.toString())).set(authHeader(memberToken)).send({ query: 'x' }).expect(403);
    await indexDoc(otherOwnerToken, otherOrg._id.toString(), kbId, docId).expect(404);
    expect(await OrganizationKnowledgeChunk.countDocuments({ documentId: docId })).toBe(0);
  });
});

describe('Retrieval (29C) and tenant isolation', () => {
  const sharedText = 'Refund policy: customers may request a refund within thirty days of purchase.';
  let aKb: string;
  let aDoc: string;
  let bKb: string;

  beforeAll(async () => {
    const a = await kbWithDoc(ownerToken, org._id.toString(), sharedText, 'Org A refunds');
    aKb = a.kbId;
    aDoc = a.docId;
    await indexDoc(ownerToken, org._id.toString(), aKb, aDoc).expect(200);
    const second = await api().post(`${kbPath(org._id.toString())}/${aKb}/documents/text`).set(authHeader(ownerToken)).send({ title: 'Shipping', text: 'Shipping takes five business days.' }).expect(201);
    await indexDoc(ownerToken, org._id.toString(), aKb, second.body.data.id).expect(200);
    const b = await kbWithDoc(otherOwnerToken, otherOrg._id.toString(), sharedText, 'Org B refunds');
    bKb = b.kbId;
    await indexDoc(otherOwnerToken, otherOrg._id.toString(), bKb, b.docId).expect(200);
  });

  it('[TC-KB-108] an exact-text query ranks the matching chunk first with similarity 1 and returns safe result fields', async () => {
    const res = await api().post(searchPath(org._id.toString())).set(authHeader(recruiterToken)).send({ query: sharedText, knowledgeBaseIds: [aKb] }).expect(200);
    const results = res.body.data.results;
    expect(res.body.data.query).toBe(sharedText);
    expect(results).toHaveLength(2);
    expect(results[0]).toMatchObject({ knowledgeBaseId: aKb, documentId: aDoc, documentTitle: 'Org A refunds doc', chunkIndex: 0, text: sharedText });
    expect(results[0].score).toBeCloseTo(1, 5);
    expect(results[1].score).toBeLessThan(results[0].score);
    expect(Object.keys(results[0]).sort()).toEqual(['chunkId', 'chunkIndex', 'documentId', 'documentTitle', 'knowledgeBaseId', 'score', 'text']);
  });

  it('[TC-KB-109] org A never retrieves org B chunks, even with identical text or when naming org B knowledge-base ids', async () => {
    const all = await api().post(searchPath(org._id.toString())).set(authHeader(ownerToken)).send({ query: sharedText, limit: 10 }).expect(200);
    const kbIds = new Set(all.body.data.results.map((r: { knowledgeBaseId: string }) => r.knowledgeBaseId));
    expect(kbIds.has(bKb)).toBe(false);
    const bChunkIds = (await OrganizationKnowledgeChunk.find({ organizationId: otherOrg._id }).select('_id').lean()).map((c) => c._id.toString());
    for (const r of all.body.data.results) expect(bChunkIds).not.toContain(r.chunkId);
    const forged = await api().post(searchPath(org._id.toString())).set(authHeader(ownerToken)).send({ query: sharedText, knowledgeBaseIds: [bKb] }).expect(200);
    expect(forged.body.data.results).toEqual([]);
    await api().post(searchPath(otherOrg._id.toString())).set(authHeader(ownerToken)).send({ query: sharedText }).expect(403);
  });

  it('[TC-KB-110] limit is honoured and validated (1..10); query is required (1..500 characters)', async () => {
    const one = await api().post(searchPath(org._id.toString())).set(authHeader(ownerToken)).send({ query: 'refund', limit: 1 }).expect(200);
    expect(one.body.data.results).toHaveLength(1);
    for (const body of [{ query: 'x', limit: 0 }, { query: 'x', limit: 11 }, { query: '' }, { query: 'q'.repeat(501) }, { query: 'x', knowledgeBaseIds: ['nope'] }, { query: 'x', knowledgeBaseIds: 'abc' }]) {
      const res = await api().post(searchPath(org._id.toString())).set(authHeader(ownerToken)).send(body);
      expect({ body, status: res.status }).toEqual({ body, status: 400 });
    }
  });

  it('[TC-KB-111] archived documents and archived knowledge bases drop out of retrieval while their chunks remain stored', async () => {
    const { kbId, docId } = await kbWithDoc(ownerToken, org._id.toString(), 'Ephemeral archived policy text', 'Archivable');
    await indexDoc(ownerToken, org._id.toString(), kbId, docId).expect(200);
    const q = { query: 'Ephemeral archived policy text', knowledgeBaseIds: [kbId] };
    expect((await api().post(searchPath(org._id.toString())).set(authHeader(ownerToken)).send(q).expect(200)).body.data.results).toHaveLength(1);
    await api().post(`${kbPath(org._id.toString())}/${kbId}/documents/${docId}/archive`).set(authHeader(ownerToken)).expect(200);
    expect((await api().post(searchPath(org._id.toString())).set(authHeader(ownerToken)).send(q).expect(200)).body.data.results).toEqual([]);
    expect(await OrganizationKnowledgeChunk.countDocuments({ documentId: docId })).toBe(1);

    const other = await kbWithDoc(ownerToken, org._id.toString(), 'Knowledge base archive policy text', 'KB archivable');
    await indexDoc(ownerToken, org._id.toString(), other.kbId, other.docId).expect(200);
    await api().post(`${kbPath(org._id.toString())}/${other.kbId}/archive`).set(authHeader(ownerToken)).expect(200);
    const res = await api().post(searchPath(org._id.toString())).set(authHeader(ownerToken)).send({ query: 'Knowledge base archive policy text' }).expect(200);
    expect(res.body.data.results.map((r: { knowledgeBaseId: string }) => r.knowledgeBaseId)).not.toContain(other.kbId);
    await indexDoc(ownerToken, org._id.toString(), other.kbId, other.docId).expect(400);
  });

  it('[TC-KB-112] an organization with nothing indexed gets an empty result without calling the embedding provider', async () => {
    const fresh = await createOrganization({ type: OrganizationType.COMPANY });
    const spy = jest.spyOn(openAIClient().embeddings, 'create');
    const res = await api().post(searchPath(fresh.organization._id.toString())).set(authHeader(await tokenFor(fresh.owner))).send({ query: 'anything' }).expect(200);
    expect(res.body.data).toEqual({ query: 'anything', results: [] });
    expect(spy).not.toHaveBeenCalled();
  });
});
