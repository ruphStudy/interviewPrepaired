/**
 * Interview Experience 2.0 (IX2, workstream X1) — interviewer audio endpoint, hybrid TTS cache,
 * Google adapter request shape, budget, usage/cost and pre-generation.
 *
 * No real network: TTS_PROVIDER=mock (deterministic silent WAVs) or a Google adapter with an
 * injected fake fetch. Audio bytes go to the QA local object storage (temporary folder).
 */
import fs from 'fs';
import { Types } from 'mongoose';
import { api } from '../helpers/app';
import { authHeader, createUserWithToken } from '../helpers/factories';
import { createSuperAdmin } from '../admin/fixtures';
import Interview from '../../../src/models/interview.model';
import InterviewAudioAsset from '../../../src/models/InterviewAudioAsset.model';
import TtsUsageEvent from '../../../src/models/TtsUsageEvent.model';
import { InterviewPurpose, InterviewStatus } from '../../../src/constants/interview';
import { SupportedLanguageCode } from '../../../src/config/languages';
import { PHRASE_LIBRARY, resolvePhraseText } from '../../../src/constants/phraseLibrary';
import { getLocalObjectStorageProvider } from '../../../src/storage';
import {
  computeInterviewAudioCacheKey,
  getVoicedPhrases,
  InterviewAudioService,
  interviewAudioService,
} from '../../../src/services/InterviewAudioService';
import {
  __setGoogleFetchForTests,
  __setTtsProviderForTests,
  buildSilentWav,
  FetchLike,
  GOOGLE_TTS_ENDPOINT,
  GoogleCloudTtsProvider,
  MockTtsProvider,
  mockDurationMs,
  TtsProvider,
  TtsProviderError,
} from '../../../src/services/tts';
import { pregenerateInterviewAudio } from '../../../src/migrations/pregenerateInterviewAudio';
import * as logger from '../../../src/middleware/logger';

const TTS_ENV_KEYS = [
  'TTS_PROVIDER',
  'GOOGLE_TTS_API_KEY',
  'TTS_VOICE_EN_IN',
  'TTS_DAILY_CHARACTER_BUDGET',
  'TTS_DYNAMIC_VOICE_TIER',
  'TTS_FIXED_VOICE_TIER',
  'TTS_SPEAKING_RATE',
  'TTS_PITCH',
  'TTS_CLAIM_WAIT_MS',
];
const savedEnv: Record<string, string | undefined> = {};
const FAKE_GOOGLE_KEY = 'qa-fake-google-tts-key-never-real';

beforeEach(async () => {
  for (const key of TTS_ENV_KEYS) savedEnv[key] = process.env[key];
  for (const key of TTS_ENV_KEYS) delete process.env[key];
  // The database lives for the whole file: start every test with an empty audio cache and usage log.
  await InterviewAudioAsset.deleteMany({});
  await TtsUsageEvent.deleteMany({});
});
afterEach(() => {
  for (const key of TTS_ENV_KEYS) {
    if (savedEnv[key] === undefined) delete process.env[key];
    else process.env[key] = savedEnv[key];
  }
  __setTtsProviderForTests(undefined);
  __setGoogleFetchForTests(undefined);
  jest.restoreAllMocks();
});

const QUESTIONS = [
  'How does the Node.js event loop schedule timers versus I/O callbacks?',
  'Describe how you would design idempotent REST endpoints for payments.',
  'Walk me through debugging a memory leak in a long-running service.',
];

async function seedActiveInterview(options: { status?: InterviewStatus; language?: SupportedLanguageCode; label?: string } = {}) {
  const { user, token } = await createUserWithToken({ label: options.label ?? 'ix2-audio' });
  const interview = await Interview.create({
    userId: user._id,
    topic: 'QA Node.js fundamentals',
    difficulty: 'intermediate',
    experienceYears: 2,
    totalQuestions: QUESTIONS.length,
    currentQuestion: 1,
    status: options.status ?? InterviewStatus.IN_PROGRESS,
    interviewLanguage: options.language ?? 'en-IN',
    questions: QUESTIONS.map((questionText) => ({ questionText })),
  });
  return { user, token, id: interview._id.toString() };
}

