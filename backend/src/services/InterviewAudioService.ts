/**
 * Interview Experience 2.0 — interviewer audio resolution (contract §2).
 *
 * Hybrid strategy:
 * - fixed phrases (PHRASE_LIBRARY: greeting, acknowledgement, reminder, closing, ...) are served from
 *   PRE-GENERATED reusable assets (migrations/pregenerateInterviewAudio.ts); a missing one is generated
 *   once on demand and then reused;
 * - dynamic questions are synthesized on demand with the configured voice tier (Neural2 by default) and
 *   kept in an exact-text cache;
 * - browser speechSynthesis is the emergency fallback only (`browser_fallback`, no url).
 *
 * The text is ALWAYS resolved server-side (stored question or PHRASE_LIBRARY); arbitrary text is never
 * accepted. Audio bytes live only in object storage (FileStorageService, AUDIO_ASSET); InterviewAudioAsset
 * rows hold the reference. Provider, storage and budget problems never surface as errors — they become
 * `browser_fallback` with a reason (logged without credentials or text).
 */
import crypto from 'crypto';
import { Types } from 'mongoose';
import Interview from '../models/interview.model';
import InterviewAudioAsset, { IInterviewAudioAsset, InterviewAudioAssetKind } from '../models/InterviewAudioAsset.model';
import TtsUsageEvent, { TtsUsageSource } from '../models/TtsUsageEvent.model';
import { InterviewPurpose, InterviewStatus } from '../constants/interview';
import { PHRASE_LIBRARY, Phrase, resolvePhraseText } from '../constants/phraseLibrary';
import { deriveHumanizerMode } from '../constants/conversationHumanizer';
import { HumanizerInterviewMode } from '../constants/phraseLibrary';
import { computePhraseTextHash, ManifestEntry, normalizePhraseTextForHash } from '../constants/audioAssetManifest';
import { StoredFileCategory } from '../constants/storage';
import { normalizeLanguageCode, SupportedLanguageCode, isSupportedLanguageCode } from '../config/languages';
import {
  estimateTtsCostUsd,
  getPricingTierForVoice,
  getTtsDailyCharacterBudget,
  getTtsDynamicAudioRetentionDays,
  getTtsPitch,
  getTtsProviderName,
  getTtsSpeakingRate,
  getTtsVoiceName,
  getVoiceTier,
  isPitchSupportedByVoice,
} from '../config/ttsConfig';
import { routeAudioSegment } from './AudioRoutingService';
import { fileStorageService } from './FileStorageService';
import { resolveTtsProvider, TtsProvider, TtsProviderError } from './tts';
import { ApiError } from '../utils/ApiError';
import { logWarn } from '../middleware/logger';

export type InterviewAudioSegmentInput = { kind: 'question'; questionIndex: number } | { kind: 'phrase'; phraseId: string };

export type InterviewAudioSource = 'cache' | 'generated' | 'asset' | 'browser_fallback';

export interface ResolvedInterviewAudio {
  source: InterviewAudioSource;
  url?: string;
  mimeType?: string;
  voice?: string;
  language: string;
  durationMs?: number;
  text: string;
  reason?: string;
}

/** Google's input limit is 5000 bytes; stay safely below it. */
const MAX_TEXT_BYTES = 4800;
const CLAIM_STALE_MS = 60_000;
const FAILURE_RETRY_AFTER_MS = 30_000;
const CLAIM_POLL_INTERVAL_MS = 100;
const DAY_MS = 24 * 60 * 60 * 1000;
/** QA-BL-500: the retention sweep piggybacks on the job poll but runs at most this often per process. */
export const AUDIO_RETENTION_SWEEP_INTERVAL_MS = 60 * 60 * 1000;
/** Failed or abandoned generation claims carry no audio; they are cleared after a day. */
const ABANDONED_CLAIM_RETENTION_MS = DAY_MS;

export interface AudioRetentionSweepResult {
  skipped: boolean;
  purgedDynamic: number;
  storageDeleteRetries: number;
  clearedClaims: number;
}

