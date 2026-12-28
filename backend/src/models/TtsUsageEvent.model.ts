import mongoose, { Schema, Document, Types } from 'mongoose';

/**
 * Interview Experience 2.0 — one row per interviewer-audio resolution: a synthesis
 * (billable characters + estimated cost), a cache/asset hit (0 billable) or a browser
 * fallback. Carries no text and no user identity (the interview links to its owner).
 * `day` (UTC yyyy-mm-dd) backs the optional daily character budget.
 * `estimatedCostUsd` is an ESTIMATE from config/ttsConfig.ts's price table.
 */
export const TTS_USAGE_SOURCE_VALUES = ['generated', 'cache', 'asset', 'browser_fallback', 'pregenerated'] as const;
export type TtsUsageSource = (typeof TTS_USAGE_SOURCE_VALUES)[number];

export interface ITtsUsageEvent extends Document {
  interviewId?: Types.ObjectId;
  organizationId?: Types.ObjectId;
  provider: string;
  voice?: string;
  language: string;
  kind: 'fixed' | 'dynamic';
  source: TtsUsageSource;
  cacheHit: boolean;
  characters: number;
  billableCharacters: number;
  estimatedCostUsd: number;
  pricingTier?: string;
  reason?: string;
  day: string;
  createdAt: Date;
}

const ttsUsageEventSchema = new Schema<ITtsUsageEvent>(
  {
    interviewId: { type: Schema.Types.ObjectId, ref: 'Interview' },
    organizationId: { type: Schema.Types.ObjectId, ref: 'Organization' },
    provider: { type: String, required: true, maxlength: 20 },
    voice: { type: String, maxlength: 80 },
    language: { type: String, required: true, maxlength: 10 },
    kind: { type: String, enum: ['fixed', 'dynamic'], required: true },
    source: { type: String, enum: TTS_USAGE_SOURCE_VALUES, required: true },
    cacheHit: { type: Boolean, required: true },
    characters: { type: Number, required: true, min: 0 },
    billableCharacters: { type: Number, required: true, min: 0 },
    estimatedCostUsd: { type: Number, required: true, min: 0 },
    pricingTier: { type: String, maxlength: 20 },
    reason: { type: String, maxlength: 60 },
    day: { type: String, required: true, match: /^\d{4}-\d{2}-\d{2}$/ },
  },
  { timestamps: { createdAt: true, updatedAt: false }, collection: 'tts_usage_events' }
);

ttsUsageEventSchema.index({ day: 1, billableCharacters: 1 });
ttsUsageEventSchema.index({ interviewId: 1, createdAt: -1 }, { sparse: true });
/**
 * QA-BL-500 (approved): usage rows expire after TTS_USAGE_RETENTION_DAYS (MongoDB TTL). The window is fixed in the
 * index; changing it later needs the index dropped (or collMod) on deployed databases. The index also serves
 * createdAt range reads.
 */
export const TTS_USAGE_RETENTION_DAYS = 400;
export const TTS_USAGE_RETENTION_TTL_INDEX = 'tts_usage_events_retention_ttl';
ttsUsageEventSchema.index({ createdAt: 1 }, { name: TTS_USAGE_RETENTION_TTL_INDEX, expireAfterSeconds: TTS_USAGE_RETENTION_DAYS * 24 * 60 * 60 });

export const TtsUsageEvent = mongoose.model<ITtsUsageEvent>('TtsUsageEvent', ttsUsageEventSchema);
export default TtsUsageEvent;
