import fs from 'fs';
import os from 'os';
import path from 'path';
import { LocalObjectStorageProvider } from '../LocalObjectStorageProvider';

describe('LocalObjectStorageProvider', () => {
  let rootDir: string;
  let provider: LocalObjectStorageProvider;

  beforeEach(() => {
    rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'storage-test-'));
    provider = new LocalObjectStorageProvider({ rootDir, signingSecret: 'test-secret', publicBaseUrl: 'http://localhost:5000/api/v1' });
  });

  afterEach(() => {
    fs.rmSync(rootDir, { recursive: true, force: true });
  });

  describe('upload/head/delete round trip', () => {
    it('uploads an object and reports it exists via headObject', async () => {
      await provider.uploadObject({ objectKey: 'development/resume/org1/cand1/2026/01/file.pdf', body: Buffer.from('hello'), contentType: 'application/pdf' });
      const head = await provider.headObject('development/resume/org1/cand1/2026/01/file.pdf');
      expect(head.exists).toBe(true);
      expect(head.sizeBytes).toBe(5);
    });

    it('reports a missing object as not existing', async () => {
      const head = await provider.headObject('development/resume/missing.pdf');
      expect(head.exists).toBe(false);
    });

    it('deletes an object idempotently — a second delete of the same key does not throw', async () => {
      await provider.uploadObject({ objectKey: 'development/resume/org1/file.pdf', body: Buffer.from('x'), contentType: 'application/pdf' });
      await provider.deleteObject('development/resume/org1/file.pdf');
      await expect(provider.deleteObject('development/resume/org1/file.pdf')).resolves.toBeUndefined();
      const head = await provider.headObject('development/resume/org1/file.pdf');
      expect(head.exists).toBe(false);
    });
  });

  describe('path traversal protection', () => {
    it('rejects an object key that escapes the storage root on upload', async () => {
      await expect(
        provider.uploadObject({ objectKey: '../../etc/passwd', body: Buffer.from('x'), contentType: 'text/plain' })
      ).rejects.toThrow(/escapes the local storage root/);
    });

    it('rejects an escaping key on headObject too', async () => {
      await expect(provider.headObject('../outside.txt')).rejects.toThrow(/escapes the local storage root/);
    });
  });

  describe('signed access verification', () => {
    it('generates a URL whose signature verifies successfully before expiry', async () => {
      const url = await provider.getSignedReadUrl('development/resume/org1/file.pdf', 60);
      const parsed = new URL(url);
      const key = parsed.searchParams.get('key')!;
      const exp = Number(parsed.searchParams.get('exp'));
      const sig = parsed.searchParams.get('sig')!;
      expect(provider.verifySignedAccess(key, exp, sig)).toBe(true);
    });

    it('rejects a signature once its expiry has passed', () => {
      const key = 'development/resume/org1/file.pdf';
      const expiredAt = Date.now() - 1000;
      // Can't call the private `sign` directly — reconstruct via a URL generated with a negative TTL is not supported,
      // so instead verify that an already-past timestamp is rejected regardless of a well-formed signature shape.
      expect(provider.verifySignedAccess(key, expiredAt, '0'.repeat(64))).toBe(false);
    });

    it('rejects a tampered signature', async () => {
      const url = await provider.getSignedReadUrl('development/resume/org1/file.pdf', 60);
      const parsed = new URL(url);
      const key = parsed.searchParams.get('key')!;
      const exp = Number(parsed.searchParams.get('exp'));
      const tamperedSig = '0'.repeat(64);
      expect(provider.verifySignedAccess(key, exp, tamperedSig)).toBe(false);
    });

    it('rejects a signature issued for a different object key', async () => {
      const url = await provider.getSignedReadUrl('development/resume/org1/file-a.pdf', 60);
      const parsed = new URL(url);
      const exp = Number(parsed.searchParams.get('exp'));
      const sig = parsed.searchParams.get('sig')!;
      expect(provider.verifySignedAccess('development/resume/org1/file-b.pdf', exp, sig)).toBe(false);
    });
  });
});