function claimWaitMs(): number {
  const raw = Number(process.env.TTS_CLAIM_WAIT_MS);
  return Number.isFinite(raw) && raw >= 0 ? Math.min(raw, 20_000) : 6000;
}

function utcDay(date = new Date()): string {
  return date.toISOString().slice(0, 10);
}

export interface AudioCacheKeyParts {
  provider: string;
  voice: string;
  language: string;
  audioEncoding: string;
  speakingRate: number;
  pitch: number;
  text: string;
}

/** sha256(provider|voice|language|audioEncoding|speakingRate|pitch|normalizedText). */
export function computeInterviewAudioCacheKey(parts: AudioCacheKeyParts): string {
  const material = [
    parts.provider,
    parts.voice,
    parts.language,
    parts.audioEncoding,
    parts.speakingRate.toFixed(2),
    parts.pitch.toFixed(1),
    normalizePhraseTextForHash(parts.text),
  ].join('|');
  return crypto.createHash('sha256').update(material).digest('hex');
}

/** Phrases that carry interviewer audio (the employer assessment is text-only). */
export function getVoicedPhrases(): Phrase[] {
  return PHRASE_LIBRARY.filter((p) => p.allowedModes.some((m) => m !== 'employer'));
}

interface ResolveTextParams {
  kind: InterviewAudioAssetKind;
  text: string;
  language: SupportedLanguageCode;
  phrase?: Phrase;
  humanizerMode: HumanizerInterviewMode;
  interviewId?: Types.ObjectId;
  organizationId?: Types.ObjectId;
  /** Operator pre-generation: not limited by the daily budget, recorded as 'pregenerated'. */
  pregeneration?: boolean;
}

type GenerationOutcome =
  | { status: 'ready'; asset: IInterviewAudioAsset; generated: boolean }
  | { status: 'unavailable'; reason: string };

class InterviewAudioService {
  /** Coalesces concurrent identical requests inside this process; the DB claim covers other instances. */
  private readonly inflight = new Map<string, Promise<GenerationOutcome>>();

  /** POST /interview/:id/audio. Throws ApiError only for authorization / validation problems. */
  async resolveForInterview(params: {
    interviewId: string;
    userId: string;
    segment: InterviewAudioSegmentInput;
    language?: string;
  }): Promise<ResolvedInterviewAudio> {
    const { interviewId, userId, segment } = params;
    if (!Types.ObjectId.isValid(interviewId) || !Types.ObjectId.isValid(userId)) {
      throw new ApiError(404, 'Interview not found');
    }
    const interview = await Interview.findOne({ _id: interviewId, userId })
      .select('_id status purpose organizationId interviewMode interviewLanguage currentQuestion questions.questionText questions.presentation.spokenQuestionText')
      .lean();
    if (!interview) throw new ApiError(404, 'Interview not found');
    if (interview.purpose === InterviewPurpose.HIRING_ASSESSMENT) {
      throw new ApiError(409, 'Interviewer audio is not available for this interview', undefined, 'INTERVIEW_AUDIO_NOT_AVAILABLE');
    }
    if (interview.status !== InterviewStatus.IN_PROGRESS) {
      throw new ApiError(409, 'This interview is no longer active', undefined, 'INTERVIEW_NOT_ACTIVE');
    }

    const humanizerMode = deriveHumanizerMode(interview);
    const interviewLanguage = normalizeLanguageCode(interview.interviewLanguage);
    const base = {
      humanizerMode,
      interviewId: interview._id as Types.ObjectId,
      organizationId: (interview.organizationId as Types.ObjectId | undefined) ?? undefined,
    };

    if (segment.kind === 'question') {
      const index = segment.questionIndex;
      const questions = (interview.questions ?? []) as Array<{ questionText?: string; presentation?: { spokenQuestionText?: string } }>;
      // Only questions already presented: never reveal an upcoming question's text.
      const currentIndex = Math.max(0, (interview.currentQuestion ?? 1) - 1);
      if (!Number.isInteger(index) || index < 0 || index >= questions.length || index > currentIndex) {
        throw new ApiError(400, 'That question is not available', undefined, 'AUDIO_SEGMENT_NOT_AVAILABLE');
      }
      const question = questions[index];
      const text = question.presentation?.spokenQuestionText?.trim() || question.questionText?.trim() || '';
      // A question is always spoken in the interview's own language.
      return this.resolveText({ ...base, kind: 'dynamic', text, language: interviewLanguage });
    }

    const phrase = PHRASE_LIBRARY.find((p) => p.id === segment.phraseId);
    if (!phrase || !phrase.allowedModes.includes(humanizerMode)) {
      throw new ApiError(400, 'Unknown phrase', undefined, 'AUDIO_SEGMENT_NOT_AVAILABLE');
    }
    const language = isSupportedLanguageCode(params.language) ? params.language : interviewLanguage;
    return this.resolveText({ ...base, kind: 'fixed', text: resolvePhraseText(phrase, language), language, phrase });
  }

