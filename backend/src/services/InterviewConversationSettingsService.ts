import { Types } from 'mongoose';
import { InterviewPurpose } from '../constants/interview';
import {
  InterviewConversationSettings,
  normalizeConversationPolicy,
  resolveConversationSettings,
} from '../constants/interviewConversation';
import InstituteStudentInterviewAssignment from '../models/InstituteStudentInterviewAssignment.model';
import InstituteInterviewTemplate from '../models/InstituteInterviewTemplate.model';
import Interview from '../models/interview.model';
import { logWarn } from '../middleware/logger';

interface InterviewLike {
  _id: Types.ObjectId | string;
  organizationId?: Types.ObjectId | string | null;
  purpose?: InterviewPurpose;
}

/**
 * Interview Experience 2.0 — resolves `conversationSettings` for one interview
 * (contract §1). Practice interviews need no lookup; an institute interview
 * reads the policy of the template behind its assignment. Never throws: a
 * lookup failure falls back to the platform defaults (logged), so the
 * interview page can always load.
 */
export async function getConversationSettingsForInterview(interview: InterviewLike): Promise<InterviewConversationSettings> {
  if (interview.purpose === InterviewPurpose.HIRING_ASSESSMENT) {
    return resolveConversationSettings({ kind: 'employer' });
  }
  if (!interview.organizationId) {
    return resolveConversationSettings({ kind: 'practice' });
  }

  try {
    const assignment = await InstituteStudentInterviewAssignment.findOne({
      organizationId: interview.organizationId,
      interviewId: interview._id,
    })
      .select('templateId')
      .lean();
    if (!assignment) return resolveConversationSettings({ kind: 'institute' });

    const template = await InstituteInterviewTemplate.findOne({
      _id: assignment.templateId,
      organizationId: interview.organizationId,
    })
      .select('conversationPolicy')
      .lean();
    return resolveConversationSettings({ kind: 'institute', policy: normalizeConversationPolicy(template?.conversationPolicy) });
  } catch (error) {
    logWarn('[InterviewConversationSettings] Policy lookup failed; using platform defaults', {
      interviewId: String(interview._id),
      error: error instanceof Error ? error.message : String(error),
    });
    return resolveConversationSettings({ kind: 'institute' });
  }
}

/** For an interview the caller already proved they own; undefined if it no longer exists. */
export async function getConversationSettingsForOwnedInterview(
  interviewId: string,
  userId: string
): Promise<InterviewConversationSettings | undefined> {
  if (!Types.ObjectId.isValid(interviewId) || !Types.ObjectId.isValid(userId)) return undefined;
  const interview = await Interview.findOne({ _id: interviewId, userId }).select('_id organizationId purpose').lean();
  return interview ? getConversationSettingsForInterview(interview) : undefined;
}
