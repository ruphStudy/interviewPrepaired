import mongoose, { Schema, Document, Types } from 'mongoose';

/**
 * ONE document's metadata + extracted text within an organization Knowledge
 * Base (29A/29B) — `rawText` is confidential internal organization
 * knowledge; it must NEVER be exposed through any candidate/public API,
 * never logged, and never returned from the ordinary list endpoint (only
 * from an explicit, authenticated, employer-only detail/content read).
 * `storedFileName` is server-internal only (relative path under the local
 * knowledge-document storage root) — never returned by any API response.
 * NO embeddings/vector data live on this model — those live on
 * `OrganizationKnowledgeChunk` (29C). `indexStatus` here is a rollup
 * summary of that document's chunk set, deliberately SEPARATE from the
 * parsing `status` above (a document can be `ready` for parsing while
 * `not_indexed`, or `ready`/`failed`/`partial` for indexing).
 */
export type OrganizationKnowledgeDocumentSourceType = 'file' | 'text';
export type OrganizationKnowledgeDocumentStatus = 'draft' | 'processing' | 'ready' | 'failed' | 'archived';
export type OrganizationKnowledgeDocumentIndexStatus = 'not_indexed' | 'processing' | 'ready' | 'partial' | 'failed';

export interface IOrganizationKnowledgeDocument extends Document {
  organizationId: Types.ObjectId;
  knowledgeBaseId: Types.ObjectId;
  title: string;
  description?: string;
  sourceType: OrganizationKnowledgeDocumentSourceType;
  originalFileName?: string;
  mimeType?: string;
  fileSizeBytes?: number;
  /**
   * Storage locator — server-internal only, never returned by the API.
   * Present only for `sourceType: 'file'`. A row created before
   * PR-STORAGE (`storageProvider` absent) is a relative path under the
   * legacy local knowledge-document storage root; a row created after is
   * an object-storage key, with `storageProvider` saying which.
   */
  storedFileName?: string;
  storageProvider?: 's3' | 'local';
  checksumSha256?: string;
  status: OrganizationKnowledgeDocumentStatus;
  parsingVersion?: string;
  characterCount?: number;
  wordCount?: number;
  rawText?: string;
  /** Short, safe, user-facing message only — never a raw provider/library error dump. */
  parseError?: string;
  indexingVersion?: string;
  indexStatus: OrganizationKnowledgeDocumentIndexStatus;
  chunkCount?: number;
  indexedChunkCount?: number;
  indexedAt?: Date;
  /** QA-BL-122: server-internal indexing claim (never returned by the API). Set while one run rebuilds the chunk set. */
  indexingClaimId?: Types.ObjectId;
  /** QA-BL-122: when the current indexing claim expires; an expired claim (crashed run) may be taken over. */
  indexingLeaseExpiresAt?: Date;
  createdByMembershipId: Types.ObjectId;
  createdAt: Date;
  updatedAt: Date;
}

const organizationKnowledgeDocumentSchema = new Schema<IOrganizationKnowledgeDocument>(
  {
    organizationId: { type: Schema.Types.ObjectId, ref: 'Organization', required: true },
    knowledgeBaseId: { type: Schema.Types.ObjectId, ref: 'OrganizationKnowledgeBase', required: true },
    title: { type: String, required: true, trim: true, maxlength: [200, 'title cannot exceed 200 characters'] },
    description: { type: String, trim: true, maxlength: [1000, 'description cannot exceed 1000 characters'] },
    sourceType: {
      type: String,
      enum: { values: ['file', 'text'], message: '{VALUE} is not a valid source type' },
      required: true,
    },
    originalFileName: { type: String, trim: true, maxlength: [255, 'originalFileName cannot exceed 255 characters'] },
    mimeType: { type: String, trim: true },
    fileSizeBytes: { type: Number, min: 0 },
    storedFileName: { type: String },
    storageProvider: { type: String, enum: ['s3', 'local'] },
    checksumSha256: { type: String },
    status: {
      type: String,
      enum: { values: ['draft', 'processing', 'ready', 'failed', 'archived'], message: '{VALUE} is not a valid document status' },
      required: true,
    },
    parsingVersion: { type: String },
    characterCount: { type: Number, min: 0 },
    wordCount: { type: Number, min: 0 },
    rawText: { type: String },
    parseError: { type: String, trim: true, maxlength: [500, 'parseError cannot exceed 500 characters'] },
    indexingVersion: { type: String },
    indexStatus: {
      type: String,
      enum: {
        values: ['not_indexed', 'processing', 'ready', 'partial', 'failed'],
        message: '{VALUE} is not a valid index status',
      },
      required: true,
      default: 'not_indexed',
    },
    chunkCount: { type: Number, min: 0 },
    indexedChunkCount: { type: Number, min: 0 },
    indexedAt: { type: Date },
    indexingClaimId: { type: Schema.Types.ObjectId },
    indexingLeaseExpiresAt: { type: Date },
    createdByMembershipId: { type: Schema.Types.ObjectId, ref: 'OrganizationMember', required: true },
  },
  {
    timestamps: true,
    collection: 'organization_knowledge_documents',
  }
);

organizationKnowledgeDocumentSchema.index({ organizationId: 1, knowledgeBaseId: 1, status: 1 });
organizationKnowledgeDocumentSchema.index({ organizationId: 1, knowledgeBaseId: 1, createdAt: -1 });

export default mongoose.model<IOrganizationKnowledgeDocument>('OrganizationKnowledgeDocument', organizationKnowledgeDocumentSchema);