  /** Resolution for already server-resolved text. Never throws. */
  async resolveText(params: ResolveTextParams): Promise<ResolvedInterviewAudio> {
    const text = normalizePhraseTextForHash(params.text ?? '');
    const language = params.language;
    const fallback = (reason: string): ResolvedInterviewAudio => ({ source: 'browser_fallback', language, text, reason });

    try {
      if (!text) return fallback('nothing_to_speak');

      const resolution = resolveTtsProvider();
      if (!resolution.provider) {
        await this.recordUsage(params, { provider: getTtsProviderName(), source: 'browser_fallback', characters: text.length, reason: resolution.reason });
        return fallback(resolution.reason);
      }
      const provider = resolution.provider;

      if (Buffer.byteLength(text, 'utf8') > MAX_TEXT_BYTES) {
        await this.recordUsage(params, { provider: provider.name, source: 'browser_fallback', characters: text.length, reason: 'text_too_long' });
        return fallback('text_too_long');
      }
      if (!fileStorageService.isProviderAvailable()) {
        await this.recordUsage(params, { provider: provider.name, source: 'browser_fallback', characters: text.length, reason: 'storage_unavailable' });
        return fallback('storage_unavailable');
      }

      const voice = getTtsVoiceName(language, getVoiceTier(params.kind));
      const speakingRate = getTtsSpeakingRate();
      const pitch = isPitchSupportedByVoice(voice) ? getTtsPitch() : 0;
      const cacheKey = computeInterviewAudioCacheKey({
        provider: provider.name,
        voice,
        language,
        audioEncoding: provider.audioEncoding,
        speakingRate,
        pitch,
        text,
      });

      const existing = await InterviewAudioAsset.findOne({ cacheKey, status: 'ready' });

      const decision = routeAudioSegment({
        segment:
          params.kind === 'fixed' && params.phrase
            ? { kind: 'fixed_phrase', phraseId: params.phrase.id, category: params.phrase.category }
            : { kind: 'dynamic_question', text },
        locale: language,
        interviewMode: params.humanizerMode,
        isDynamicTtsProviderAvailable: () => true,
        isAudioAssetCdnAvailable: () => true,
        lookupManifestEntry: () => (existing && params.kind === 'fixed' ? toManifestEntry(existing, params.phrase) : undefined),
      });

      if (decision.method === 'skip') return fallback('nothing_to_speak');
      if (decision.method === 'browser_tts') {
        await this.recordUsage(params, { provider: provider.name, voice, source: 'browser_fallback', characters: text.length, reason: 'routing_browser_tts' });
        return fallback('routing_browser_tts');
      }

      if (existing) {
        const source: InterviewAudioSource = decision.method === 'asset' ? 'asset' : 'cache';
        return await this.serve(existing, params, source, text, language);
      }

      if (!params.pregeneration) {
        const budget = getTtsDailyCharacterBudget();
        if (budget !== undefined && (await this.billableCharactersToday()) + text.length > budget) {
          await this.recordUsage(params, { provider: provider.name, voice, source: 'browser_fallback', characters: text.length, reason: 'budget_exceeded' });
          logWarn('[InterviewAudio] Daily TTS character budget reached; using browser fallback', { kind: params.kind, language });
          return fallback('budget_exceeded');
        }
      }

      const outcome = await this.generateOnce(cacheKey, provider, { ...params, text }, { voice, speakingRate, pitch });
      if (outcome.status === 'unavailable') {
        await this.recordUsage(params, { provider: provider.name, voice, source: 'browser_fallback', characters: text.length, reason: outcome.reason });
        return fallback(outcome.reason);
      }
      if (!outcome.generated) {
        const source: InterviewAudioSource = params.kind === 'fixed' ? 'asset' : 'cache';
        return await this.serve(outcome.asset, params, source, text, language);
      }

      await this.recordUsage(params, {
        provider: provider.name,
        voice,
        source: params.pregeneration ? 'pregenerated' : 'generated',
        characters: text.length,
        billable: true,
      });
      const url = await this.signedUrl(outcome.asset);
      if (!url) return fallback('storage_error');
      return {
        source: 'generated',
        url,
        mimeType: outcome.asset.mimeType,
        voice,
        language,
        durationMs: outcome.asset.durationMs,
        text,
      };
    } catch (error) {
      logWarn('[InterviewAudio] Audio resolution failed; using browser fallback', {
        kind: params.kind,
        language,
        error: error instanceof Error ? error.message : String(error),
      });
      return fallback('internal_error');
    }
  }

