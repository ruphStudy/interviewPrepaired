/**
 * QA Phase 2 (group H, storage) — the local object-storage provider that
 * backs knowledge-document uploads in development/QA, and its signed
 * dev-storage read route (GET /api/v1/dev-storage/read). The QA guard pins
 * STORAGE_PROVIDER=local into a temporary folder; S3 is never contacted.
 */
import { api } from '../helpers/app';
import { authHeader, createOrganization, tokenFor } from '../helpers/factories';
import { OrganizationType } from '../../../src/constants/organization';
import OrganizationKnowledgeDocument from '../../../src/models/OrganizationKnowledgeDocument.model';
import { getLocalObjectStorageProvider, getObjectStorageProvider } from '../../../src/storage';
import { fileStorageService } from '../../../src/services/FileStorageService';
import { StoredFileCategory } from '../../../src/constants/storage';

const readUrl = (url: string): string => {
  const parsed = new URL(url);
  return `${parsed.pathname}${parsed.search}`;
};

let storedKey: string;
const content = Buffer.from('Signed read check: confidential knowledge text');

beforeAll(async () => {
  const { organization, owner } = await createOrganization({ type: OrganizationType.COMPANY });
  const token = await tokenFor(owner);
  const kb = await api().post(`/api/v1/organizations/${organization._id}/knowledge-bases`).set(authHeader(token)).send({ name: 'Storage KB' }).expect(201);
  const doc = await api()
    .post(`/api/v1/organizations/${organization._id}/knowledge-bases/${kb.body.data.id}/documents/upload`)
    .set(authHeader(token))
    .attach('file', content, { filename: 'stored.txt', contentType: 'text/plain' })
    .expect(201);
  storedKey = (await OrganizationKnowledgeDocument.findById(doc.body.data.id).lean())!.storedFileName!;
});

describe('Local object storage and signed reads', () => {
  it('[TC-STOR-001] QA runs use the local provider (never S3) and object keys are server-generated, never derived from the client file name', () => {
    expect(getObjectStorageProvider()?.name).toBe('local');
    expect(storedKey).not.toContain('stored');
    expect(storedKey.endsWith('.txt')).toBe(true);
  });

  it('[TC-STOR-002] a valid signed URL streams the exact stored bytes without any session', async () => {
    const { url, expiresAt } = await fileStorageService.getSignedReadUrl(storedKey, 60);
    expect(expiresAt.getTime()).toBeGreaterThan(Date.now());
    const res = await api().get(readUrl(url)).buffer(true).parse((r, cb) => {
      const parts: Buffer[] = [];
      r.on('data', (c: Buffer) => parts.push(c));
      r.on('end', () => cb(null, Buffer.concat(parts)));
    }).expect(200);
    expect(Buffer.compare(res.body as Buffer, content)).toBe(0);
  });

  it('[TC-STOR-003] a tampered signature, a different key or a missing parameter is 403 FILE_ACCESS_DENIED', async () => {
    const { url } = await fileStorageService.getSignedReadUrl(storedKey, 60);
    const u = new URL(url);
    const sig = u.searchParams.get('sig')!;
    const tampered = new URL(url);
    tampered.searchParams.set('sig', `${sig.slice(0, -1)}${sig.endsWith('0') ? '1' : '0'}`);
    const otherKey = new URL(url);
    otherKey.searchParams.set('key', storedKey.replace(/[^/]+$/, 'another.txt'));
    const noSig = new URL(url);
    noSig.searchParams.delete('sig');
    for (const candidate of [tampered, otherKey, noSig]) {
      const res = await api().get(`${candidate.pathname}${candidate.search}`);
      expect({ status: res.status, code: res.body.code }).toEqual({ status: 403, code: 'FILE_ACCESS_DENIED' });
    }
  });

  it('[TC-STOR-004] an expired signed URL is refused (403) even with a correct signature', async () => {
    const provider = getLocalObjectStorageProvider()!;
    const pastUrl = await provider.getSignedReadUrl(storedKey, -5);
    const res = await api().get(readUrl(pastUrl)).expect(403);
    expect(res.body.code).toBe('FILE_ACCESS_DENIED');
  });

  it('[TC-STOR-005] a correctly signed URL for an object that does not exist is 404 FILE_NOT_FOUND', async () => {
    const missing = storedKey.replace(/[^/]+$/, 'never-written.txt');
    const { url } = await fileStorageService.getSignedReadUrl(missing, 60);
    const res = await api().get(readUrl(url)).expect(404);
    expect(res.body.code).toBe('FILE_NOT_FOUND');
  });

  it('[TC-STOR-006] an unsigned path-traversal key is refused with 403 before any file is touched', async () => {
    const exp = String(Date.now() + 60_000);
    const res = await api().get('/api/v1/dev-storage/read').query({ key: '../../../etc/hosts', exp, sig: 'a'.repeat(64) }).expect(403);
    expect(res.body.code).toBe('FILE_ACCESS_DENIED');
    expect(JSON.stringify(res.body)).not.toContain('localhost');
  });

  it('[TC-STOR-007] upload -> head -> delete round trip through FileStorageService; delete of a missing object is a no-op', async () => {
    const up = await fileStorageService.uploadFile({ category: StoredFileCategory.KNOWLEDGE_BASE, scope: ['qa-scope'], buffer: Buffer.from('round trip'), extension: '.txt', contentType: 'text/plain' });
    expect(up).toMatchObject({ provider: 'local', sizeBytes: 10 });
    expect(await fileStorageService.headFile(up.objectKey)).toEqual({ exists: true, sizeBytes: 10 });
    await fileStorageService.deleteFile(up.objectKey);
    expect(await fileStorageService.headFile(up.objectKey)).toEqual({ exists: false });
    await expect(fileStorageService.deleteFile(up.objectKey)).resolves.toBeUndefined();
  });
});
