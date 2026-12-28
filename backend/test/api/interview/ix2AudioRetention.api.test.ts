/**
 * Interview Experience 2.0 — approved TTS retention and privacy policy (QA-BL-500).
 *
 *   - usage rows expire after 400 days (TTL index);
 *   - cached dynamic (question) audio unused for TTS_DYNAMIC_AUDIO_RETENTION_DAYS (default 30) is purged, row and
 *     stored object; fixed phrases are never purged; failed/abandoned claims are cleared after a day;
 *   - account deletion unlinks the user's interviews from usage rows (cost totals kept, nothing points back).
 *
 * Mock TTS provider only (silent WAVs in the QA local object storage); no network.
 */
import fs from 'fs';
import { Types } from 'mongoose';
import Interview from '../../../src/models/interview.model';
import InterviewAudioAsset from '../../../src/models/InterviewAudioAsset.model';
import TtsUsageEvent, { TTS_USAGE_RETENTION_DAYS, TTS_USAGE_RETENTION_TTL_INDEX } from '../../../src/models/TtsUsageEvent.model';
import { User } from '../../../src/models/user.model';
import { InterviewStatus } from '../../../src/constants/interview';
import { PHRASE_LIBRARY, resolvePhraseText } from '../../../src/constants/phraseLibrary';
import { getLocalObjectStorageProvider } from '../../../src/storage';
import { AUDIO_RETENTION_SWEEP_INTERVAL_MS, InterviewAudioService } from '../../../src/services/InterviewAudioService';
import { accountDeletionService } from '../../../src/services/AccountDeletionService';
import { getTtsDynamicAudioRetentionDays } from '../../../src/config/ttsConfig';
import { createUserWithToken } from '../helpers/factories';

const DAY = 24 * 60 * 60 * 1000;
const saved = { provider: process.env.TTS_PROVIDER, retention: process.env.TTS_DYNAMIC_AUDIO_RETENTION_DAYS };

beforeEach(async () => {
  process.env.TTS_PROVIDER = 'mock';
  delete process.env.TTS_DYNAMIC_AUDIO_RETENTION_DAYS;
  await InterviewAudioAsset.deleteMany({});
  await TtsUsageEvent.deleteMany({});
});
afterAll(() => {
  if (saved.provider === undefined) delete process.env.TTS_PROVIDER;
  else process.env.TTS_PROVIDER = saved.provider;
  if (saved.retention === undefined) delete process.env.TTS_DYNAMIC_AUDIO_RETENTION_DAYS;
  else process.env.TTS_DYNAMIC_AUDIO_RETENTION_DAYS = saved.retention;
});

const onDisk = (objectKey: string) => fs.existsSync(getLocalObjectStorageProvider()!.resolveAbsolutePath(objectKey));

async function cache(service: InterviewAudioService, kind: 'dynamic' | 'fixed', text: string) {
  const phrase = kind === 'fixed' ? PHRASE_LIBRARY.find((p) => resolvePhraseText(p, 'en-IN') === text) : undefined;
  const res = await service.resolveText({ kind, text, language: 'en-IN', humanizerMode: 'practice', ...(phrase ? { phrase } : {}) });
  expect(res.source).toBe('generated');
  const rows = await InterviewAudioAsset.find({ kind, status: 'ready' }).sort({ createdAt: -1 }).lean();
  return rows[0];
}

const ageRow = (id: Types.ObjectId, days: number, now: Date) =>
  InterviewAudioAsset.collection.updateOne({ _id: id }, { $set: { lastUsedAt: new Date(now.getTime() - days * DAY) } });

