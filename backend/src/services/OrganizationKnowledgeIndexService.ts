import { Types } from 'mongoose';
import Organization, { IOrganization } from '../models/Organization.model';
import OrganizationKnowledgeBase, { IOrganizationKnowledgeBase } from '../models/OrganizationKnowledgeBase.model';
import OrganizationKnowledgeDocument, { IOrganizationKnowledgeDocument } from '../models/OrganizationKnowledgeDocument.model';
import OrganizationKnowledgeChunk, { OrganizationKnowledgeChunkIndexStatus } from '../models/OrganizationKnowledgeChunk.model';
import { chunkKnowledgeText, estimateTokenCount } from '../utils/organizationKnowledgeChunking';
import { getAIService } from '../ai';
import { OrganizationType, OrganizationStatus } from '../constants/organization';
import { OrganizationMemberRole } from '../constants/organizationMember';
import { OrganizationPermission, hasOrganizationPermission } from '../constants/organizationPermissions';
import { ApiError } from '../utils/ApiError';

const CHUNK_VERSION = 'knowledge-chunk-v1';
const EMBEDDING_BATCH_SIZE = 20;
/** QA-BL-122: how long an indexing claim is valid without renewal (renewed per embedding batch). A crashed run's claim expires after this. */
export const INDEXING_LEASE_MS = 10 * 60 * 1000;
export const INDEXING_IN_PROGRESS_MESSAGE = 'Indexing of this document is already in progress. Please try again shortly.';

/**
 * Deterministic (NO AI) chunking + embedding-based indexing for READY
 * organization knowledge documents (29C). Chunking itself is pure text
 * splitting — only the embedding step calls AI, one operation
 * (`organization-knowledge-embedding`) per bounded batch of chunk texts.
 * A rebuild deletes/replaces ONLY this exact document's chunks — never
 * touches another document/organization.
 */
export class OrganizationKnowledgeIndexService {
  /** POST .../documents/:documentId/index — requires QUESTION_SETS_MANAGE. */
  async indexDocument(
    organizationId: string,
    actingRole: OrganizationMemberRole,
    knowledgeBaseId: string,
    documentId: string
  ): Promise<Record<string, unknown>> {
    this.assertHasPermission(actingRole, OrganizationPermission.QUESTION_SETS_MANAGE);
    const organization = await this.getOrganizationById(organizationId);
    this.assertIsCompany(organization);
    this.assertOrganizationMutable(organization);
    const knowledgeBase = await this.resolveActiveKnowledgeBase(organization, knowledgeBaseId);
    const doc = await this.findDocumentOrThrow(organization, knowledgeBase, documentId);

    return this.indexOneDocument(organization, knowledgeBase, doc);
  }

  /** POST .../knowledge-bases/:knowledgeBaseId/index — requires QUESTION_SETS_MANAGE. Indexes every eligible READY document in this KB. */
  async indexKnowledgeBase(
    organizationId: string,
    actingRole: OrganizationMemberRole,
    knowledgeBaseId: string
  ): Promise<Record<string, unknown>> {
    this.assertHasPermission(actingRole, OrganizationPermission.QUESTION_SETS_MANAGE);
    const organization = await this.getOrganizationById(organizationId);
    this.assertIsCompany(organization);
    this.assertOrganizationMutable(organization);
    const knowledgeBase = await this.resolveActiveKnowledgeBase(organization, knowledgeBaseId);

    const readyDocs = await OrganizationKnowledgeDocument.find({
      organizationId: organization._id,
      knowledgeBaseId: knowledgeBase._id,
      status: 'ready',
    });

    const results: Record<string, unknown>[] = [];
    for (const doc of readyDocs) {
      try {
        results.push(await this.indexOneDocument(organization, knowledgeBase, doc));
      } catch (error) {
        results.push({ documentId: doc._id.toString(), error: this.safeErrorMessage(error) });
      }
    }

    return { documentCount: readyDocs.length, results };
  }

  /**
   * QA-BL-122 — the rebuild of one document's chunk set is guarded by an atomic, leased indexing claim on the
   * document itself (`indexingClaimId` + `indexingLeaseExpiresAt`, set by one conditional findOneAndUpdate). Exactly
   * one request at a time can rebuild a document — across server instances, since the claim lives in the database. A
   * concurrent request is refused with a clear 409 ("indexing already in progress"), never a raw duplicate-key error
   * or a 5xx. The lease makes a crashed or abandoned indexing run recoverable: once it expires the next request may
   * claim the document again. The lease is renewed per embedding batch; the chunk-set replacement runs only after
   * confirming the claim is still held, and the rollup write and release are conditional on it.
   *
   * Embeddings are computed in memory first; the chunk set is then replaced in one step (delete this document's
   * chunks, insert the new ones) and the rollup is written, so the stored chunks always come from one run.
   */
  private async indexOneDocument(
    organization: IOrganization,
    knowledgeBase: IOrganizationKnowledgeBase,
    doc: IOrganizationKnowledgeDocument
  ): Promise<Record<string, unknown>> {
    this.assertIndexable(doc);

    const claimId = new Types.ObjectId();
    const claimed = await this.claimIndexing(organization, doc, claimId);
    if (!claimed) {
      const current = await OrganizationKnowledgeDocument.findOne({ _id: doc._id, organizationId: organization._id });
      if (!current) {
        throw new ApiError(404, 'Document not found');
      }
      this.assertIndexable(current);
      throw new ApiError(409, INDEXING_IN_PROGRESS_MESSAGE);
    }

    try {
      return await this.rebuildChunks(organization, knowledgeBase, claimed, claimId);
    } catch (error) {
      // Release a claim this run still holds (an ApiError raised after the rollup was written has already released it).
      await OrganizationKnowledgeDocument.updateOne(
        { _id: claimed._id, indexingClaimId: claimId },
        { $set: { indexStatus: 'failed' }, $unset: { indexingClaimId: 1, indexingLeaseExpiresAt: 1 } }
      );
      throw error;
    }
  }