const audio = (token: string, id: string, body: unknown) =>
  api().post(`/api/v1/interview/${id}/audio`).set(authHeader(token)).send(body as object);

const questionSegment = (questionIndex = 0) => ({ segment: { kind: 'question', questionIndex } });
const phraseSegment = (phraseId: string, language?: string) => ({ segment: { kind: 'phrase', phraseId }, ...(language ? { language } : {}) });

function relativeUrl(url: string): string {
  const parsed = new URL(url);
  return `${parsed.pathname}${parsed.search}`;
}

function googleFetch(calls: Array<{ url: string; init: Parameters<FetchLike>[1] }>, respond?: () => Awaited<ReturnType<FetchLike>>): FetchLike {
  return async (url, init) => {
    calls.push({ url, init });
    if (respond) return respond();
    return { ok: true, status: 200, json: async () => ({ audioContent: Buffer.from('ID3-fake-mp3-bytes').toString('base64') }) };
  };
}

describe('IX2 interviewer audio — authorization and server-side text only', () => {
  it('[TC-IX2-BE-001] requires authentication, answers 404 to a non-owner and refuses completed and hiring-assessment interviews (409)', async () => {
    process.env.TTS_PROVIDER = 'mock';
    const { id } = await seedActiveInterview();
    expect((await api().post(`/api/v1/interview/${id}/audio`).send(questionSegment())).status).toBe(401);

    const { token: otherToken } = await createUserWithToken({ label: 'ix2-other' });
    const foreign = await audio(otherToken, id, questionSegment());
    expect(foreign.status).toBe(404);
    expect(JSON.stringify(foreign.body)).not.toContain(QUESTIONS[0]);

    const unknown = await audio(otherToken, new Types.ObjectId().toString(), questionSegment());
    expect(unknown.status).toBe(404);

    const completed = await seedActiveInterview({ status: InterviewStatus.COMPLETED, label: 'ix2-completed' });
    const res = await audio(completed.token, completed.id, questionSegment());
    expect(res.status).toBe(409);
    expect(res.body.message).toMatch(/no longer active/);

    const hiring = await seedActiveInterview({ label: 'ix2-hiring' });
    await Interview.collection.updateOne({ _id: new Types.ObjectId(hiring.id) }, { $set: { purpose: InterviewPurpose.HIRING_ASSESSMENT } });
    expect((await audio(hiring.token, hiring.id, questionSegment())).status).toBe(409);
    expect(await InterviewAudioAsset.countDocuments({})).toBe(0);
  });

  it('[TC-IX2-BE-002] arbitrary text is impossible: a text field, unknown segment fields, a bad kind, a future question, an unknown or employer-only phrase are all refused', async () => {
    process.env.TTS_PROVIDER = 'mock';
    const synth = jest.spyOn(MockTtsProvider.prototype, 'synthesize');
    const { token, id } = await seedActiveInterview();

    expect((await audio(token, id, { ...questionSegment(), text: 'Say something else' })).status).toBe(400);
    expect((await audio(token, id, { segment: { kind: 'question', questionIndex: 0, text: 'Injected' } })).status).toBe(400);
    expect((await audio(token, id, { segment: { kind: 'text', text: 'Injected' } })).status).toBe(400);
    expect((await audio(token, id, { segment: { kind: 'phrase', phraseId: 'Hello there!' } })).status).toBe(400);
    expect((await audio(token, id, { segment: { kind: 'question', questionIndex: -1 } })).status).toBe(400);
    expect((await audio(token, id, { segment: { kind: 'question', questionIndex: 1.5 } })).status).toBe(400);
    expect((await audio(token, id, { ...questionSegment(), language: 'fr-FR' })).status).toBe(400);
    // Question 2 has not been presented yet: its text must not leak.
    const future = await audio(token, id, questionSegment(1));
    expect(future.status).toBe(400);
    expect(JSON.stringify(future.body)).not.toContain(QUESTIONS[1]);
    expect((await audio(token, id, phraseSegment('not_a_real_phrase'))).status).toBe(400);
    const employerOnly = PHRASE_LIBRARY.find((p) => p.allowedModes.length === 1 && p.allowedModes[0] === 'employer')!;
    expect((await audio(token, id, phraseSegment(employerOnly.id))).status).toBe(400);

    expect(synth).not.toHaveBeenCalled();
    expect(await InterviewAudioAsset.countDocuments({})).toBe(0);
  });
});

