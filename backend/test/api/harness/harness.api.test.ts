/**
 * [TC-QA-HARNESS-001..005] The API harness itself: isolated database, real app,
 * real indexes, real sessions, no reachable external services.
 */
import mongoose from 'mongoose';
import { api } from '../helpers/app';
import { createUser, createUserWithToken, authHeader, TEST_PASSWORD } from '../helpers/factories';
import { User } from '../../../src/models/user.model';

describe('API test harness', () => {
  it('[TC-QA-HARNESS-001] runs on a per-file database of the in-memory server, never the development database', () => {
    const { name, host, port } = mongoose.connection;
    expect(name).toMatch(/^api_qa_w\d+-[0-9a-f]{8}$/);
    expect(['127.0.0.1', 'localhost']).toContain(host);
    expect(port).not.toBe(27017);
    expect(process.env.MONGODB_URI).toContain(name);
  });

  it('[TC-QA-HARNESS-002] serves the real Express app over HTTP', async () => {
    const res = await api().get('/health');
    expect(res.status).toBe(200);
  });

  it('[TC-QA-HARNESS-003] enforces real unique indexes', async () => {
    const user = await createUser({ label: 'dupe' });
    await expect(User.create({ name: 'Dup', email: user.email, password: TEST_PASSWORD })).rejects.toMatchObject({ code: 11000 });
  });

  it('[TC-QA-HARNESS-004] factory tokens are real sessions accepted by protect', async () => {
    const { user, token } = await createUserWithToken({ label: 'me' });
    const res = await api().get('/api/v1/auth/me').set(authHeader(token));
    expect(res.status).toBe(200);
    expect(JSON.stringify(res.body)).toContain(user.email);
  });

  it('[TC-QA-HARNESS-005] OpenAI traffic is pinned to the local mock', () => {
    expect(process.env.OPENAI_BASE_URL).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/v1$/);
    expect(process.env.OPENAI_API_KEY).toBe('sk-qa-offline-not-a-real-key');
  });
});