  private assertIndexable(doc: IOrganizationKnowledgeDocument): void {
    if (doc.status === 'archived') {
      throw new ApiError(400, 'This document is archived and read-only');
    }
    if (doc.status !== 'ready') {
      throw new ApiError(409, 'Document must be parsed successfully before indexing.');
    }
    if (!doc.rawText || !doc.rawText.trim()) {
      throw new ApiError(409, 'Document has no extracted text to index.');
    }
  }

  /** One conditional update: wins only when nobody holds a live indexing lease on this READY document. */
  private async claimIndexing(
    organization: IOrganization,
    doc: IOrganizationKnowledgeDocument,
    claimId: Types.ObjectId
  ): Promise<IOrganizationKnowledgeDocument | null> {
    const now = new Date();
    return OrganizationKnowledgeDocument.findOneAndUpdate(
      {
        _id: doc._id,
        organizationId: organization._id,
        status: 'ready',
        // No live lease: never claimed, released, or the previous run's lease expired (a crashed run).
        $or: [{ indexingLeaseExpiresAt: { $exists: false } }, { indexingLeaseExpiresAt: null }, { indexingLeaseExpiresAt: { $lte: now } }],
      },
      { $set: { indexStatus: 'processing', indexingClaimId: claimId, indexingLeaseExpiresAt: new Date(now.getTime() + INDEXING_LEASE_MS) } },
      { new: true }
    );
  }

  /** Extends this run's lease; false when the claim was lost (lease expired and another run took over). */
  private async renewLease(docId: Types.ObjectId, claimId: Types.ObjectId): Promise<boolean> {
    const res = await OrganizationKnowledgeDocument.updateOne(
      { _id: docId, indexingClaimId: claimId },
      { $set: { indexingLeaseExpiresAt: new Date(Date.now() + INDEXING_LEASE_MS) } }
    );
    return res.matchedCount === 1;
  }