  private async serve(
    asset: IInterviewAudioAsset,
    params: ResolveTextParams,
    source: InterviewAudioSource,
    text: string,
    language: string
  ): Promise<ResolvedInterviewAudio> {
    const url = await this.signedUrl(asset);
    if (!url) return { source: 'browser_fallback', language, text, reason: 'storage_error' };
    await InterviewAudioAsset.updateOne({ _id: asset._id }, { $inc: { hitCount: 1 }, $set: { lastUsedAt: new Date() } }).catch(() => undefined);
    await this.recordUsage(params, {
      provider: asset.provider,
      voice: asset.voice,
      source: source === 'asset' ? 'asset' : 'cache',
      characters: text.length,
      cacheHit: true,
    });
    return { source, url, mimeType: asset.mimeType, voice: asset.voice, language, durationMs: asset.durationMs, text };
  }

  private async signedUrl(asset: IInterviewAudioAsset): Promise<string | undefined> {
    if (!asset.objectKey) return undefined;
    try {
      return (await fileStorageService.getSignedReadUrl(asset.objectKey)).url;
    } catch {
      return undefined;
    }
  }

  private generateOnce(
    cacheKey: string,
    provider: TtsProvider,
    params: ResolveTextParams,
    voiceConfig: { voice: string; speakingRate: number; pitch: number }
  ): Promise<GenerationOutcome> {
    const pending = this.inflight.get(cacheKey);
    if (pending) {
      return pending.then((outcome) => (outcome.status === 'ready' ? { ...outcome, generated: false } : outcome));
    }
    const promise = this.claimAndGenerate(cacheKey, provider, params, voiceConfig).finally(() => this.inflight.delete(cacheKey));
    this.inflight.set(cacheKey, promise);
    return promise;
  }

