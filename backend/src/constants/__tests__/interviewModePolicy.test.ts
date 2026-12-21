/**
 * Phase 12A — unit tests for the centralized `InterviewModePolicy`
 * resolution. Pure function tests (no mongoose/AI), matching this repo's
 * established convention.
 */

import {
  deriveInterviewBusinessMode,
  resolveInterviewModePolicy,
  resolveInterviewPersonality,
  DEFAULT_INTERVIEW_PERSONALITY,
  INTERVIEW_PERSONALITY_VALUES,
} from '../interviewModePolicy';
import { deriveHumanizerMode } from '../conversationHumanizer';
import { InterviewPurpose } from '../interview';

describe('deriveInterviewBusinessMode', () => {
  it('maps a hiring-assessment interview to employer', () => {
    expect(deriveInterviewBusinessMode({ purpose: InterviewPurpose.HIRING_ASSESSMENT })).toBe('employer');
  });

  it('maps an organization-scoped interview to institute regardless of interviewMode', () => {
    expect(deriveInterviewBusinessMode({ organizationId: 'org-1' })).toBe('institute');
  });

  it('defaults to practice for a plain personal/B2C interview', () => {
    expect(deriveInterviewBusinessMode({})).toBe('practice');
    expect(deriveInterviewBusinessMode({ purpose: InterviewPurpose.PRACTICE })).toBe('practice');
  });

  it('employer (purpose) wins even if organizationId is also set (an employer interview is always org-scoped)', () => {
    expect(deriveInterviewBusinessMode({ purpose: InterviewPurpose.HIRING_ASSESSMENT, organizationId: 'org-1' })).toBe('employer');
  });
});

describe('the institute-vs-uploaded conflation fix (Phase 12A)', () => {
  it('an institute-assigned, uploaded-mode interview (organizationId AND interviewMode: "uploaded" both set — createInstituteUploadedInterview\'s real shape) resolves to "institute" for the business mode, never losing the org signal to the content-source flag', () => {
    const instituteUploadedInterview = { organizationId: 'org-1', interviewMode: 'uploaded' as const };
    expect(deriveInterviewBusinessMode(instituteUploadedInterview)).toBe('institute');
    // deriveHumanizerMode (Phase 12A's own fixed ordering) agrees.
    expect(deriveHumanizerMode(instituteUploadedInterview)).toBe('institute');
  });

  it('a personal (non-org) uploaded-question-set interview still resolves to "uploaded" for the humanizer mode — the fix never touches this case', () => {
    expect(deriveHumanizerMode({ interviewMode: 'uploaded' })).toBe('uploaded');
  });

  it('a personal uploaded-question-set interview\'s BUSINESS mode is still "practice" (content-source is orthogonal to business context)', () => {
    expect(deriveInterviewBusinessMode({ interviewMode: 'uploaded' } as any)).toBe('practice');
  });
});

describe('resolveInterviewPersonality', () => {
  it('defaults to PROFESSIONAL for a legacy interview with no personality field', () => {
    expect(resolveInterviewPersonality({})).toBe('PROFESSIONAL');
    expect(resolveInterviewPersonality(undefined)).toBe('PROFESSIONAL');
    expect(resolveInterviewPersonality(null)).toBe('PROFESSIONAL');
  });

  it('returns the explicitly-set personality unchanged', () => {
    expect(resolveInterviewPersonality({ personality: 'FRIENDLY' })).toBe('FRIENDLY');
    expect(resolveInterviewPersonality({ personality: 'CHALLENGING' })).toBe('CHALLENGING');
  });

  it('DEFAULT_INTERVIEW_PERSONALITY is PROFESSIONAL and is a member of INTERVIEW_PERSONALITY_VALUES', () => {
    expect(DEFAULT_INTERVIEW_PERSONALITY).toBe('PROFESSIONAL');
    expect(INTERVIEW_PERSONALITY_VALUES).toContain(DEFAULT_INTERVIEW_PERSONALITY);
  });
});

describe('resolveInterviewModePolicy', () => {
  it('practice: relaxed neutrality, humanizerMode "practice", all personalities listed', () => {
    const policy = resolveInterviewModePolicy({});
    expect(policy.mode).toBe('practice');
    expect(policy.humanizerMode).toBe('practice');
    expect(policy.interviewerNeutrality).toBe('relaxed');
    expect(policy.usesEmployerClosing).toBe(false);
    expect(policy.personalityAllowed).toEqual(expect.arrayContaining(['PROFESSIONAL', 'FRIENDLY', 'CHALLENGING']));
  });

  it('institute (organizationId set, any interviewMode): relaxed neutrality, humanizerMode "institute"', () => {
    const policy = resolveInterviewModePolicy({ organizationId: 'org-1', interviewMode: 'uploaded' });
    expect(policy.mode).toBe('institute');
    expect(policy.humanizerMode).toBe('institute');
    expect(policy.interviewerNeutrality).toBe('relaxed');
    expect(policy.usesEmployerClosing).toBe(false);
  });

  it('employer: strict neutrality, humanizerMode "employer", usesEmployerClosing true', () => {
    const policy = resolveInterviewModePolicy({ purpose: InterviewPurpose.HIRING_ASSESSMENT });
    expect(policy.mode).toBe('employer');
    expect(policy.humanizerMode).toBe('employer');
    expect(policy.interviewerNeutrality).toBe('strict');
    expect(policy.usesEmployerClosing).toBe(true);
  });

  it('personalityAllowed is identical across every mode today (documented: real safety lives in interviewerNeutrality + phraseLibrary.allowedModes, not selection-time exclusion)', () => {
    const practice = resolveInterviewModePolicy({});
    const institute = resolveInterviewModePolicy({ organizationId: 'org-1' });
    const employer = resolveInterviewModePolicy({ purpose: InterviewPurpose.HIRING_ASSESSMENT });
    expect(practice.personalityAllowed).toEqual(institute.personalityAllowed);
    expect(institute.personalityAllowed).toEqual(employer.personalityAllowed);
  });
});