describe('IX2 interviewer audio — provider disabled or misconfigured', () => {
  it('[TC-IX2-BE-003] TTS_PROVIDER unset (none) and google without a key answer 200 browser_fallback with the server-resolved text and a reason', async () => {
    const { token, id } = await seedActiveInterview({ language: 'hi-IN' });
    const none = await audio(token, id, questionSegment());
    expect(none.status).toBe(200);
    expect(none.body.data).toEqual({ source: 'browser_fallback', language: 'hi-IN', text: QUESTIONS[0], reason: 'provider_disabled' });

    const phrase = PHRASE_LIBRARY.find((p) => p.id === 'reminder_take_your_time')!;
    const reminder = await audio(token, id, phraseSegment(phrase.id));
    expect(reminder.body.data).toMatchObject({ source: 'browser_fallback', text: phrase.translations!['hi-IN'], language: 'hi-IN' });

    process.env.TTS_PROVIDER = 'google';
    const misconfigured = await audio(token, id, questionSegment());
    expect(misconfigured.status).toBe(200);
    expect(misconfigured.body.data).toMatchObject({ source: 'browser_fallback', reason: 'provider_misconfigured' });
    expect(misconfigured.body.data.url).toBeUndefined();
  });
});

describe('IX2 interviewer audio — mock provider, storage and exact-text cache', () => {
  it('[TC-IX2-BE-004] mock provider: first request generates a valid WAV stored through object storage (no binary in MongoDB), the signed URL serves it, the second request is a cache hit without a second synthesis', async () => {
    process.env.TTS_PROVIDER = 'mock';
    const synth = jest.spyOn(MockTtsProvider.prototype, 'synthesize');
    const { token, id } = await seedActiveInterview();

    const first = await audio(token, id, questionSegment());
    expect(first.status).toBe(200);
    expect(first.body.data).toMatchObject({
      source: 'generated',
      mimeType: 'audio/wav',
      voice: 'en-IN-Neural2-B',
      language: 'en-IN',
      text: QUESTIONS[0],
      durationMs: mockDurationMs(QUESTIONS[0]),
    });
    expect(first.body.data.url).toMatch(/\/api\/v1\/dev-storage\/read\?/);
    expect(synth).toHaveBeenCalledTimes(1);

    const rows = await InterviewAudioAsset.collection.find({}).toArray();
    expect(rows).toHaveLength(1);
    const row = rows[0];
    expect(row).toMatchObject({ status: 'ready', kind: 'dynamic', provider: 'mock', voice: 'en-IN-Neural2-B', language: 'en-IN', mimeType: 'audio/wav' });
    expect(row.objectKey).toMatch(/audio_asset\/interview-audio\/dynamic\/en-IN\//);
    for (const value of Object.values(row)) expect(Buffer.isBuffer(value) || value?._bsontype === 'Binary').toBe(false);
    expect(JSON.stringify(row)).not.toContain(QUESTIONS[0]);
    const onDisk = fs.readFileSync(getLocalObjectStorageProvider()!.resolveAbsolutePath(row.objectKey));
    expect(onDisk.subarray(0, 4).toString('ascii')).toBe('RIFF');
    expect(onDisk.length).toBe(row.bytes);

    const fetched = await api().get(relativeUrl(first.body.data.url)).buffer(true).parse((res, cb) => {
      const chunks: Buffer[] = [];
      res.on('data', (c: Buffer) => chunks.push(c));
      res.on('end', () => cb(null, Buffer.concat(chunks)));
    });
    expect(fetched.status).toBe(200);
    expect(fetched.headers['content-type']).toMatch(/audio\/(wav|wave|x-wav)/);
    expect((fetched.body as Buffer).equals(onDisk)).toBe(true);

    const second = await audio(token, id, questionSegment());
    expect(second.body.data).toMatchObject({ source: 'cache', voice: 'en-IN-Neural2-B', text: QUESTIONS[0] });
    expect(synth).toHaveBeenCalledTimes(1);
    expect((await InterviewAudioAsset.findOne({}))!.hitCount).toBe(1);

    // Another candidate with the identical question text reuses the same audio (exact-text cache).
    const other = await seedActiveInterview({ label: 'ix2-other-candidate' });
    expect((await audio(other.token, other.id, questionSegment())).body.data.source).toBe('cache');
    expect(synth).toHaveBeenCalledTimes(1);
  });

  it('[TC-IX2-BE-005] fixed phrases: first use generates once, later uses are served as the reusable asset in the requested language', async () => {
    process.env.TTS_PROVIDER = 'mock';
    const synth = jest.spyOn(MockTtsProvider.prototype, 'synthesize');
    const { token, id } = await seedActiveInterview();
    const phrase = PHRASE_LIBRARY.find((p) => p.id === 'reminder_im_listening')!;

    const first = await audio(token, id, phraseSegment(phrase.id));
    expect(first.body.data).toMatchObject({ source: 'generated', text: phrase.text, language: 'en-IN' });
    const again = await audio(token, id, phraseSegment(phrase.id));
    expect(again.body.data).toMatchObject({ source: 'asset', text: phrase.text });
    const marathi = await audio(token, id, phraseSegment(phrase.id, 'mr-IN'));
    expect(marathi.body.data).toMatchObject({ source: 'generated', language: 'mr-IN', voice: 'mr-IN-Wavenet-B', text: phrase.translations!['mr-IN'] });
    expect(synth).toHaveBeenCalledTimes(2);
    expect(await InterviewAudioAsset.countDocuments({ kind: 'fixed', phraseId: phrase.id })).toBe(2);
  });

  it('[TC-IX2-BE-006] concurrent identical requests synthesize once — in one process (HTTP) and across instances (database claim)', async () => {
    process.env.TTS_PROVIDER = 'mock';
    const synth = jest.spyOn(MockTtsProvider.prototype, 'synthesize');
    const { token, id } = await seedActiveInterview();
    const results = await Promise.all(Array.from({ length: 6 }, () => audio(token, id, questionSegment())));
    expect(results.map((r) => r.status)).toEqual([200, 200, 200, 200, 200, 200]);
    expect(results.filter((r) => r.body.data.source === 'generated')).toHaveLength(1);
    expect(results.every((r) => typeof r.body.data.url === 'string')).toBe(true);
    expect(synth).toHaveBeenCalledTimes(1);
    expect(await InterviewAudioAsset.countDocuments({})).toBe(1);

    // Two service instances (as two server processes) racing on a slow provider.
    let calls = 0;
    const slow: TtsProvider = {
      name: 'mock',
      audioEncoding: 'WAV_PCM8',
      fileExtension: '.wav',
      synthesize: async () => {
        calls += 1;
        await new Promise((r) => setTimeout(r, 300));
        return { audio: buildSilentWav(600), mimeType: 'audio/wav', durationMs: 600 };
      },
    };
    __setTtsProviderForTests(slow);
    const params = { kind: 'dynamic' as const, text: 'A brand new cross-instance question text?', language: 'en-IN' as const, humanizerMode: 'practice' as const };
    const [a, b] = await Promise.all([new InterviewAudioService().resolveText(params), new InterviewAudioService().resolveText(params)]);
    expect(calls).toBe(1);
    expect([a.source, b.source].sort()).toEqual(['cache', 'generated']);
    expect(a.url && b.url).toBeTruthy();
  });

  it('[TC-IX2-BE-007] the cache key includes provider, voice, language, encoding, rate and pitch; whitespace-only differences share a key; a voice change regenerates', async () => {
    const base = { provider: 'google', voice: 'en-IN-Neural2-B', language: 'en-IN', audioEncoding: 'MP3', speakingRate: 1, pitch: 0, text: 'Tell me about a project.' };
    const key = computeInterviewAudioCacheKey(base);
    expect(key).toMatch(/^[a-f0-9]{64}$/);
    expect(computeInterviewAudioCacheKey({ ...base, text: '  Tell me   about a project. ' })).toBe(key);
    for (const variant of [
      { voice: 'en-IN-Neural2-C' },
      { language: 'hi-IN' },
      { provider: 'mock' },
      { audioEncoding: 'WAV_PCM8' },
      { speakingRate: 1.1 },
      { pitch: 2 },
      { text: 'Tell me about a project!' },
    ]) {
      expect(computeInterviewAudioCacheKey({ ...base, ...variant })).not.toBe(key);
    }

    process.env.TTS_PROVIDER = 'mock';
    const synth = jest.spyOn(MockTtsProvider.prototype, 'synthesize');
    const { token, id } = await seedActiveInterview();
    expect((await audio(token, id, questionSegment())).body.data.source).toBe('generated');
    process.env.TTS_VOICE_EN_IN = 'en-IN-Neural2-C';
    const changed = await audio(token, id, questionSegment());
    expect(changed.body.data).toMatchObject({ source: 'generated', voice: 'en-IN-Neural2-C' });
    // An invalid voice name falls back to the default voice (cached).
    process.env.TTS_VOICE_EN_IN = 'https://evil.example/voice';
    expect((await audio(token, id, questionSegment())).body.data).toMatchObject({ source: 'cache', voice: 'en-IN-Neural2-B' });
    expect(synth).toHaveBeenCalledTimes(2);
  });
});

describe('IX2 interviewer audio — failures, budget and usage', () => {
  it('[TC-IX2-BE-008] a provider failure answers 200 browser_fallback (never 500), marks the asset failed, and never logs the API key', async () => {
    process.env.TTS_PROVIDER = 'google';
    process.env.GOOGLE_TTS_API_KEY = FAKE_GOOGLE_KEY;
    const calls: Array<{ url: string; init: Parameters<FetchLike>[1] }> = [];
    __setGoogleFetchForTests(googleFetch(calls, () => ({ ok: false, status: 500, json: async () => ({ error: { message: `bad key ${FAKE_GOOGLE_KEY}` } }) })));
    const warn = jest.spyOn(logger, 'logWarn');
    const { token, id } = await seedActiveInterview();

    const res = await audio(token, id, questionSegment());
    expect(res.status).toBe(200);
    expect(res.body.data).toEqual({ source: 'browser_fallback', language: 'en-IN', text: QUESTIONS[0], reason: 'provider_error' });
    expect(calls).toHaveLength(1);
    expect(await InterviewAudioAsset.findOne({})).toMatchObject({ status: 'failed', failureCode: 'TTS_PROVIDER_HTTP_ERROR' });
    expect(warn).toHaveBeenCalled();
    expect(JSON.stringify(warn.mock.calls)).not.toContain(FAKE_GOOGLE_KEY);
    expect(JSON.stringify(res.body)).not.toContain(FAKE_GOOGLE_KEY);

    // Within the retry back-off a repeat does not hammer the failing provider.
    const repeat = await audio(token, id, questionSegment());
    expect(repeat.body.data).toMatchObject({ source: 'browser_fallback', reason: 'provider_error' });
    expect(calls).toHaveLength(1);

    // A thrown network error is also a fallback.
    __setGoogleFetchForTests(async () => {
      throw new Error(`socket hang up key=${FAKE_GOOGLE_KEY}`);
    });
    const phrase = await audio(token, id, phraseSegment('neutral_ack_okay'));
    expect(phrase.status).toBe(200);
    expect(phrase.body.data).toMatchObject({ source: 'browser_fallback', reason: 'provider_error' });
    expect(JSON.stringify(warn.mock.calls)).not.toContain(FAKE_GOOGLE_KEY);
  });

  it('[TC-IX2-BE-009] over the daily character budget a new dynamic question falls back to the browser, while an existing fixed asset is still served', async () => {
    process.env.TTS_PROVIDER = 'mock';
    const { token, id } = await seedActiveInterview();
    expect((await audio(token, id, phraseSegment('neutral_ack_got_it'))).body.data.source).toBe('generated');

    process.env.TTS_DAILY_CHARACTER_BUDGET = '20';
    const question = await audio(token, id, questionSegment());
    expect(question.status).toBe(200);
    expect(question.body.data).toMatchObject({ source: 'browser_fallback', reason: 'budget_exceeded', text: QUESTIONS[0] });
    expect((await audio(token, id, phraseSegment('neutral_ack_got_it'))).body.data.source).toBe('asset');

    process.env.TTS_DAILY_CHARACTER_BUDGET = '100000';
    expect((await audio(token, id, questionSegment())).body.data.source).toBe('generated');
  });

  it('[TC-IX2-BE-010] every synthesis, cache hit and fallback is recorded with characters and an estimated cost; Super Admin usage shows the TTS summary', async () => {
    process.env.TTS_PROVIDER = 'google';
    process.env.GOOGLE_TTS_API_KEY = FAKE_GOOGLE_KEY;
    __setGoogleFetchForTests(googleFetch([]));
    const { token, id } = await seedActiveInterview();
    await audio(token, id, questionSegment());
    await audio(token, id, questionSegment());
    process.env.TTS_DAILY_CHARACTER_BUDGET = '1';
    await audio(token, id, phraseSegment('neutral_ack_right'));

    const rows = await TtsUsageEvent.find({ interviewId: id }).sort({ _id: 1 }).lean();
    expect(rows.map((r) => [r.source, r.cacheHit, r.kind])).toEqual([
      ['generated', false, 'dynamic'],
      ['cache', true, 'dynamic'],
      ['browser_fallback', false, 'fixed'],
    ]);
    const chars = QUESTIONS[0].length;
    expect(rows[0]).toMatchObject({ provider: 'google', voice: 'en-IN-Neural2-B', language: 'en-IN', characters: chars, billableCharacters: chars, pricingTier: 'neural2' });
    expect(rows[0].estimatedCostUsd).toBeCloseTo((chars / 1_000_000) * 16, 10);
    expect(rows[1]).toMatchObject({ billableCharacters: 0, estimatedCostUsd: 0 });
    expect(rows[2]).toMatchObject({ reason: 'budget_exceeded', billableCharacters: 0 });
    for (const row of rows) expect(JSON.stringify(row)).not.toContain(QUESTIONS[0]);

    const { token: adminToken } = await createSuperAdmin();
    const usage = await api().get('/api/v1/admin/usage').set(authHeader(adminToken));
    expect(usage.status).toBe(200);
    expect(usage.body.data.tts).toMatchObject({ estimate: true });
    expect(usage.body.data.tts.syntheses).toBeGreaterThanOrEqual(1);
    expect(usage.body.data.tts.cacheHits).toBeGreaterThanOrEqual(1);
    expect(usage.body.data.tts.billableCharacters).toBeGreaterThanOrEqual(chars);
    const learner = await createUserWithToken({ label: 'ix2-not-admin' });
    expect((await api().get('/api/v1/admin/usage').set(authHeader(learner.token))).status).toBe(403);
  });
});

describe('IX2 Google Cloud TTS adapter (injected fetch only)', () => {
  it('[TC-IX2-BE-011] request shape: v1 text:synthesize, key in a header (never URL/body), voice name + languageCode, MP3 audioConfig with rate and pitch; Chirp3-HD omits pitch; errors carry no key', async () => {
    const calls: Array<{ url: string; init: Parameters<FetchLike>[1] }> = [];
    const provider = new GoogleCloudTtsProvider({ apiKey: FAKE_GOOGLE_KEY, timeoutMs: 2000, fetchImpl: googleFetch(calls) });
    const result = await provider.synthesize('Namaste, chaliye shuru karte hain.', 'hi-IN-Neural2-B', 'hi-IN', { speakingRate: 0.95, pitch: -1.5 });
    expect(result.mimeType).toBe('audio/mpeg');
    expect(result.audio.toString()).toBe('ID3-fake-mp3-bytes');
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe(GOOGLE_TTS_ENDPOINT);
    expect(calls[0].url).toBe('https://texttospeech.googleapis.com/v1/text:synthesize');
    expect(calls[0].init.method).toBe('POST');
    expect(calls[0].init.headers['x-goog-api-key']).toBe(FAKE_GOOGLE_KEY);
    expect(JSON.parse(calls[0].init.body)).toEqual({
      input: { text: 'Namaste, chaliye shuru karte hain.' },
      voice: { languageCode: 'hi-IN', name: 'hi-IN-Neural2-B' },
      audioConfig: { audioEncoding: 'MP3', speakingRate: 0.95, pitch: -1.5 },
    });
    expect(calls[0].url + calls[0].init.body).not.toContain(FAKE_GOOGLE_KEY);

    await provider.synthesize('Hello.', 'en-IN-Chirp3-HD-Charon', 'en-IN', { speakingRate: 1, pitch: 3 });
    expect(JSON.parse(calls[1].init.body).audioConfig).toEqual({ audioEncoding: 'MP3', speakingRate: 1 });

    const failing = new GoogleCloudTtsProvider({
      apiKey: FAKE_GOOGLE_KEY,
      timeoutMs: 2000,
      fetchImpl: async () => ({ ok: false, status: 403, json: async () => ({ error: FAKE_GOOGLE_KEY }) }),
    });
    const error = await failing.synthesize('Hi', 'en-IN-Neural2-B', 'en-IN', { speakingRate: 1, pitch: 0 }).catch((e) => e);
    expect(error).toBeInstanceOf(TtsProviderError);
    expect(error).toMatchObject({ code: 'TTS_PROVIDER_HTTP_ERROR', status: 403 });
    expect(String(error.message) + String(error.stack)).not.toContain(FAKE_GOOGLE_KEY);

    const empty = new GoogleCloudTtsProvider({ apiKey: FAKE_GOOGLE_KEY, timeoutMs: 2000, fetchImpl: async () => ({ ok: true, status: 200, json: async () => ({}) }) });
    await expect(empty.synthesize('Hi', 'en-IN-Neural2-B', 'en-IN', { speakingRate: 1, pitch: 0 })).rejects.toMatchObject({ code: 'TTS_PROVIDER_BAD_RESPONSE' });

    const hanging = new GoogleCloudTtsProvider({
      apiKey: FAKE_GOOGLE_KEY,
      timeoutMs: 50,
      fetchImpl: (_url, init) =>
        new Promise((_resolve, reject) => {
          init.signal?.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })));
        }),
    });
    await expect(hanging.synthesize('Hi', 'en-IN-Neural2-B', 'en-IN', { speakingRate: 1, pitch: 0 })).rejects.toMatchObject({ code: 'TTS_TIMEOUT' });
  });

  it('[TC-IX2-BE-012] the mock provider returns a valid WAV whose duration scales with the text, within bounds', async () => {
    const provider = new MockTtsProvider();
    const short = await provider.synthesize('Okay.', 'en-IN-Neural2-B', 'en-IN', { speakingRate: 1, pitch: 0 });
    const long = await provider.synthesize('x'.repeat(120), 'en-IN-Neural2-B', 'en-IN', { speakingRate: 1, pitch: 0 });
    for (const r of [short, long]) {
      expect(r.audio.subarray(0, 4).toString('ascii')).toBe('RIFF');
      expect(r.audio.subarray(8, 12).toString('ascii')).toBe('WAVE');
      expect(r.audio.readUInt32LE(40)).toBe(r.audio.length - 44);
      expect(r.audio.length - 44).toBe(Math.round((8000 * r.durationMs!) / 1000));
    }
    expect(short.durationMs).toBe(600);
    expect(long.durationMs).toBe(8400);
    expect(mockDurationMs('x'.repeat(10_000))).toBe(15000);
  });
});