  /**
   * Cross-instance claim: inserting the `pending` row IS the claim (unique cacheKey index). A loser
   * waits for the winner's `ready` row; a `failed` (after a short back-off) or stale `pending` row is
   * re-claimed with a conditional update, so at most one synthesis runs per cacheKey at a time.
   */
  async claimAndGenerate(
    cacheKey: string,
    provider: TtsProvider,
    params: ResolveTextParams,
    voiceConfig: { voice: string; speakingRate: number; pitch: number }
  ): Promise<GenerationOutcome> {
    const claimToken = crypto.randomUUID();
    const now = new Date();
    let claimed = false;
    try {
      await InterviewAudioAsset.create({
        cacheKey,
        status: 'pending',
        claimToken,
        claimedAt: now,
        kind: params.kind,
        phraseId: params.phrase?.id,
        provider: provider.name,
        voice: voiceConfig.voice,
        language: params.language,
        audioEncoding: provider.audioEncoding,
        speakingRate: voiceConfig.speakingRate,
        pitch: voiceConfig.pitch,
        textHash: computePhraseTextHash(params.text),
        characters: params.text.length,
        hitCount: 0,
      });
      claimed = true;
    } catch (error) {
      if ((error as { code?: number })?.code !== 11000) throw error;
    }

    if (!claimed) {
      const current = await InterviewAudioAsset.findOne({ cacheKey });
      if (current?.status === 'ready') return { status: 'ready', asset: current, generated: false };
      const takeover = await InterviewAudioAsset.findOneAndUpdate(
        {
          cacheKey,
          $or: [
            { status: 'failed', updatedAt: { $lt: new Date(Date.now() - FAILURE_RETRY_AFTER_MS) } },
            { status: 'pending', claimedAt: { $lt: new Date(Date.now() - CLAIM_STALE_MS) } },
          ],
        },
        { $set: { status: 'pending', claimToken, claimedAt: new Date() }, $unset: { failureCode: 1 } },
        { returnDocument: 'after' }
      );
      if (!takeover) {
        if (current?.status === 'failed') return { status: 'unavailable', reason: 'provider_error' };
        const ready = await this.waitForReady(cacheKey);
        return ready ? { status: 'ready', asset: ready, generated: false } : { status: 'unavailable', reason: 'generation_in_progress' };
      }
    }

    let failureReason = 'provider_error';
    try {
      const result = await provider.synthesize(params.text, voiceConfig.voice, params.language, {
        speakingRate: voiceConfig.speakingRate,
        pitch: voiceConfig.pitch,
      });
      failureReason = 'storage_error';
      const upload = await fileStorageService.uploadFile({
        category: StoredFileCategory.AUDIO_ASSET,
        scope: ['interview-audio', params.kind, params.language],
        buffer: result.audio,
        extension: provider.fileExtension,
        contentType: result.mimeType,
      });
      const ready = await InterviewAudioAsset.findOneAndUpdate(
        { cacheKey, claimToken },
        {
          $set: {
            status: 'ready',
            storageProvider: upload.provider,
            objectKey: upload.objectKey,
            checksumSha256: upload.checksumSha256,
            bytes: upload.sizeBytes,
            mimeType: result.mimeType,
            durationMs: result.durationMs,
            lastUsedAt: new Date(),
          },
          $unset: { claimToken: 1, failureCode: 1 },
        },
        { returnDocument: 'after' }
      );
      if (!ready) {
        // Our claim was taken over (we were treated as stale): keep theirs, drop our object.
        await fileStorageService.deleteFileBestEffort(upload.objectKey, 'interview-audio-lost-claim');
        const winner = await this.waitForReady(cacheKey);
        return winner ? { status: 'ready', asset: winner, generated: false } : { status: 'unavailable', reason: 'generation_in_progress' };
      }
      return { status: 'ready', asset: ready, generated: true };
    } catch (error) {
      const code = error instanceof TtsProviderError ? error.code : error instanceof ApiError ? 'STORAGE_ERROR' : 'UNEXPECTED';
      logWarn('[InterviewAudio] Synthesis failed; using browser fallback', {
        provider: provider.name,
        kind: params.kind,
        language: params.language,
        code,
        status: error instanceof TtsProviderError ? error.status : undefined,
      });
      await InterviewAudioAsset.updateOne(
        { cacheKey, claimToken },
        { $set: { status: 'failed', failureCode: code }, $unset: { claimToken: 1 } }
      ).catch(() => undefined);
      return { status: 'unavailable', reason: failureReason };
    }
  }

  private async waitForReady(cacheKey: string): Promise<IInterviewAudioAsset | null> {
    const deadline = Date.now() + claimWaitMs();
    for (;;) {
      const current = await InterviewAudioAsset.findOne({ cacheKey });
      if (current?.status === 'ready') return current;
      if (!current || current.status === 'failed' || Date.now() >= deadline) return null;
      await new Promise((resolve) => setTimeout(resolve, CLAIM_POLL_INTERVAL_MS));
    }
  }

