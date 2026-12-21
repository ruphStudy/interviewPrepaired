import fs from 'fs';
import os from 'os';
import path from 'path';
import crypto from 'crypto';
import { StoredFileCategory } from '../../constants/storage';

describe('FileStorageService — safe object-key generation (local provider)', () => {
  let rootDir: string;

  beforeEach(() => {
    rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'filestorage-test-'));
    process.env.NODE_ENV = 'test';
    process.env.STORAGE_PROVIDER = 'local';
    process.env.LOCAL_STORAGE_PATH = rootDir;
  });

  afterEach(() => {
    fs.rmSync(rootDir, { recursive: true, force: true });
    delete process.env.STORAGE_PROVIDER;
    delete process.env.LOCAL_STORAGE_PATH;
  });

  function loadService() {
    let fileStorageService: typeof import('../FileStorageService').fileStorageService;
    jest.isolateModules(() => {
      // eslint-disable-next-line @typescript-eslint/no-var-requires
      fileStorageService = require('../FileStorageService').fileStorageService;
    });
    return fileStorageService!;
  }

  it('never derives the object key from the original filename, and embeds category + scope + a UUID', async () => {
    const service = loadService();
    const buffer = Buffer.from('resume contents');

    const result = await service.uploadFile({
      category: StoredFileCategory.RESUME,
      scope: ['org123', 'candidate456'],
      buffer,
      extension: '.pdf',
      contentType: 'application/pdf',
    });

    expect(result.provider).toBe('local');
    expect(result.objectKey).toMatch(/^test\/resume\/org123\/candidate456\/\d{4}\/\d{2}\/[0-9a-f-]{36}\.pdf$/);
    // Never contains anything resembling the (hypothetical) original filename.
    expect(result.objectKey).not.toMatch(/resume\.pdf$/i);
  });

  it('computes a real SHA-256 checksum of the uploaded bytes', async () => {
    const service = loadService();
    const buffer = Buffer.from('checksum me');
    const expected = crypto.createHash('sha256').update(buffer).digest('hex');

    const result = await service.uploadFile({
      category: StoredFileCategory.KNOWLEDGE_BASE,
      scope: ['org1', 'kb1'],
      buffer,
      extension: '.docx',
      contentType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    });

    expect(result.checksumSha256).toBe(expected);
  });

  it('strips traversal characters out of scope segments so a malicious scope value can never escape the key hierarchy', async () => {
    const service = loadService();
    const result = await service.uploadFile({
      category: StoredFileCategory.RESUME,
      scope: ['../../etc', 'passwd'],
      buffer: Buffer.from('x'),
      extension: '.pdf',
      contentType: 'application/pdf',
    });

    // `../../etc` sanitizes down to the harmless literal segment `etc` (dots
    // and slashes stripped) — it can no longer walk the key up any levels.
    expect(result.objectKey).not.toContain('..');
    expect(result.objectKey.split('/')).not.toContain('..');
  });
});
