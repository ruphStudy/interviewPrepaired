/**
 * QA Phase 2, group A: liveness/readiness probes, the Super Admin ops diagnostics, and the local-storage signed
 * read route (/api/v1/dev-storage/read) over real HTTP. No third-party provider is contacted by any of them.
 */
import { api } from '../helpers/app';
import { authHeader } from '../helpers/factories';
import { getObjectStorageProvider, getLocalObjectStorageProvider } from '../../../src/storage';
import { ADMIN_BASE, createSuperAdmin } from '../admin/fixtures';
import { recordPollSuccess, _resetForTests } from '../../../src/utils/jobPollerHealth';
import { Types } from 'mongoose';

describe('Liveness and readiness', () => {
  it.each(['/health', '/live'])('[TC-OPS-HLT-001] %s answers 200 without authentication', async (path) => {
    const res = await api().get(path);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ success: true, message: 'Server is running' });
    expect(Number.isNaN(Date.parse(res.body.timestamp))).toBe(false);
  });

  it('[TC-OPS-HLT-002] /ready reports ready with the real database state and provider configuration flags only (no secrets)', async () => {
    recordPollSuccess();
    const res = await api().get('/ready');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      status: 'ready',
      dependencies: {
        database: 'ok',
        queue: 'ok',
        storage: 'not-configured',
        email: 'not-configured',
        payments: 'not-configured',
        sentry: 'not-configured',
      },
    });
    expect(JSON.stringify(res.body)).not.toMatch(/sk-|rzp_|mongodb:\/\//);
  });

  it('[TC-OPS-HLT-004] a job poller that has never ticked marks the queue unavailable, without taking the HTTP process out of service', async () => {
    _resetForTests();
    const stale = await api().get('/ready');
    expect(stale.status).toBe(200);
    expect(stale.body).toMatchObject({ status: 'ready', dependencies: { database: 'ok', queue: 'unavailable' } });
    recordPollSuccess();
    expect((await api().get('/ready')).body.dependencies.queue).toBe('ok');
  });

  it('[TC-OPS-HLT-003] the Super Admin diagnostics add a live database ping to the readiness flags', async () => {
    const { token } = await createSuperAdmin();
    const res = await api().get(`${ADMIN_BASE}/ops/diagnostics`).set(authHeader(token));
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({ status: 'ready', databasePing: 'ok', dependencies: { database: 'ok', payments: 'not-configured' } });
    expect(JSON.stringify(res.body)).not.toMatch(/sk-|rzp_|mongodb:\/\//);
  });
});

describe('Local storage signed read URL', () => {
  const provider = () => getLocalObjectStorageProvider()!;
  const toPath = (url: string) => url.slice(url.indexOf('/api/v1/'));

  it('[TC-OPS-DEV-001] a freshly signed URL streams the stored bytes without any session', async () => {
    expect(getObjectStorageProvider()?.name).toBe('local');
    const key = `qa-phase2-ops/${new Types.ObjectId()}/signed.txt`;
    await provider().uploadObject({ objectKey: key, body: Buffer.from('QA signed content'), contentType: 'text/plain' });
    try {
      const url = await provider().getSignedReadUrl(key, 60);
      const res = await api().get(toPath(url));
      expect(res.status).toBe(200);
      expect(res.text).toBe('QA signed content');
    } finally {
      await provider().deleteObject(key);
    }
  });

  it('[TC-OPS-DEV-002] a tampered signature, a different key, an expired link or missing parameters are all 403 FILE_ACCESS_DENIED', async () => {
    const key = `qa-phase2-ops/${new Types.ObjectId()}/guarded.txt`;
    await provider().uploadObject({ objectKey: key, body: Buffer.from('QA guarded'), contentType: 'text/plain' });
    try {
      const url = new URL(await provider().getSignedReadUrl(key, 60));
      const sig = url.searchParams.get('sig')!;
      const exp = url.searchParams.get('exp')!;
      const flipped = `${sig.slice(0, -1)}${sig.endsWith('0') ? '1' : '0'}`;
      const cases = [
        `/api/v1/dev-storage/read?key=${encodeURIComponent(key)}&exp=${exp}&sig=${flipped}`,
        `/api/v1/dev-storage/read?key=${encodeURIComponent(`${key}.other`)}&exp=${exp}&sig=${sig}`,
        `/api/v1/dev-storage/read?key=${encodeURIComponent(key)}&exp=${Number(exp) + 1000}&sig=${sig}`,
        `/api/v1/dev-storage/read?key=${encodeURIComponent(key)}&exp=${exp}`,
        '/api/v1/dev-storage/read',
      ];
      for (const path of cases) {
        const res = await api().get(path);
        expect(res.status).toBe(403);
        expect(res.body.code).toBe('FILE_ACCESS_DENIED');
      }
      const expired = new URL(await provider().getSignedReadUrl(key, -5));
      const res = await api().get(`${expired.pathname}${expired.search}`);
      expect(res.status).toBe(403);
    } finally {
      await provider().deleteObject(key);
    }
  });

  it('[TC-OPS-DEV-003] a valid signature for an object that no longer exists is a 404 FILE_NOT_FOUND', async () => {
    const key = `qa-phase2-ops/${new Types.ObjectId()}/gone.txt`;
    const url = await provider().getSignedReadUrl(key, 60);
    const res = await api().get(toPath(url));
    expect(res.status).toBe(404);
    expect(res.body.code).toBe('FILE_NOT_FOUND');
  });
});