  async billableCharactersToday(): Promise<number> {
    const [row] = await TtsUsageEvent.aggregate<{ total: number }>([
      { $match: { day: utcDay(), billableCharacters: { $gt: 0 } } },
      { $group: { _id: null, total: { $sum: '$billableCharacters' } } },
    ]);
    return row?.total ?? 0;
  }

  /** Never throws: bookkeeping must not break audio. */
  private async recordUsage(
    params: ResolveTextParams,
    usage: { provider: string; voice?: string; source: TtsUsageSource; characters: number; billable?: boolean; cacheHit?: boolean; reason?: string }
  ): Promise<void> {
    try {
      const billableCharacters = usage.billable ? usage.characters : 0;
      await TtsUsageEvent.create({
        interviewId: params.interviewId,
        organizationId: params.organizationId,
        provider: usage.provider,
        voice: usage.voice,
        language: params.language,
        kind: params.kind,
        source: usage.source,
        cacheHit: usage.cacheHit === true,
        characters: usage.characters,
        billableCharacters,
        estimatedCostUsd: usage.voice
          ? estimateTtsCostUsd(usage.provider as 'google' | 'mock' | 'none', usage.voice, billableCharacters)
          : 0,
        pricingTier: usage.voice ? getPricingTierForVoice(usage.voice) : undefined,
        reason: usage.reason,
        day: utcDay(),
      });
    } catch (error) {
      logWarn('[InterviewAudio] Failed to record TTS usage (non-critical)', { error: error instanceof Error ? error.message : String(error) });
    }
  }

  /** Super Admin read-only summary (additive to GET /admin/usage). */
  async getUsageSummary(range?: { from?: Date; to?: Date }): Promise<{
    estimate: true;
    requests: number;
    cacheHits: number;
    syntheses: number;
    browserFallbacks: number;
    billableCharacters: number;
    estimatedCostUsd: number;
    byProviderAndKind: Array<{ provider: string; kind: string; source: string; requests: number; billableCharacters: number; estimatedCostUsd: number }>;
  }> {
    const match: Record<string, unknown> = {};
    if (range?.from || range?.to) {
      const createdAt: Record<string, Date> = {};
      if (range.from) createdAt.$gte = range.from;
      if (range.to) createdAt.$lte = range.to;
      match.createdAt = createdAt;
    }
    const rows = await TtsUsageEvent.aggregate<{ _id: { provider: string; kind: string; source: string }; requests: number; billableCharacters: number; estimatedCostUsd: number }>([
      { $match: match },
      {
        $group: {
          _id: { provider: '$provider', kind: '$kind', source: '$source' },
          requests: { $sum: 1 },
          billableCharacters: { $sum: '$billableCharacters' },
          estimatedCostUsd: { $sum: '$estimatedCostUsd' },
        },
      },
      { $sort: { '_id.provider': 1, '_id.kind': 1, '_id.source': 1 } },
    ]);
    const byProviderAndKind = rows.map((r) => ({
      provider: r._id.provider,
      kind: r._id.kind,
      source: r._id.source,
      requests: r.requests,
      billableCharacters: r.billableCharacters,
      estimatedCostUsd: Math.round(r.estimatedCostUsd * 1e6) / 1e6,
    }));
    const sum = (pick: (r: (typeof byProviderAndKind)[number]) => number, filter: (r: (typeof byProviderAndKind)[number]) => boolean = () => true) =>
      byProviderAndKind.filter(filter).reduce((acc, r) => acc + pick(r), 0);
    return {
      estimate: true,
      requests: sum((r) => r.requests),
      cacheHits: sum((r) => r.requests, (r) => r.source === 'cache' || r.source === 'asset'),
      syntheses: sum((r) => r.requests, (r) => r.source === 'generated' || r.source === 'pregenerated'),
      browserFallbacks: sum((r) => r.requests, (r) => r.source === 'browser_fallback'),
      billableCharacters: sum((r) => r.billableCharacters),
      estimatedCostUsd: Math.round(sum((r) => r.estimatedCostUsd) * 1e6) / 1e6,
      byProviderAndKind,
    };
  }

