/**
 * QA Phase 2 (group H, M13) — organization knowledge bases (29A) and their
 * documents (29B): CRUD, text documents, real file uploads parsed by the
 * product's own extractors (generated TXT/PDF/DOCX), reprocessing from the
 * stored original, archive semantics, role permissions and cross-tenant
 * isolation. Files go to the QA local object-storage folder (the guard pins
 * STORAGE_PROVIDER=local), never S3.
 */
import fs from 'fs';
import crypto from 'crypto';
import { Types } from 'mongoose';
import { api } from '../helpers/app';
import { addMember, authHeader, createOrganization, createUserWithToken, tokenFor } from '../helpers/factories';
import { OrganizationMemberRole } from '../../../src/constants/organizationMember';
import { OrganizationStatus, OrganizationType } from '../../../src/constants/organization';
import Organization, { IOrganization } from '../../../src/models/Organization.model';
import OrganizationKnowledgeBase from '../../../src/models/OrganizationKnowledgeBase.model';
import OrganizationKnowledgeDocument from '../../../src/models/OrganizationKnowledgeDocument.model';
import { getLocalObjectStorageProvider } from '../../../src/storage';
import { makeDocx, makePdf } from './fixtures';

const kbPath = (orgId: string) => `/api/v1/organizations/${orgId}/knowledge-bases`;

let org: IOrganization;
let ownerToken: string;
let trainerToken: string;
let recruiterToken: string;
let memberToken: string;
let otherOrg: IOrganization;
let otherOwnerToken: string;

beforeAll(async () => {
  const a = await createOrganization({ type: OrganizationType.COMPANY });
  org = a.organization;
  ownerToken = await tokenFor(a.owner);
  const trainer = await createUserWithToken({ label: 'kb-trainer' });
  await addMember(org, trainer.user, OrganizationMemberRole.TRAINER);
  trainerToken = trainer.token;
  const recruiter = await createUserWithToken({ label: 'kb-recruiter' });
  await addMember(org, recruiter.user, OrganizationMemberRole.RECRUITER);
  recruiterToken = recruiter.token;
  const member = await createUserWithToken({ label: 'kb-member' });
  await addMember(org, member.user, OrganizationMemberRole.MEMBER);
  memberToken = member.token;
  const b = await createOrganization({ type: OrganizationType.COMPANY });
  otherOrg = b.organization;
  otherOwnerToken = await tokenFor(b.owner);
});

async function createKb(token: string, organizationId: string, name: string): Promise<string> {
  const res = await api().post(kbPath(organizationId)).set(authHeader(token)).send({ name }).expect(201);
  return res.body.data.id;
}