  private async rebuildChunks(
    organization: IOrganization,
    knowledgeBase: IOrganizationKnowledgeBase,
    doc: IOrganizationKnowledgeDocument,
    claimId: Types.ObjectId
  ): Promise<Record<string, unknown>> {
    const drafts = chunkKnowledgeText(doc.rawText as string);
    if (drafts.length === 0) {
      // Rebuild — delete/replace ONLY this exact document's chunks.
      await OrganizationKnowledgeChunk.deleteMany({ organizationId: organization._id, documentId: doc._id });
      await this.finishClaim(doc._id as Types.ObjectId, claimId, { indexStatus: 'failed', chunkCount: 0, indexedChunkCount: 0 });
      throw new ApiError(422, 'No chunks could be produced from this document.');
    }

    const chunks = drafts.map((d, index) => ({
      organizationId: organization._id,
      knowledgeBaseId: knowledgeBase._id,
      documentId: doc._id,
      chunkVersion: CHUNK_VERSION,
      chunkIndex: index,
      headingPath: d.headingPath,
      text: d.text,
      characterStart: d.characterStart,
      characterEnd: d.characterEnd,
      tokenEstimate: estimateTokenCount(d.text),
      wordCount: d.wordCount,
      indexStatus: 'pending' as OrganizationKnowledgeChunkIndexStatus,
    })) as Array<Record<string, unknown> & { text: string; indexStatus: OrganizationKnowledgeChunkIndexStatus }>;

    let indexedCount = 0;
    let failedCount = 0;

    for (let i = 0; i < chunks.length; i += EMBEDDING_BATCH_SIZE) {
      if (i > 0 && !(await this.renewLease(doc._id as Types.ObjectId, claimId))) {
        throw new ApiError(409, INDEXING_IN_PROGRESS_MESSAGE);
      }
      const batch = chunks.slice(i, i + EMBEDDING_BATCH_SIZE);
      try {
        const result = await getAIService().generateEmbeddings(
          { inputs: batch.map((c) => c.text) },
          { organizationId: organization._id.toString(), operation: 'organization-knowledge-embedding' }
        );
        const embeddings = result.data.embeddings;
        const model = result.metadata.model;
        const dimensions = result.data.dimensions;

        for (let j = 0; j < batch.length; j++) {
          const chunk = batch[j];
          const embedding = embeddings[j];
          if (!embedding || embedding.length === 0) {
            chunk.indexStatus = 'failed';
            chunk.errorMessage = 'No embedding was returned for this chunk.';
            failedCount++;
          } else {
            chunk.embedding = embedding;
            chunk.embeddingModel = model;
            chunk.embeddingDimensions = dimensions;
            chunk.indexStatus = 'ready';
            chunk.indexedAt = new Date();
            indexedCount++;
          }
        }
      } catch (error) {
        const message = this.safeErrorMessage(error);
        for (const chunk of batch) {
          chunk.indexStatus = 'failed';
          chunk.errorMessage = message;
          failedCount++;
        }
      }
    }

    // Still the owner? (A run that outlived its lease must not overwrite the chunk set of the run that took over.)
    if (!(await this.renewLease(doc._id as Types.ObjectId, claimId))) {
      throw new ApiError(409, INDEXING_IN_PROGRESS_MESSAGE);
    }
    // Rebuild — delete/replace ONLY this exact document's chunks, in one step, from this run's results.
    await OrganizationKnowledgeChunk.deleteMany({ organizationId: organization._id, documentId: doc._id });
    await OrganizationKnowledgeChunk.insertMany(chunks);

    const totalChunks = chunks.length;
    const finalIndexStatus = indexedCount === 0 ? 'failed' : failedCount > 0 ? 'partial' : 'ready';
    await this.finishClaim(doc._id as Types.ObjectId, claimId, {
      indexingVersion: CHUNK_VERSION,
      indexStatus: finalIndexStatus,
      chunkCount: totalChunks,
      indexedChunkCount: indexedCount,
    });

    if (indexedCount === 0) {
      throw new ApiError(502, 'Embedding generation failed for every chunk of this document.');
    }

    return {
      documentId: doc._id.toString(),
      indexStatus: finalIndexStatus,
      totalChunks,
      indexed: indexedCount,
      failed: failedCount,
    };
  }

  /** Writes the rollup and releases the claim in one conditional update. */
  private async finishClaim(docId: Types.ObjectId, claimId: Types.ObjectId, rollup: Record<string, unknown>): Promise<void> {
    const res = await OrganizationKnowledgeDocument.updateOne(
      { _id: docId, indexingClaimId: claimId },
      { $set: { ...rollup, indexedAt: new Date() }, $unset: { indexingClaimId: 1, indexingLeaseExpiresAt: 1 } }
    );
    if (res.matchedCount !== 1) {
      throw new ApiError(409, INDEXING_IN_PROGRESS_MESSAGE);
    }
  }

  private safeErrorMessage(error: unknown): string {
    if (error instanceof ApiError) return error.message.slice(0, 500);
    return 'Embedding generation failed.';
  }

  private async resolveActiveKnowledgeBase(organization: IOrganization, knowledgeBaseId: string): Promise<IOrganizationKnowledgeBase> {
    const knowledgeBase = await OrganizationKnowledgeBase.findOne({ _id: knowledgeBaseId, organizationId: organization._id });
    if (!knowledgeBase) {
      throw new ApiError(404, 'Knowledge base not found');
    }
    if (knowledgeBase.status === 'archived') {
      throw new ApiError(400, 'This knowledge base is archived and read-only');
    }
    return knowledgeBase;
  }

  private async findDocumentOrThrow(
    organization: IOrganization,
    knowledgeBase: IOrganizationKnowledgeBase,
    documentId: string
  ): Promise<IOrganizationKnowledgeDocument> {
    const doc = await OrganizationKnowledgeDocument.findOne({
      _id: documentId,
      organizationId: organization._id,
      knowledgeBaseId: knowledgeBase._id,
    });
    if (!doc) {
      throw new ApiError(404, 'Document not found');
    }
    return doc;
  }

  private async getOrganizationById(organizationId: string): Promise<IOrganization> {
    const organization = await Organization.findById(organizationId);
    if (!organization) {
      throw new ApiError(404, 'Organization not found');
    }
    return organization;
  }

  private assertHasPermission(role: OrganizationMemberRole, permission: OrganizationPermission): void {
    if (!hasOrganizationPermission(role, permission)) {
      throw new ApiError(403, 'You do not have permission to perform this action');
    }
  }

  private assertIsCompany(organization: IOrganization): void {
    if (organization.type !== OrganizationType.COMPANY) {
      throw new ApiError(400, 'This organization is not a company');
    }
  }

  private assertOrganizationMutable(organization: IOrganization): void {
    if (organization.status === OrganizationStatus.ARCHIVED) {
      throw new ApiError(400, 'This organization is archived and read-only');
    }
  }
}

export const organizationKnowledgeIndexService = new OrganizationKnowledgeIndexService();
export default organizationKnowledgeIndexService;
