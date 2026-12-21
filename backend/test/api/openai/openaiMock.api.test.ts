/**
 * Deterministic local OpenAI mock (QA Phase 1).
 *
 * Proves the backend's real OpenAI client (official SDK, real OpenAIService)
 * talks only to the loopback mock under the QA guard, that the mock is
 * deterministic, and that provider errors are surfaced without any paid call.
 */
import OpenAI from 'openai';
import OpenAIService, { DifficultyLevel, ExperienceLevel, InterviewStyle } from '../../../src/services/OpenAIService';

// eslint-disable-next-line @typescript-eslint/no-var-requires
const { startOpenAIMock, embeddingFor } = require('../../../../qa/mocks/openai-server');

let mock: any;
let previousBase: string | undefined;

beforeAll(async () => {
  mock = await startOpenAIMock({ port: 0 });
  previousBase = process.env.OPENAI_BASE_URL;
  process.env.OPENAI_BASE_URL = mock.baseURL; // this file's own instance, so its calls can be inspected
});
afterAll(async () => {
  process.env.OPENAI_BASE_URL = previousBase;
  await mock.close();
});
beforeEach(() => mock.reset());

const sdk = () => new OpenAI({ maxRetries: 0 });

describe('OpenAI mock', () => {
  it('[TC-AI-MOCK-001] the run-wide mock is loopback-only and the key is the inert QA key', () => {
    expect(previousBase).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/v1$/);
    expect(mock.baseURL).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/v1$/);
    expect(process.env.OPENAI_API_KEY).toBe('sk-qa-offline-not-a-real-key');
  });

  it('[TC-AI-MOCK-002] identical requests get byte-identical responses', async () => {
    const req = { model: 'gpt-4o-mini', messages: [{ role: 'user' as const, content: 'Say hello' }] };
    const a = await sdk().chat.completions.create(req);
    const b = await sdk().chat.completions.create(req);
    expect(a).toEqual(b);
    expect(a.usage?.total_tokens).toBeGreaterThan(0);
  });

  it('[TC-AI-MOCK-003] fixtures select the reply by prompt text, and JSON mode always gets valid JSON', async () => {
    mock.addFixture({ match: /favourite colour/i, content: 'Blue.' });
    const hit = await sdk().chat.completions.create({ model: 'gpt-4o-mini', messages: [{ role: 'user', content: 'What is your favourite colour?' }] });
    expect(hit.choices[0].message.content).toBe('Blue.');

    const json = await sdk().chat.completions.create({
      model: 'gpt-4o-mini',
      response_format: { type: 'json_object' },
      messages: [{ role: 'user', content: 'Return JSON for anything' }],
    });
    expect(() => JSON.parse(json.choices[0].message.content!)).not.toThrow();
  });

  it('[TC-AI-MOCK-004] embeddings are deterministic unit vectors', async () => {
    const res = await sdk().embeddings.create({ model: 'text-embedding-3-small', input: ['alpha', 'beta'] });
    expect(res.data).toHaveLength(2);
    // The SDK requests base64 float32 by default; compare at float32 precision.
    expect(res.data[0].embedding).toEqual(Array.from(new Float32Array(embeddingFor('alpha', res.data[0].embedding.length))));
    const floats = await sdk().embeddings.create({ model: 'text-embedding-3-small', input: 'alpha', encoding_format: 'float' });
    expect(floats.data[0].embedding).toEqual(embeddingFor('alpha', floats.data[0].embedding.length));
    const norm = Math.sqrt(res.data[0].embedding.reduce((s: number, v: number) => s + v * v, 0));
    expect(norm).toBeCloseTo(1, 5);
    expect(res.data[0].embedding).not.toEqual(res.data[1].embedding);
  });

  it('[TC-AI-MOCK-005] provider errors are returned in OpenAI\'s error shape', async () => {
    mock.addFixture({ match: 'please fail', status: 400, error: 'QA forced failure' });
    await expect(sdk().chat.completions.create({ model: 'gpt-4o-mini', messages: [{ role: 'user', content: 'please fail' }] })).rejects.toMatchObject({
      status: 400,
      message: expect.stringContaining('QA forced failure'),
    });
  });

  it('[TC-AI-MOCK-006] the real OpenAIService reaches the mock (not api.openai.com) and uses the fixture reply', async () => {
    mock.addFixture({ match: /welcome message/i, content: '{"message":"Welcome to your QA interview."}' });
    const service = new OpenAIService();
    const result = await service.generateWelcomeMessage({
      topic: 'QA Testing',
      difficulty: Object.values(DifficultyLevel)[0] as DifficultyLevel,
      experienceLevel: Object.values(ExperienceLevel)[0] as ExperienceLevel,
      interviewStyle: Object.values(InterviewStyle)[0] as InterviewStyle,
    } as any);
    expect(result.message).toBe('Welcome to your QA interview.');
    expect(mock.calls).toHaveLength(1);
    expect(mock.calls[0]).toMatchObject({ method: 'POST', path: '/v1/chat/completions', authorization: 'present' });
  });
});