describe('Knowledge base CRUD (29A)', () => {
  let kbId: string;

  it('[TC-KB-001] owner creates a knowledge base; it is persisted active with zero documents', async () => {
    const res = await api()
      .post(kbPath(org._id.toString()))
      .set(authHeader(ownerToken))
      .send({ name: '  Engineering handbook  ', description: 'Internal practices', organizationId: otherOrg._id.toString(), status: 'archived' })
      .expect(201);
    expect(res.body.data).toMatchObject({ name: 'Engineering handbook', description: 'Internal practices', status: 'active', documentCount: 0, knowledgeVersion: 'organization-kb-v1' });
    kbId = res.body.data.id;
    const row = await OrganizationKnowledgeBase.findById(kbId).lean();
    expect(row?.organizationId.toString()).toBe(org._id.toString());
    expect(row?.status).toBe('active');
  });

  it('[TC-KB-002] trainer (question-sets:manage) can create; recruiter (view only) and member (no access) cannot', async () => {
    await createKb(trainerToken, org._id.toString(), 'Trainer KB');
    await api().post(kbPath(org._id.toString())).set(authHeader(recruiterToken)).send({ name: 'Recruiter KB' }).expect(403);
    await api().post(kbPath(org._id.toString())).set(authHeader(memberToken)).send({ name: 'Member KB' }).expect(403);
    await api().get(kbPath(org._id.toString())).set(authHeader(memberToken)).expect(403);
    expect(await OrganizationKnowledgeBase.countDocuments({ organizationId: org._id })).toBe(2);
  });

  it('[TC-KB-003] list is newest first and carries per-knowledge-base document counts', async () => {
    await api().post(`${kbPath(org._id.toString())}/${kbId}/documents/text`).set(authHeader(ownerToken)).send({ title: 'Doc one', text: 'Hello knowledge' }).expect(201);
    const res = await api().get(kbPath(org._id.toString())).set(authHeader(recruiterToken)).expect(200);
    expect(res.body.data.knowledgeBases.map((k: { name: string; documentCount: number }) => [k.name, k.documentCount])).toEqual([
      ['Trainer KB', 0],
      ['Engineering handbook', 1],
    ]);
  });

  it('[TC-KB-004] invalid names/descriptions are rejected with 400 and nothing is created', async () => {
    const before = await OrganizationKnowledgeBase.countDocuments({});
    const cases: Array<[Record<string, unknown>, string]> = [
      [{ name: '   ' }, 'name is required'],
      [{}, 'name is required'],
      [{ name: 'x'.repeat(201) }, 'name cannot exceed 200 characters'],
      [{ name: 'ok', description: 'd'.repeat(1001) }, 'description cannot exceed 1000 characters'],
    ];
    for (const [body, message] of cases) {
      const res = await api().post(kbPath(org._id.toString())).set(authHeader(ownerToken)).send(body);
      expect({ status: res.status, message: res.body.message }).toEqual({ status: 400, message });
    }
    expect(await OrganizationKnowledgeBase.countDocuments({})).toBe(before);
  });

  it('[TC-KB-005] PATCH renames and keeps the existing description; the change is persisted and readable', async () => {
    const res = await api().patch(`${kbPath(org._id.toString())}/${kbId}`).set(authHeader(trainerToken)).send({ name: 'Engineering handbook v2' }).expect(200);
    expect(res.body.data).toMatchObject({ name: 'Engineering handbook v2', description: 'Internal practices', documentCount: 1 });
    const got = await api().get(`${kbPath(org._id.toString())}/${kbId}`).set(authHeader(recruiterToken)).expect(200);
    expect(got.body.data.name).toBe('Engineering handbook v2');
  });

  it('[TC-KB-006] malformed ids are 400 and unknown ids are 404', async () => {
    await api().get(`${kbPath(org._id.toString())}/not-an-id`).set(authHeader(ownerToken)).expect(400);
    await api().get(`${kbPath(org._id.toString())}/${new Types.ObjectId().toString()}`).set(authHeader(ownerToken)).expect(404);
    await api().get(`${kbPath(org._id.toString())}/${kbId}/documents/not-an-id`).set(authHeader(ownerToken)).expect(400);
  });

  it('[TC-KB-007] org B cannot read, rename or archive org A knowledge bases through either org path', async () => {
    await api().get(`${kbPath(org._id.toString())}/${kbId}`).set(authHeader(otherOwnerToken)).expect(403);
    await api().get(`${kbPath(otherOrg._id.toString())}/${kbId}`).set(authHeader(otherOwnerToken)).expect(404);
    await api().patch(`${kbPath(otherOrg._id.toString())}/${kbId}`).set(authHeader(otherOwnerToken)).send({ name: 'pwned' }).expect(404);
    await api().post(`${kbPath(otherOrg._id.toString())}/${kbId}/archive`).set(authHeader(otherOwnerToken)).expect(404);
    const list = await api().get(kbPath(otherOrg._id.toString())).set(authHeader(otherOwnerToken)).expect(200);
    expect(list.body.data.knowledgeBases).toEqual([]);
    const row = await OrganizationKnowledgeBase.findById(kbId).lean();
    expect(row).toMatchObject({ name: 'Engineering handbook v2', status: 'active' });
  });

  it('[TC-KB-008] archive is idempotent and makes the knowledge base read-only (edits and new documents are 400)', async () => {
    const id = await createKb(ownerToken, org._id.toString(), 'To archive');
    const first = await api().post(`${kbPath(org._id.toString())}/${id}/archive`).set(authHeader(ownerToken)).expect(200);
    const second = await api().post(`${kbPath(org._id.toString())}/${id}/archive`).set(authHeader(ownerToken)).expect(200);
    expect([first.body.data.status, second.body.data.status]).toEqual(['archived', 'archived']);
    const edit = await api().patch(`${kbPath(org._id.toString())}/${id}`).set(authHeader(ownerToken)).send({ name: 'nope' }).expect(400);
    expect(edit.body.message).toBe('This knowledge base is archived and read-only');
    await api().post(`${kbPath(org._id.toString())}/${id}/documents/text`).set(authHeader(ownerToken)).send({ title: 't', text: 'x' }).expect(400);
    await api()
      .post(`${kbPath(org._id.toString())}/${id}/documents/upload`)
      .set(authHeader(ownerToken))
      .attach('file', Buffer.from('plain text'), { filename: 'notes.txt', contentType: 'text/plain' })
      .expect(400);
    expect(await OrganizationKnowledgeDocument.countDocuments({ knowledgeBaseId: id })).toBe(0);
    await api().get(`${kbPath(org._id.toString())}/${id}/documents`).set(authHeader(ownerToken)).expect(200);
  });

  it('[TC-KB-009] knowledge bases are company-only (institute 400) and a suspended company is read-only (409 on create)', async () => {
    const inst = await createOrganization({ type: OrganizationType.INSTITUTE });
    const instRes = await api().get(kbPath(inst.organization._id.toString())).set(authHeader(await tokenFor(inst.owner))).expect(400);
    expect(instRes.body.message).toBe('This organization is not a company');
    const s = await createOrganization({ type: OrganizationType.COMPANY });
    const sToken = await tokenFor(s.owner);
    await Organization.updateOne({ _id: s.organization._id }, { $set: { status: OrganizationStatus.SUSPENDED } });
    await api().get(kbPath(s.organization._id.toString())).set(authHeader(sToken)).expect(200);
    await api().post(kbPath(s.organization._id.toString())).set(authHeader(sToken)).send({ name: 'Blocked' }).expect(409);
  });
});