  private lastRetentionSweepAt = 0;

  /**
   * QA-BL-500 (approved retention policy):
   *   - dynamic (question) audio unused for TTS_DYNAMIC_AUDIO_RETENTION_DAYS (default 30) is purged: the row first
   *     (conditionally, so a concurrent cache hit that refreshed lastUsedAt keeps it), then its stored object
   *     (best effort; a failed delete is retried by STORAGE_DELETE_RETRY);
   *   - fixed phrases (pre-generated greetings, reminders, closings) are never purged;
   *   - failed or abandoned claims (no audio) are cleared after a day.
   * Never throws: it runs inside the job poll.
   */
  async purgeExpiredAudio(opts: { now?: Date; batchSize?: number; force?: boolean } = {}): Promise<AudioRetentionSweepResult> {
    const now = opts.now ?? new Date();
    const result: AudioRetentionSweepResult = { skipped: false, purgedDynamic: 0, storageDeleteRetries: 0, clearedClaims: 0 };
    if (!opts.force && now.getTime() - this.lastRetentionSweepAt < AUDIO_RETENTION_SWEEP_INTERVAL_MS) {
      return { ...result, skipped: true };
    }
    this.lastRetentionSweepAt = now.getTime();
    try {
      const cutoff = new Date(now.getTime() - getTtsDynamicAudioRetentionDays() * DAY_MS);
      const stale = await InterviewAudioAsset.find({
        kind: 'dynamic',
        status: 'ready',
        $or: [{ lastUsedAt: { $lt: cutoff } }, { lastUsedAt: { $exists: false }, updatedAt: { $lt: cutoff } }],
      })
        .select({ _id: 1, objectKey: 1, lastUsedAt: 1 })
        .limit(opts.batchSize ?? 200)
        .lean();
      for (const asset of stale) {
        const removed = await InterviewAudioAsset.deleteOne({
          _id: asset._id,
          kind: 'dynamic',
          status: 'ready',
          lastUsedAt: asset.lastUsedAt ?? { $exists: false },
        });
        if (removed.deletedCount !== 1) continue; // used again meanwhile: kept
        result.purgedDynamic += 1;
        if (asset.objectKey) {
          const outcome = await fileStorageService.deleteFileOrScheduleRetry(asset.objectKey, 'interview-audio-retention');
          if (outcome !== 'deleted') result.storageDeleteRetries += 1;
        }
      }
      const cleared = await InterviewAudioAsset.deleteMany({
        status: { $in: ['failed', 'pending'] },
        updatedAt: { $lt: new Date(now.getTime() - ABANDONED_CLAIM_RETENTION_MS) },
      });
      result.clearedClaims = cleared.deletedCount ?? 0;
    } catch (error) {
      logWarn('[InterviewAudioService] retention sweep failed', { error: error instanceof Error ? error.message : String(error) });
    }
    return result;
  }

  /**
   * Privacy: on account deletion the user's interviews are removed; their usage rows (which carry no text and no
   * user identity) lose the interview link so cost totals survive but nothing points back to the person.
   */
  async unlinkUsageForUser(userId: Types.ObjectId | string): Promise<number> {
    const interviewIds = (await Interview.find({ userId }).select({ _id: 1 }).lean()).map((i) => i._id as Types.ObjectId);
    if (interviewIds.length === 0) return 0;
    const res = await TtsUsageEvent.updateMany({ interviewId: { $in: interviewIds } }, { $unset: { interviewId: 1 } });
    return res.modifiedCount ?? 0;
  }
}

function toManifestEntry(asset: IInterviewAudioAsset, phrase?: Phrase): ManifestEntry {
  return {
    phraseId: phrase?.id ?? asset.phraseId ?? '',
    category: phrase?.category ?? 'NEUTRAL_ACK',
    locale: asset.language,
    provider: asset.provider,
    voice: asset.voice,
    assetPath: asset.objectKey,
    durationMs: asset.durationMs,
    textHash: asset.textHash,
    version: 1,
    enabled: true,
  };
}

export { InterviewAudioService };
export const interviewAudioService = new InterviewAudioService();
