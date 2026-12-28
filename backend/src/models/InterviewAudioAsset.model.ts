import mongoose, { Schema, Document } from 'mongoose';

/**
 * Interview Experience 2.0 — exact-text interviewer audio cache.
 *
 * One row per cacheKey = sha256(provider|voice|language|audioEncoding|speakingRate|pitch|normalizedText).
 * The audio BYTES live only in object storage (FileStorageService, StoredFileCategory.AUDIO_ASSET);
 * this row holds the storage reference and metadata, never a binary, and never the text itself
 * (only its hash).
 *
 * `status` implements the generation claim: the first request inserts a `pending` row (the unique
 * cacheKey index makes the insert the atomic claim), so concurrent identical requests never
 * synthesize twice; `failed` or stale `pending` rows can be re-claimed with a conditional update.
 */
export const INTERVIEW_AUDIO_ASSET_STATUS_VALUES = ['pending', 'ready', 'failed'] as const;
export type InterviewAudioAssetStatus = (typeof INTERVIEW_AUDIO_ASSET_STATUS_VALUES)[number];
export const INTERVIEW_AUDIO_ASSET_KIND_VALUES = ['fixed', 'dynamic'] as const;
export type InterviewAudioAssetKind = (typeof INTERVIEW_AUDIO_ASSET_KIND_VALUES)[number];

export interface IInterviewAudioAsset extends Document {
  cacheKey: string;
  status: InterviewAudioAssetStatus;
  claimToken?: string;
  claimedAt?: Date;
  kind: InterviewAudioAssetKind;
  /** PHRASE_LIBRARY id for fixed phrases. */
  phraseId?: string;
  provider: string;
  voice: string;
  language: string;
  audioEncoding: string;
  speakingRate: number;
  pitch: number;
  textHash: string;
  characters: number;
  storageProvider?: string;
  objectKey?: string;
  checksumSha256?: string;
  mimeType?: string;
  bytes?: number;
  durationMs?: number;
  hitCount: number;
  lastUsedAt?: Date;
  failureCode?: string;
  createdAt: Date;
  updatedAt: Date;
}

const interviewAudioAssetSchema = new Schema<IInterviewAudioAsset>(
  {
    cacheKey: { type: String, required: true, match: /^[a-f0-9]{64}$/ },
    status: { type: String, enum: INTERVIEW_AUDIO_ASSET_STATUS_VALUES, required: true },
    claimToken: { type: String },
    claimedAt: { type: Date },
    kind: { type: String, enum: INTERVIEW_AUDIO_ASSET_KIND_VALUES, required: true },
    phraseId: { type: String, maxlength: 100 },
    provider: { type: String, required: true, maxlength: 20 },
    voice: { type: String, required: true, maxlength: 80 },
    language: { type: String, required: true, maxlength: 10 },
    audioEncoding: { type: String, required: true, maxlength: 20 },
    speakingRate: { type: Number, required: true },
    pitch: { type: Number, required: true },
    textHash: { type: String, required: true, match: /^[a-f0-9]{64}$/ },
    characters: { type: Number, required: true, min: 0 },
    storageProvider: { type: String },
    objectKey: { type: String },
    checksumSha256: { type: String },
    mimeType: { type: String },
    bytes: { type: Number, min: 0 },
    durationMs: { type: Number, min: 0 },
    hitCount: { type: Number, default: 0, min: 0 },
    lastUsedAt: { type: Date },
    failureCode: { type: String, maxlength: 60 },
  },
  { timestamps: true, collection: 'interview_audio_assets' }
);

export const INTERVIEW_AUDIO_ASSET_CACHE_KEY_INDEX = 'interview_audio_asset_cache_key_unique';
interviewAudioAssetSchema.index({ cacheKey: 1 }, { unique: true, name: INTERVIEW_AUDIO_ASSET_CACHE_KEY_INDEX });
interviewAudioAssetSchema.index({ kind: 1, language: 1, phraseId: 1 });
// QA-BL-500: retention sweep of unused dynamic (question) audio.
interviewAudioAssetSchema.index({ kind: 1, status: 1, lastUsedAt: 1 });

export const InterviewAudioAsset = mongoose.model<IInterviewAudioAsset>('InterviewAudioAsset', interviewAudioAssetSchema);
export default InterviewAudioAsset;