describe('Knowledge documents (29B)', () => {
  let kbId: string;
  const docs = () => `${kbPath(org._id.toString())}/${kbId}/documents`;

  beforeAll(async () => {
    kbId = await createKb(ownerToken, org._id.toString(), 'Documents KB');
  });

  it('[TC-KB-010] a text document is normalized, counted and stored ready; list hides text, detail previews it, content returns it in full', async () => {
    const raw = 'Line one   \r\nLine two\r\n\r\n\r\n\r\nParagraph two\twith\t\t\ttabs';
    const res = await api().post(`${docs()}/text`).set(authHeader(trainerToken)).send({ title: 'Runbook', description: 'On-call', text: raw }).expect(201);
    expect(res.body.data).toMatchObject({ title: 'Runbook', sourceType: 'text', status: 'ready', parsingVersion: 'knowledge-document-parser-v1' });
    const expected = 'Line one\nLine two\n\nParagraph two\twith tabs';
    expect(res.body.data.parsedTextPreview).toBe(expected);
    expect(res.body.data.characterCount).toBe(expected.length);
    expect(res.body.data.wordCount).toBe(8);
    const id = res.body.data.id;

    const list = await api().get(docs()).set(authHeader(recruiterToken)).expect(200);
    expect(list.body.data.documents).toHaveLength(1);
    expect(list.body.data.documents[0]).not.toHaveProperty('rawText');
    expect(list.body.data.documents[0]).not.toHaveProperty('parsedTextPreview');
    const content = await api().get(`${docs()}/${id}/content`).set(authHeader(recruiterToken)).expect(200);
    expect(content.body.data).toEqual({ id, rawText: expected });
  });

  it('[TC-KB-011] the detail preview is bounded to 500 characters while content returns the full text', async () => {
    const text = 'abcdefghij '.repeat(100).trim();
    const res = await api().post(`${docs()}/text`).set(authHeader(ownerToken)).send({ title: 'Long', text }).expect(201);
    expect(res.body.data.parsedTextPreview).toHaveLength(500);
    const content = await api().get(`${docs()}/${res.body.data.id}/content`).set(authHeader(ownerToken)).expect(200);
    expect(content.body.data.rawText).toBe(text);
  });

  it('[TC-KB-012] text document validation: missing title, blank text and >100000 characters are 400 with no write', async () => {
    const before = await OrganizationKnowledgeDocument.countDocuments({ knowledgeBaseId: kbId });
    for (const body of [{ text: 'x' }, { title: 'x', text: '    ' }, { title: 'x', text: 'y'.repeat(100_001) }, { title: 't'.repeat(201), text: 'x' }]) {
      const res = await api().post(`${docs()}/text`).set(authHeader(ownerToken)).send(body);
      expect({ status: res.status, message: res.body.message }).toEqual({ status: 400, message: 'Validation Error' });
    }
    expect(await OrganizationKnowledgeDocument.countDocuments({ knowledgeBaseId: kbId })).toBe(before);
  });

  it('[TC-KB-013] recruiter (view only) and member cannot create documents', async () => {
    await api().post(`${docs()}/text`).set(authHeader(recruiterToken)).send({ title: 'x', text: 'y' }).expect(403);
    await api().post(`${docs()}/text`).set(authHeader(memberToken)).send({ title: 'x', text: 'y' }).expect(403);
  });

  it('[TC-KB-014] a .txt upload is stored in local object storage with a server-generated key and checksum, then parsed ready', async () => {
    const body = Buffer.from('Deployment checklist\n\nAlways run migrations first.');
    const res = await api()
      .post(`${docs()}/upload`)
      .set(authHeader(ownerToken))
      .field('title', 'Checklist')
      .attach('file', body, { filename: '../../etc/odd name$.txt', contentType: 'text/plain' })
      .expect(201);
    expect(res.body.data).toMatchObject({ title: 'Checklist', sourceType: 'file', status: 'ready', mimeType: 'text/plain', fileSizeBytes: body.length, originalFileName: 'odd name_.txt' });
    const row = await OrganizationKnowledgeDocument.findById(res.body.data.id).lean();
    expect(row?.storageProvider).toBe('local');
    expect(row?.checksumSha256).toBe(crypto.createHash('sha256').update(body).digest('hex'));
    expect(row?.storedFileName).toContain(org._id.toString());
    expect(row?.storedFileName).not.toContain('odd');
    const onDisk = await fs.promises.readFile(getLocalObjectStorageProvider()!.resolveAbsolutePath(row!.storedFileName!));
    expect(onDisk.equals(body)).toBe(true);
    expect(row?.rawText).toBe('Deployment checklist\n\nAlways run migrations first.');
  });

  it('[TC-KB-015] a generated PDF is parsed by the product PDF extractor; title defaults to the file name', async () => {
    const res = await api()
      .post(`${docs()}/upload`)
      .set(authHeader(trainerToken))
      .attach('file', makePdf('Incident severity matrix for QA'), { filename: 'severity.pdf', contentType: 'application/pdf' })
      .expect(201);
    expect(res.body.data).toMatchObject({ title: 'severity', status: 'ready', mimeType: 'application/pdf' });
    expect(res.body.data.parsedTextPreview).toContain('Incident severity matrix for QA');
  });

  it('[TC-KB-016] a generated DOCX is parsed by the product DOCX extractor, preserving paragraphs', async () => {
    const res = await api()
      .post(`${docs()}/upload`)
      .set(authHeader(ownerToken))
      .attach('file', await makeDocx(['Onboarding guide', 'Request laptop access on day one.']), {
        filename: 'onboarding.docx',
        contentType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      })
      .expect(201);
    expect(res.body.data.status).toBe('ready');
    expect(res.body.data.parsedTextPreview).toBe('Onboarding guide\n\nRequest laptop access on day one.');
  });

  it('[TC-KB-017] an unparseable PDF is kept as a failed document with a safe parse error and no text', async () => {
    const res = await api()
      .post(`${docs()}/upload`)
      .set(authHeader(ownerToken))
      .attach('file', Buffer.from('this is not a pdf at all'), { filename: 'broken.pdf', contentType: 'application/pdf' })
      .expect(201);
    expect(res.body.data).toMatchObject({ status: 'failed', parseError: 'Failed to parse this document.' });
    expect(res.body.data.parsedTextPreview).toBeUndefined();
    const row = await OrganizationKnowledgeDocument.findById(res.body.data.id).lean();
    expect(row?.rawText).toBeUndefined();
  });

  it('[TC-KB-018] upload without a file is 400 and an empty file is 400; neither creates a document', async () => {
    const before = await OrganizationKnowledgeDocument.countDocuments({ knowledgeBaseId: kbId });
    const none = await api().post(`${docs()}/upload`).set(authHeader(ownerToken)).field('title', 'x').expect(400);
    expect(none.body.message).toBe('A file is required');
    const empty = await api().post(`${docs()}/upload`).set(authHeader(ownerToken)).attach('file', Buffer.alloc(0), { filename: 'empty.txt', contentType: 'text/plain' }).expect(400);
    expect(empty.body.message).toBe('Uploaded file is empty');
    expect(await OrganizationKnowledgeDocument.countDocuments({ knowledgeBaseId: kbId })).toBe(before);
  });

  it('[TC-KB-019] reprocess re-reads the stored original: a text document cannot be reprocessed, a file document is re-parsed', async () => {
    const text = await api().post(`${docs()}/text`).set(authHeader(ownerToken)).send({ title: 'T', text: 'body' }).expect(201);
    const r1 = await api().post(`${docs()}/${text.body.data.id}/reprocess`).set(authHeader(ownerToken)).expect(400);
    expect(r1.body.message).toBe('Only file-based documents with a retained original file can be reprocessed');

    const up = await api().post(`${docs()}/upload`).set(authHeader(ownerToken)).attach('file', Buffer.from('Original stored text'), { filename: 'r.txt', contentType: 'text/plain' }).expect(201);
    await OrganizationKnowledgeDocument.updateOne({ _id: up.body.data.id }, { $set: { rawText: 'tampered', status: 'failed', parseError: 'x' } });
    const r2 = await api().post(`${docs()}/${up.body.data.id}/reprocess`).set(authHeader(trainerToken)).expect(200);
    expect(r2.body.data).toMatchObject({ status: 'ready', parsedTextPreview: 'Original stored text' });
    expect(r2.body.data.parseError).toBeUndefined();
  });

  it('[TC-KB-020] reprocess when the stored original is gone is 409 and the document is left unchanged', async () => {
    const up = await api().post(`${docs()}/upload`).set(authHeader(ownerToken)).attach('file', Buffer.from('Soon deleted'), { filename: 'gone.txt', contentType: 'text/plain' }).expect(201);
    const row = await OrganizationKnowledgeDocument.findById(up.body.data.id).lean();
    await fs.promises.unlink(getLocalObjectStorageProvider()!.resolveAbsolutePath(row!.storedFileName!));
    const res = await api().post(`${docs()}/${up.body.data.id}/reprocess`).set(authHeader(ownerToken)).expect(409);
    expect(res.body.message).toBe('The original file could not be located for reprocessing');
    expect((await OrganizationKnowledgeDocument.findById(up.body.data.id).lean())?.status).toBe('ready');
  });

  it('[TC-KB-021] archiving a document is idempotent, keeps it listed as archived, and blocks reprocessing', async () => {
    const up = await api().post(`${docs()}/upload`).set(authHeader(ownerToken)).attach('file', Buffer.from('Archive me'), { filename: 'a.txt', contentType: 'text/plain' }).expect(201);
    const id = up.body.data.id;
    await api().post(`${docs()}/${id}/archive`).set(authHeader(ownerToken)).expect(200);
    const again = await api().post(`${docs()}/${id}/archive`).set(authHeader(ownerToken)).expect(200);
    expect(again.body.data.status).toBe('archived');
    const re = await api().post(`${docs()}/${id}/reprocess`).set(authHeader(ownerToken)).expect(400);
    expect(re.body.message).toBe('This document is archived and read-only');
    await api().post(`${docs()}/${id}/archive`).set(authHeader(recruiterToken)).expect(403);
  });

  it('[TC-KB-022] documents are scoped to their knowledge base and organization (404 across KBs and tenants)', async () => {
    const text = await api().post(`${docs()}/text`).set(authHeader(ownerToken)).send({ title: 'Secret', text: 'confidential org A text' }).expect(201);
    const id = text.body.data.id;
    const otherKb = await createKb(ownerToken, org._id.toString(), 'Second KB');
    await api().get(`${kbPath(org._id.toString())}/${otherKb}/documents/${id}`).set(authHeader(ownerToken)).expect(404);
    const bKb = await createKb(otherOwnerToken, otherOrg._id.toString(), 'Org B KB');
    for (const path of [`${bKb}/documents/${id}`, `${bKb}/documents/${id}/content`, `${kbId}/documents/${id}/content`]) {
      const res = await api().get(`${kbPath(otherOrg._id.toString())}/${path}`).set(authHeader(otherOwnerToken));
      expect({ path, status: res.status }).toEqual({ path, status: 404 });
    }
    await api().post(`${kbPath(otherOrg._id.toString())}/${bKb}/documents/${id}/archive`).set(authHeader(otherOwnerToken)).expect(404);
    expect((await OrganizationKnowledgeDocument.findById(id).lean())?.status).toBe('ready');
  });
});