describe('IX2 pre-generation of fixed phrases', () => {
  it('[TC-IX2-BE-013] dry run writes nothing; apply generates every voiced phrase in every locale once; a re-run is idempotent; no provider is an error', async () => {
    const noProvider = await pregenerateInterviewAudio({ apply: true });
    expect(noProvider.error).toMatch(/No TTS provider/);
    expect(noProvider.generated).toBe(0);

    process.env.TTS_PROVIDER = 'mock';
    const synth = jest.spyOn(MockTtsProvider.prototype, 'synthesize');
    const voiced = getVoicedPhrases().length;
    // Exact-text cache: phrase/locale pairs with identical text share one asset.
    const unique = new Set(
      (['en-IN', 'hi-IN', 'mr-IN'] as const).flatMap((lang) => getVoicedPhrases().map((p) => `${lang}|${resolvePhraseText(p, lang).trim().replace(/\s+/g, ' ')}`))
    ).size;

    const dry = await pregenerateInterviewAudio({ apply: false });
    expect(dry).toMatchObject({ apply: false, provider: 'mock', totalPhrases: voiced * 3, sharedText: voiced * 3 - unique, existing: 0, missing: unique, generated: 0, estimatedCostUsd: 0 });
    expect(dry.locales['mr-IN']).toMatchObject({ voice: 'mr-IN-Wavenet-B', phrases: voiced });
    expect(dry.missingCharacters).toBeGreaterThan(0);
    expect(synth).not.toHaveBeenCalled();
    expect(await InterviewAudioAsset.countDocuments({})).toBe(0);

    const applied = await pregenerateInterviewAudio({ apply: true });
    expect(applied).toMatchObject({ generated: unique, failed: [] });
    expect(synth).toHaveBeenCalledTimes(unique);
    expect(await InterviewAudioAsset.countDocuments({ kind: 'fixed', status: 'ready' })).toBe(unique);
    expect(await TtsUsageEvent.countDocuments({ source: 'pregenerated' })).toBe(unique);

    const rerun = await pregenerateInterviewAudio({ apply: true });
    expect(rerun).toMatchObject({ existing: unique, missing: 0, generated: 0 });
    expect(synth).toHaveBeenCalledTimes(unique);

    // Pre-generated assets are served to interviews without synthesis.
    const { token, id } = await seedActiveInterview({ language: 'hi-IN' });
    const served = await audio(token, id, phraseSegment('closing_report_ready_shortly'));
    expect(served.body.data).toMatchObject({ source: 'asset', language: 'hi-IN' });
    expect(synth).toHaveBeenCalledTimes(unique);

    // Pre-generation ignores the daily budget (an explicit operator action) but a google dry run estimates cost.
    process.env.TTS_PROVIDER = 'google';
    process.env.GOOGLE_TTS_API_KEY = FAKE_GOOGLE_KEY;
    const estimate = await pregenerateInterviewAudio({ apply: false });
    expect(estimate.missing).toBe(unique);
    expect(estimate.estimatedCostUsd).toBeCloseTo((estimate.missingCharacters / 1_000_000) * 16, 6);
  });
});

describe('IX2 resolveText safety', () => {
  it('[TC-IX2-BE-014] storage unavailable, empty text and over-long text all fall back without throwing', async () => {
    process.env.TTS_PROVIDER = 'mock';
    const fss = await import('../../../src/services/FileStorageService');
    jest.spyOn(fss.fileStorageService, 'isProviderAvailable').mockReturnValue(false);
    const base = { kind: 'dynamic' as const, language: 'en-IN' as const, humanizerMode: 'practice' as const };
    expect(await interviewAudioService.resolveText({ ...base, text: 'Hello there.' })).toMatchObject({ source: 'browser_fallback', reason: 'storage_unavailable' });
    jest.restoreAllMocks();
    expect(await interviewAudioService.resolveText({ ...base, text: '   ' })).toMatchObject({ source: 'browser_fallback', reason: 'nothing_to_speak' });
    expect(await interviewAudioService.resolveText({ ...base, text: 'ऋ'.repeat(2000) })).toMatchObject({ source: 'browser_fallback', reason: 'text_too_long' });
  });
});
