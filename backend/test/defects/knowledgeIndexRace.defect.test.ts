/**
 * QA Phase 2B — QA-BL-122 (P2, open): concurrent (re)indexing of one knowledge
 * document can fail with a 500. Found as an intermittent failure of TC-KB-113
 * in the second Phase 2B regression run; made deterministic here.
 *
 * ROOT CAUSE: OrganizationKnowledgeIndexService rebuilds without any claim:
 * delete this document's chunks, insertMany the new set, then save each chunk
 * with its embedding. If request B's delete runs after request A inserted its
 * chunks, the requests collide: depending on the interleaving the loser gets a
 * raw duplicate-key error (409 DUPLICATE_RECORD) or, when its chunk.save()
 * finds no document, a 500 (seen in run 2). The test forces one interleaving
 * deterministically: the first chunk update is held until the second delete
 * has run.
 */
import { api } from '../api/helpers/app';
import { authHeader, createOrganization, tokenFor } from '../api/helpers/factories';
import { OrganizationType } from '../../src/constants/organization';
import OrganizationKnowledgeChunk from '../../src/models/OrganizationKnowledgeChunk.model';
import OrganizationKnowledgeDocument from '../../src/models/OrganizationKnowledgeDocument.model';
import { Gate, intercept, restoreRaceBarriers } from './helpers/raceBarrier';

afterEach(() => restoreRaceBarriers());

const longText = Array.from({ length: 30 }, (_, p) => Array.from({ length: 50 }, (_, w) => `p${p}w${w}`).join(' ') + '.').join('\n\n');

describe('QA-BL-122 — concurrent knowledge document indexing', () => {
  it('[TC-KB-904] QA-BL-122: two concurrent index requests for one document never fail with an internal error and leave one consistent chunk set', async () => {
    const { organization, owner } = await createOrganization({ type: OrganizationType.COMPANY });
    const token = await tokenFor(owner);
    const base = `/api/v1/organizations/${organization._id}/knowledge-bases`;
    const kb = await api().post(base).set(authHeader(token)).send({ name: 'Race KB' }).expect(201);
    const doc = await api().post(`${base}/${kb.body.data.id}/documents/text`).set(authHeader(token)).send({ title: 'Race doc', text: longText }).expect(201);
    const docId = doc.body.data.id as string;
    // Deterministic interleaving: the first request's first chunk update waits until the second request's delete ran.
    const secondDeleteDone = new Gate(1, 3000);
    let deletes = 0;
    intercept({ model: 'OrganizationKnowledgeChunk', op: 'deleteMany', where: (f) => String(f.documentId) === docId }, async (proceed) => {
      deletes += 1;
      const result = await proceed();
      if (deletes === 2) secondDeleteDone.open();
      return result;
    });
    let held = false;
    intercept({ model: 'OrganizationKnowledgeChunk', op: 'save', isNew: false, where: (d) => String(d.get('documentId')) === docId }, async (proceed) => {
      if (!held) {
        held = true;
        await secondDeleteDone.arrive();
      }
      return proceed();
    });

    const results = await Promise.all([0, 1].map(() => api().post(`${base}/${kb.body.data.id}/documents/${docId}/index`).set(authHeader(token))));

    // Correct: both succeed, or the loser is told indexing is already in progress. Never a 5xx, and never a raw
    // duplicate-key error (today: 409 "A record with the same details already exists", or 500 DocumentNotFoundError).
    for (const r of results) {
      if (r.status !== 200) {
        expect(r.status).toBe(409);
        expect(r.body.message).toMatch(/in progress/i);
      }
    }
    const stored = await OrganizationKnowledgeDocument.findById(docId).lean();
    expect(await OrganizationKnowledgeChunk.countDocuments({ documentId: docId })).toBe(stored!.chunkCount);
  });
});