describe('IX2 TTS retention (QA-BL-500)', () => {
  it('[TC-IX2-BE-024] usage rows carry a 400-day TTL index on createdAt', async () => {
    await TtsUsageEvent.syncIndexes();
    const ttl = (await TtsUsageEvent.collection.indexes()).find((i) => i.name === TTS_USAGE_RETENTION_TTL_INDEX);
    expect(ttl).toMatchObject({ key: { createdAt: 1 }, expireAfterSeconds: TTS_USAGE_RETENTION_DAYS * 24 * 60 * 60 });
    expect(TTS_USAGE_RETENTION_DAYS).toBe(400);
  });

  it('[TC-IX2-BE-025] dynamic audio unused past the window is purged with its stored object; recently used dynamic audio and old fixed phrases are kept', async () => {
    const service = new InterviewAudioService();
    const now = new Date();
    const stale = await cache(service, 'dynamic', 'How would you shard a write-heavy table across regions?');
    const recent = await cache(service, 'dynamic', 'Describe a time you simplified an overgrown API.');
    const fixedPhrase = PHRASE_LIBRARY.find((p) => p.category === 'CLOSING')!;
    const fixed = await cache(service, 'fixed', resolvePhraseText(fixedPhrase, 'en-IN'));
    expect(getTtsDynamicAudioRetentionDays()).toBe(30);
    await ageRow(stale._id, 31, now);
    await ageRow(recent._id, 29, now);
    await ageRow(fixed._id, 3650, now);
    expect(onDisk(stale.objectKey!)).toBe(true);

    const result = await service.purgeExpiredAudio({ now, force: true });
    expect(result).toMatchObject({ skipped: false, purgedDynamic: 1, storageDeleteRetries: 0 });
    expect(await InterviewAudioAsset.findById(stale._id)).toBeNull();
    expect(onDisk(stale.objectKey!)).toBe(false);
    expect(await InterviewAudioAsset.findById(recent._id)).not.toBeNull();
    expect(onDisk(recent.objectKey!)).toBe(true);
    expect(await InterviewAudioAsset.findById(fixed._id)).not.toBeNull(); // fixed phrases are never purged
    expect(onDisk(fixed.objectKey!)).toBe(true);

    // A purged question is simply generated again on the next request.
    const again = await service.resolveText({ kind: 'dynamic', text: 'How would you shard a write-heavy table across regions?', language: 'en-IN', humanizerMode: 'practice' });
    expect(again.source).toBe('generated');
  });

  it('[TC-IX2-BE-026] the window is configurable; a row used again after it was selected is kept; failed and abandoned claims older than a day are cleared; the sweep self-throttles', async () => {
    process.env.TTS_DYNAMIC_AUDIO_RETENTION_DAYS = '7';
    const service = new InterviewAudioService();
    const now = new Date();
    const old = await cache(service, 'dynamic', 'What trade-offs do you weigh before adding a cache?');
    await ageRow(old._id, 8, now);
    // Simulates a cache hit landing between the sweep's read and its conditional delete.
    const realFind = InterviewAudioAsset.find.bind(InterviewAudioAsset);
    const spy = jest.spyOn(InterviewAudioAsset, 'find').mockImplementationOnce(((...args: Parameters<typeof realFind>) => {
      const query = realFind(...args);
      const exec = query.exec.bind(query);
      query.exec = (async () => {
        const rows = await exec();
        await InterviewAudioAsset.collection.updateOne({ _id: old._id }, { $set: { lastUsedAt: new Date() } });
        return rows;
      }) as typeof query.exec;
      return query;
    }) as unknown as typeof InterviewAudioAsset.find);
    const raced = await service.purgeExpiredAudio({ now, force: true });
    spy.mockRestore();
    expect(raced.purgedDynamic).toBe(0);
    expect(await InterviewAudioAsset.findById(old._id)).not.toBeNull();

    const base = { provider: 'mock', voice: 'en-IN-Neural2-B', language: 'en-IN', audioEncoding: 'LINEAR16', speakingRate: 1, pitch: 0, textHash: 'b'.repeat(64), characters: 10 };
    const stamp = new Date(now.getTime() - 2 * DAY);
    await InterviewAudioAsset.collection.insertMany([
      { ...base, cacheKey: '1'.repeat(64), status: 'failed', kind: 'dynamic', hitCount: 0, createdAt: stamp, updatedAt: stamp },
      { ...base, cacheKey: '2'.repeat(64), status: 'pending', kind: 'fixed', hitCount: 0, createdAt: stamp, updatedAt: stamp },
      { ...base, cacheKey: '3'.repeat(64), status: 'pending', kind: 'dynamic', hitCount: 0, createdAt: now, updatedAt: now },
    ]);
    const swept = await service.purgeExpiredAudio({ now, force: true });
    expect(swept.clearedClaims).toBe(2);
    expect(await InterviewAudioAsset.countDocuments({ cacheKey: '3'.repeat(64) })).toBe(1); // a live claim is untouched

    // Throttle: a fresh process sweeps once, then not again within the hour (a forced run also counts as a sweep).
    await ageRow(old._id, 8, now);
    const poller = new InterviewAudioService();
    const first = await poller.purgeExpiredAudio({ now });
    expect(first.purgedDynamic).toBe(1);
    const second = await poller.purgeExpiredAudio({ now: new Date(now.getTime() + AUDIO_RETENTION_SWEEP_INTERVAL_MS - 1000) });
    expect(second.skipped).toBe(true);
  });

  it('[TC-IX2-BE-027] the sweep never throws: a database error is logged and the job poll continues', async () => {
    const service = new InterviewAudioService();
    jest.spyOn(InterviewAudioAsset, 'find').mockImplementationOnce(() => {
      throw new Error('database unavailable');
    });
    await expect(service.purgeExpiredAudio({ force: true })).resolves.toMatchObject({ purgedDynamic: 0 });
    jest.restoreAllMocks();
  });
});

describe('IX2 TTS privacy on account deletion (QA-BL-500)', () => {
  it('[TC-IX2-BE-028] deleting an account unlinks its interviews from usage rows; cost totals and other users’ rows stay', async () => {
    const { user } = await createUserWithToken({ label: 'ix2-ret-del' });
    const { user: other } = await createUserWithToken({ label: 'ix2-ret-keep' });
    const make = (userId: Types.ObjectId) =>
      Interview.create({ userId, topic: 'QA retention', difficulty: 'intermediate', experienceYears: 1, totalQuestions: 1, currentQuestion: 1, status: InterviewStatus.IN_PROGRESS, interviewLanguage: 'en-IN', questions: [{ questionText: 'Why did you choose this architecture?' }] });
    const mine = await make(user._id);
    const theirs = await make(other._id);
    const row = (interviewId: Types.ObjectId) => ({ interviewId, provider: 'google', voice: 'en-IN-Neural2-B', language: 'en-IN', kind: 'dynamic' as const, source: 'generated' as const, cacheHit: false, characters: 40, billableCharacters: 40, estimatedCostUsd: 0.00064, day: '2026-12-28' });
    await TtsUsageEvent.create([row(mine._id), row(mine._id), row(theirs._id)]);

    await User.updateOne({ _id: user._id }, { $set: { isDeleted: true } });
    await accountDeletionService.processAccountDeletion(user._id.toString());

    expect(await Interview.countDocuments({ userId: user._id })).toBe(0);
    expect(await TtsUsageEvent.countDocuments({ interviewId: mine._id })).toBe(0);
    expect(await TtsUsageEvent.countDocuments({ interviewId: { $exists: false } })).toBe(2);
    expect(await TtsUsageEvent.countDocuments({ interviewId: theirs._id })).toBe(1);
    const total = await TtsUsageEvent.aggregate([{ $group: { _id: null, chars: { $sum: '$billableCharacters' } } }]);
    expect(total[0].chars).toBe(120);
  });
});
