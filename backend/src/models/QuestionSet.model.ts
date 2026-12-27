import mongoose, { Schema, Document, Types } from 'mongoose';
import { MAX_QUESTION_SET_QUESTION_TEXT_LENGTH, MAX_QUESTION_SET_REFERENCE_ANSWER_LENGTH } from '../constants/interview';

export interface IQuestionSetQuestion {
  questionText: string;
  referenceAnswer?: string;
}

export interface IQuestionSet extends Document {
  userId: Types.ObjectId;
  // Absent = personal saved set. Present = organization-scoped. No default;
  // not accepted from HTTP payloads yet (Sprint 8 supplies trusted context).
  organizationId?: Types.ObjectId;
  name: string;
  description?: string;
  questions: IQuestionSetQuestion[];
  source: 'manual' | 'uploaded';
  createdAt: Date;
  updatedAt: Date;
}

const questionSetQuestionSchema = new Schema<IQuestionSetQuestion>(
  {
    // QA-BL-108 — schema-level ceilings (defense in depth behind the route
    // validators and the services' own checks).
    questionText: {
      type: String,
      required: true,
      trim: true,
      maxlength: [MAX_QUESTION_SET_QUESTION_TEXT_LENGTH, `Question text cannot exceed ${MAX_QUESTION_SET_QUESTION_TEXT_LENGTH} characters`],
    },
    referenceAnswer: {
      type: String,
      trim: true,
      maxlength: [
        MAX_QUESTION_SET_REFERENCE_ANSWER_LENGTH,
        `Reference answer cannot exceed ${MAX_QUESTION_SET_REFERENCE_ANSWER_LENGTH} characters`,
      ],
    },
  },
  { _id: false }
);

// questionCount/questionsWithAnswers are intentionally not persisted — they
// are cheap to derive from `questions` and storing them would risk drifting
// out of sync with the actual array on partial updates.
const questionSetSchema = new Schema<IQuestionSet>(
  {
    userId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    // Optional, no default — absent means a personal saved set.
    organizationId: { type: Schema.Types.ObjectId, ref: 'Organization', required: false },
    name: { type: String, required: true, trim: true, maxlength: 100 },
    description: { type: String, trim: true, maxlength: 500 },
    questions: { type: [questionSetQuestionSchema], required: true, default: [] },
    source: { type: String, enum: ['manual', 'uploaded'], default: 'manual', required: true },
  },
  {
    timestamps: true,
    collection: 'questionsets',
  }
);

questionSetSchema.index({ userId: 1, updatedAt: -1 });
questionSetSchema.index({ userId: 1, name: 1 });
// Tenant-aware — for future organization-scoped queries only. Not unique:
// organization names are not required to be unique per organization.
questionSetSchema.index({ organizationId: 1, updatedAt: -1 });
questionSetSchema.index({ organizationId: 1, name: 1 });

export default mongoose.model<IQuestionSet>('QuestionSet', questionSetSchema);
