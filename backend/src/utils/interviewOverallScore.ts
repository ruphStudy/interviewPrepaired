/**
 * QA-BL-076: the overall score of a completed interview, independent of whether its report was ever opened.
 *
 * `finalReport` is generated lazily on the first report view (InterviewService.getInterviewReport), and the report's
 * overall score is by definition the deterministic mean of the per-question evaluation scores (rounded to one
 * decimal; the report view rewrites a stored value that disagrees). Placement readiness, trainer batch analytics and
 * trainer/student report lists used to read only `finalReport.overallScore`, so a completed, evaluated interview was
 * ignored until somebody opened its report. They now use this one definition:
 *   - at least one evaluated question  -> the rounded mean of the question evaluation scores (same as the report);
 *   - otherwise                         -> the stored finalReport.overallScore, if any (legacy rows);
 *   - otherwise                         -> undefined (not scored yet).
 *
 * Query projections must include `questions.evaluation.overallScore` (or `questions.evaluation`) and
 * `finalReport.overallScore` — see INTERVIEW_OVERALL_SCORE_FIELDS.
 */
export const INTERVIEW_OVERALL_SCORE_FIELDS = 'questions.evaluation.overallScore finalReport.overallScore evaluationHold.status';

interface ScorableInterview {
  questions?: Array<{ evaluation?: { overallScore?: number | null } | null } | null> | null;
  finalReport?: { overallScore?: number | null } | null;
  evaluationHold?: { status?: string | null } | null;
}

export function interviewOverallScore(interview: ScorableInterview | null | undefined): number | undefined {
  if (!interview) return undefined;
  // QA-BL-130: while evaluation is held (organization suspended/archived) a score from the answers evaluated so far
  // would be a partial result — the interview is "not scored yet" until the held work is released.
  const holdStatus = interview.evaluationHold?.status;
  if ((holdStatus === 'held' || holdStatus === 'releasing') && !interview.finalReport) return undefined;
  const scores = (interview.questions ?? [])
    .map((q) => q?.evaluation?.overallScore)
    .filter((s): s is number => typeof s === 'number' && Number.isFinite(s));
  if (scores.length > 0) {
    return Math.round((scores.reduce((sum, s) => sum + s, 0) / scores.length) * 10) / 10;
  }
  const stored = interview.finalReport?.overallScore;
  return typeof stored === 'number' && Number.isFinite(stored) ? stored : undefined;
}
