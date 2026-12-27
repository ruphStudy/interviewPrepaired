import React, { useCallback, useEffect, useState } from 'react';
import { useParams, useNavigate, Link } from 'react-router-dom';
import AuthenticatedLayout from '../../components/AuthenticatedLayout';
import { useOrganization } from '../../contexts/OrganizationContext';
import { useRouteOrganization } from '../../hooks/useRouteOrganization';
import employerApi, {
  EmployerJob,
  EmployerJobStatus,
  EmployerJobStatusHistoryRow,
  HiringTeamMember,
  AvailableMember,
  EmployerJobHiringTeamRole,
  JobDescriptionSource,
  JobIntelligenceSnapshotRecord,
  JobIntelligenceReadiness,
  EmployerJobApplication,
  EmployerJobApplicationStatus,
  EmployerCandidate,
  JobRanking,
  JobRankingFilters,
  JobCandidateComparison,
  JobCandidateComparisonFilters,
  JobHiringPipeline,
  JobPipelineAnalytics,
  JobCollaborationAnalytics,
  JobShortlistRow,
  EMPLOYER_JOB_WORKPLACE_TYPES,
  EMPLOYER_JOB_EMPLOYMENT_TYPES,
  EMPLOYER_JOB_STATUS_TRANSITIONS,
  EMPLOYER_JOB_APPLICATION_STATUS_TRANSITIONS,
  EMPLOYER_JOB_HIRING_TEAM_ROLES,
  EmployerHiringWorkflowRule,
  EmployerHiringWorkflowRuleInput,
  EmployerHiringWorkflowTrigger,
  EmployerHiringWorkflowConditionField,
  EmployerHiringWorkflowConditionOperator,
  EmployerHiringWorkflowActionType,
  BulkCreateInterviewInvitationsResult,
} from '../../api/employerApi';
import { EMPTY_JOB_FORM, JobFormState, jobFormToUpdatePayload, jobToFormState } from './jobFormUtils';
import {
  AlertCircle,
  Loader2,
  ChevronLeft,
  Pencil,
  CheckCircle2,
  ChevronRight,
  History as HistoryIcon,
  Users,
  Plus,
  Trash2,
  FileText,
  ShieldCheck,
  Briefcase,
  X,
  ListOrdered,
  Star,
  Scale,
  ChevronDown,
  ChevronUp,
  LayoutGrid,
  BarChart3,
  Activity,
  Send,
} from 'lucide-react';
import { isOrganizationReadOnly, organizationReadOnlyLabel } from '../../utils/organizationReadOnly';

const APPLICATIONS_PAGE_LIMIT = 20;

const APPLICATION_STATUS_LABELS: Record<string, string> = {
  applied: 'Applied',
  screening: 'Screening',
  shortlisted: 'Shortlisted',
  interview: 'Interview',
  offer: 'Offer',
  hired: 'Hired',
  rejected: 'Rejected',
  withdrawn: 'Withdrawn',
  archived: 'Archived',
};

const APPLICATION_STATUS_BADGE: Record<string, string> = {
  applied: 'badge-info',
  screening: 'badge-info',
  shortlisted: 'badge-warning',
  interview: 'badge-warning',
  offer: 'badge-success',
  hired: 'badge-success',
  rejected: 'badge-neutral',
  withdrawn: 'badge-neutral',
  archived: 'badge-neutral',
};

const HISTORY_PAGE_LIMIT = 20;

const RECOMMENDATION_LABELS: Record<string, string> = {
  strong_match: 'Strong Match',
  match: 'Match',
  borderline: 'Borderline',
  weak_match: 'Weak Match',
};

const RECOMMENDATION_BADGE: Record<string, string> = {
  strong_match: 'badge-success',
  match: 'badge-info',
  borderline: 'badge-warning',
  weak_match: 'badge-neutral',
};

const UNRANKED_REASON_LABELS: Record<string, string> = {
  screening_required: 'Run screening',
  explainable_score_required: 'Calculate explainable score',
};

const APPLICATION_STATUS_OPTIONS: EmployerJobApplicationStatus[] = [
  'applied',
  'screening',
  'shortlisted',
  'interview',
  'offer',
  'hired',
  'rejected',
  'withdrawn',
  'archived',
];

const hiringTeamRoleLabel = (role: EmployerJobHiringTeamRole) =>
  EMPLOYER_JOB_HIRING_TEAM_ROLES.find((r) => r.value === role)?.label || role;

const JD_SOURCE_TYPE_LABELS: Record<string, string> = { pasted: 'Pasted', manual: 'Manually written' };

const truncate = (text: string, max: number) => (text.length > max ? `${text.slice(0, max).trimEnd()}…` : text);

const STATUS_LABELS: Record<EmployerJobStatus, string> = {
  draft: 'Draft',
  open: 'Open',
  paused: 'Paused',
  closed: 'Closed',
  archived: 'Archived',
};

/**
 * Purely a presentational mapping of the backend's own DB-derived readiness
 * booleans (never an independent client-side guess) into the four compact
 * states this page shows: Not started / In progress / Ready to finalize /
 * Finalized (vN).
 */
function getIntelligenceStatus(
  readiness: JobIntelligenceReadiness | null,
  snapshot: JobIntelligenceSnapshotRecord | null
): { label: string; badge: string } | null {
  if (!readiness) return null;
  if (readiness.finalized && snapshot) {
    return { label: `Finalized (v${snapshot.jdVersion})`, badge: 'badge-success' };
  }
  if (!readiness.jdExists) {
    return { label: 'Not started', badge: 'badge-neutral' };
  }
  if (readiness.analysisCompleted && readiness.skillsCompleted && readiness.competenciesCompleted) {
    return { label: 'Ready to finalize', badge: 'badge-info' };
  }
  return { label: 'In progress', badge: 'badge-warning' };
}

const STATUS_BADGE: Record<EmployerJobStatus, string> = {
  draft: 'badge-neutral',
  open: 'badge-success',
  paused: 'badge-warning',
  closed: 'badge-info',
  archived: 'badge-neutral',
};

/** Requires confirmation — these are hard to casually undo (closing ends the hiring cycle; archiving is terminal). */
const CONFIRM_REQUIRED_STATUSES: EmployerJobStatus[] = ['closed', 'archived'];

/** Label for the button that transitions TO `targetStatus` — "open" reads as "Reopen" only when coming from paused. */
function actionLabel(currentStatus: EmployerJobStatus, targetStatus: EmployerJobStatus): string {
  if (targetStatus === 'open') return currentStatus === 'paused' || currentStatus === 'closed' ? 'Reopen' : 'Open';
  if (targetStatus === 'paused') return 'Pause';
  if (targetStatus === 'closed') return 'Close';
  if (targetStatus === 'archived') return 'Archive';
  return STATUS_LABELS[targetStatus];
}

const workplaceLabel = (value?: string) => EMPLOYER_JOB_WORKPLACE_TYPES.find((w) => w.value === value)?.label || value;
const employmentLabel = (value?: string) => EMPLOYER_JOB_EMPLOYMENT_TYPES.find((e) => e.value === value)?.label || value;
const formatDate = (value?: string) => (value ? new Date(value).toLocaleDateString() : '—');
const formatDateTime = (value: string) => new Date(value).toLocaleString();
const formatSalary = (job: EmployerJob) => {
  if (job.salaryMin === undefined && job.salaryMax === undefined) return '—';
  const currency = job.salaryCurrency ? `${job.salaryCurrency} ` : '';
  if (job.salaryMin !== undefined && job.salaryMax !== undefined) return `${currency}${job.salaryMin} – ${job.salaryMax}`;
  return `${currency}${job.salaryMin ?? job.salaryMax}`;
};

/**
 * Job detail (16B). Readable with only ORGANIZATION_VIEW — editing and
 * status actions require INTERVIEWS_MANAGE on a non-archived organization.
 * Status only ever changes through the dedicated status endpoint; the
 * backend remains the sole authority on which transitions are valid (this
 * page's button set is a UI convenience mirroring the same transition map,
 * never trusted as the actual gate).
 */
const EmployerJobDetailPage: React.FC = () => {
  const { organizationId, jobId } = useParams<{ organizationId: string; jobId: string }>();
  const navigate = useNavigate();
  const {
    activeOrganization,
    error: contextError,
    hasPermission,
  } = useOrganization();

  const [job, setJob] = useState<EmployerJob | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [isEditing, setIsEditing] = useState(false);
  const [form, setForm] = useState<JobFormState>(EMPTY_JOB_FORM);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);

  const [statusActionPending, setStatusActionPending] = useState<EmployerJobStatus | null>(null);
  const [statusError, setStatusError] = useState<string | null>(null);
  const [statusSuccess, setStatusSuccess] = useState<string | null>(null);

  const [history, setHistory] = useState<EmployerJobStatusHistoryRow[]>([]);
  const [historyPage, setHistoryPage] = useState(1);
  const [historyTotalPages, setHistoryTotalPages] = useState(1);
  const [historyLoading, setHistoryLoading] = useState(true);
  const [historyError, setHistoryError] = useState<string | null>(null);

  const [hiringTeam, setHiringTeam] = useState<HiringTeamMember[]>([]);
  const [hiringTeamLoading, setHiringTeamLoading] = useState(true);
  const [hiringTeamError, setHiringTeamError] = useState<string | null>(null);
  const [teamActionError, setTeamActionError] = useState<string | null>(null);

  const [availableMembers, setAvailableMembers] = useState<AvailableMember[]>([]);
  const [showAddMember, setShowAddMember] = useState(false);
  const [addMembershipId, setAddMembershipId] = useState('');
  const [addRole, setAddRole] = useState<EmployerJobHiringTeamRole>('recruiter');
  const [addSubmitting, setAddSubmitting] = useState(false);
  const [addError, setAddError] = useState<string | null>(null);

  const [roleUpdatingId, setRoleUpdatingId] = useState<string | null>(null);
  const [removingId, setRemovingId] = useState<string | null>(null);

  const [jdCurrent, setJdCurrent] = useState<JobDescriptionSource | null>(null);
  const [jdLoading, setJdLoading] = useState(true);
  const [jdError, setJdError] = useState<string | null>(null);

  const [intelligenceSnapshot, setIntelligenceSnapshot] = useState<JobIntelligenceSnapshotRecord | null>(null);
  const [intelligenceReadiness, setIntelligenceReadiness] = useState<JobIntelligenceReadiness | null>(null);
  const [intelligenceLoading, setIntelligenceLoading] = useState(true);

  const [applications, setApplications] = useState<EmployerJobApplication[]>([]);
  const [applicationsPage, setApplicationsPage] = useState(1);
  const [applicationsTotal, setApplicationsTotal] = useState(0);
  const [applicationsLoading, setApplicationsLoading] = useState(true);
  const [applicationsError, setApplicationsError] = useState<string | null>(null);

  // Bulk assessment assignment (smallest safe addition — reuses the
  // existing employerApi.bulkCreateInterviewInvitations, which itself just
  // loops the same single-create precondition/logic used elsewhere on this
  // page). Only SHORTLISTED applications are selectable, matching the
  // single-invite precondition exactly.
  const [selectedApplicationIds, setSelectedApplicationIds] = useState<Set<string>>(new Set());
  const [bulkInviteSubmitting, setBulkInviteSubmitting] = useState(false);
  const [bulkInviteResult, setBulkInviteResult] = useState<BulkCreateInterviewInvitationsResult | null>(null);
  const [bulkInviteError, setBulkInviteError] = useState<string | null>(null);

  const [ranking, setRanking] = useState<JobRanking | null>(null);
  const [rankingLoading, setRankingLoading] = useState(true);
  const [rankingError, setRankingError] = useState<string | null>(null);
  const [rankingStatusInput, setRankingStatusInput] = useState<EmployerJobApplicationStatus | ''>('');
  const [rankingMinScoreInput, setRankingMinScoreInput] = useState('');
  const [rankingSearchInput, setRankingSearchInput] = useState('');
  const [appliedRankingFilters, setAppliedRankingFilters] = useState<JobRankingFilters>({});

  const [comparison, setComparison] = useState<JobCandidateComparison | null>(null);
  const [comparisonLoading, setComparisonLoading] = useState(true);
  const [comparisonError, setComparisonError] = useState<string | null>(null);
  const [comparisonStatusInput, setComparisonStatusInput] = useState<EmployerJobApplicationStatus | ''>('');
  const [comparisonMinScoreInput, setComparisonMinScoreInput] = useState('');
  const [comparisonSearchInput, setComparisonSearchInput] = useState('');
  const [appliedComparisonFilters, setAppliedComparisonFilters] = useState<JobCandidateComparisonFilters>({});
  const [expandedComparisonRow, setExpandedComparisonRow] = useState<string | null>(null);

  const [pipeline, setPipeline] = useState<JobHiringPipeline | null>(null);
  const [pipelineLoading, setPipelineLoading] = useState(true);
  const [pipelineError, setPipelineError] = useState<string | null>(null);
  const [pipelineSearchInput, setPipelineSearchInput] = useState('');
  const [pipelineFinalizedOnly, setPipelineFinalizedOnly] = useState(false);
  const [movingApplicationId, setMovingApplicationId] = useState<string | null>(null);
  const [moveStageError, setMoveStageError] = useState<string | null>(null);

  const [pipelineAnalytics, setPipelineAnalytics] = useState<JobPipelineAnalytics | null>(null);
  const [pipelineAnalyticsLoading, setPipelineAnalyticsLoading] = useState(true);
  const [pipelineAnalyticsError, setPipelineAnalyticsError] = useState<string | null>(null);

  const [collaborationAnalytics, setCollaborationAnalytics] = useState<JobCollaborationAnalytics | null>(null);
  const [collaborationAnalyticsLoading, setCollaborationAnalyticsLoading] = useState(true);
  const [collaborationAnalyticsError, setCollaborationAnalyticsError] = useState<string | null>(null);

  const [shortlistingApplicationId, setShortlistingApplicationId] = useState<string | null>(null);
  const [shortlistActionError, setShortlistActionError] = useState<string | null>(null);

  const [jobShortlist, setJobShortlist] = useState<JobShortlistRow[]>([]);
  const [jobShortlistLoading, setJobShortlistLoading] = useState(true);
  const [jobShortlistError, setJobShortlistError] = useState<string | null>(null);

  const [workflowRules, setWorkflowRules] = useState<EmployerHiringWorkflowRule[]>([]);
  const [workflowRulesLoading, setWorkflowRulesLoading] = useState(true);
  const [workflowRulesError, setWorkflowRulesError] = useState<string | null>(null);
  const [showWorkflowForm, setShowWorkflowForm] = useState(false);
  const [editingWorkflowRuleId, setEditingWorkflowRuleId] = useState<string | null>(null);
  const [workflowName, setWorkflowName] = useState('');
  const [workflowTrigger, setWorkflowTrigger] = useState<EmployerHiringWorkflowTrigger>('report_ready');
  const [workflowConditions, setWorkflowConditions] = useState<
    Array<{ field: EmployerHiringWorkflowConditionField; operator: EmployerHiringWorkflowConditionOperator; value: string }>
  >([]);
  const [workflowActions, setWorkflowActions] = useState<
    Array<{ type: EmployerHiringWorkflowActionType; noteText?: string; pipelineStatus?: string }>
  >([]);
  const [savingWorkflowRule, setSavingWorkflowRule] = useState(false);
  const [saveWorkflowRuleError, setSaveWorkflowRuleError] = useState<string | null>(null);
  const [archivingWorkflowRuleId, setArchivingWorkflowRuleId] = useState<string | null>(null);

  const [showAddCandidate, setShowAddCandidate] = useState(false);
  const [candidateSearch, setCandidateSearch] = useState('');
  const [candidateSearchResults, setCandidateSearchResults] = useState<EmployerCandidate[]>([]);
  const [candidateSearchLoading, setCandidateSearchLoading] = useState(false);
  const [candidateSearchError, setCandidateSearchError] = useState<string | null>(null);
  const [addingCandidateId, setAddingCandidateId] = useState<string | null>(null);
  const [addCandidateError, setAddCandidateError] = useState<string | null>(null);

  // QA-BL-167: one shared rule for "is the URL organization active, loading or unavailable".
  const { isSyncing, isLoading: isOrganizationLoading, isUnavailable: isOrganizationUnavailable } = useRouteOrganization(organizationId);
  const canView = hasPermission('organization:view');
  const canViewCandidates = hasPermission('candidates:view');
  // QA-BL-360: collaboration analytics require analytics:view (a plain member gets 403): neither fetch nor show them.
  const canViewAnalytics = hasPermission('analytics:view');
  const canManage = hasPermission('interviews:manage') && !isOrganizationReadOnly(activeOrganization?.status);
  // QA-BL-139 item 8 / QA-BL-136 (QA-6B): the backend refuses creating or editing workflow rules on a closed
  // (409 JOB_CLOSED) or archived (409 JOB_ARCHIVED) job; archiving a rule stays allowed, so only Create/Edit are hidden.
  const workflowRulesEditable = job?.status !== 'closed' && job?.status !== 'archived';

  const fetchJob = useCallback(async () => {
    if (!organizationId || !jobId) return;
    setLoading(true);
    setLoadError(null);
    try {
      const response = await employerApi.getJob(organizationId, jobId);
      setJob(response.data.job);
      setForm(jobToFormState(response.data.job));
    } catch (err: any) {
      setLoadError(err.message || 'Failed to load job');
    } finally {
      setLoading(false);
    }
  }, [organizationId, jobId]);

  const fetchHistory = useCallback(async () => {
    if (!organizationId || !jobId) return;
    setHistoryLoading(true);
    setHistoryError(null);
    try {
      const response = await employerApi.getJobStatusHistory(organizationId, jobId, { page: historyPage, limit: HISTORY_PAGE_LIMIT });
      setHistory(response.data.history);
      setHistoryTotalPages(Math.max(1, response.data.pagination.pages));
    } catch (err: any) {
      setHistoryError(err.message || 'Failed to load status history');
    } finally {
      setHistoryLoading(false);
    }
  }, [organizationId, jobId, historyPage]);

  useEffect(() => {
    if (!isSyncing && activeOrganization?.type === 'company' && canView) {
      fetchJob();
    }
  }, [isSyncing, activeOrganization, canView, fetchJob]);

  useEffect(() => {
    if (!isSyncing && activeOrganization?.type === 'company' && canView) {
      fetchHistory();
    }
  }, [isSyncing, activeOrganization, canView, fetchHistory]);

  const fetchHiringTeam = useCallback(async () => {
    if (!organizationId || !jobId) return;
    setHiringTeamLoading(true);
    setHiringTeamError(null);
    try {
      const response = await employerApi.getHiringTeam(organizationId, jobId);
      setHiringTeam(response.data.hiringTeam);
    } catch (err: any) {
      setHiringTeamError(err.message || 'Failed to load hiring team');
    } finally {
      setHiringTeamLoading(false);
    }
  }, [organizationId, jobId]);

  useEffect(() => {
    if (!isSyncing && activeOrganization?.type === 'company' && canView) {
      fetchHiringTeam();
    }
  }, [isSyncing, activeOrganization, canView, fetchHiringTeam]);

  const fetchJobDescription = useCallback(async () => {
    if (!organizationId || !jobId) return;
    setJdLoading(true);
    setJdError(null);
    try {
      const response = await employerApi.getJobDescriptionSources(organizationId, jobId);
      setJdCurrent(response.data.current);
    } catch (err: any) {
      setJdError(err.message || 'Failed to load job description');
    } finally {
      setJdLoading(false);
    }
  }, [organizationId, jobId]);

  useEffect(() => {
    if (!isSyncing && activeOrganization?.type === 'company' && canView) {
      fetchJobDescription();
    }
  }, [isSyncing, activeOrganization, canView, fetchJobDescription]);

  /** Uses the SAME DB-derived readiness the JD page shows — never a client-side guess. */
  const fetchIntelligenceStatus = useCallback(async () => {
    if (!organizationId || !jobId) return;
    setIntelligenceLoading(true);
    try {
      const response = await employerApi.getCurrentJobIntelligence(organizationId, jobId);
      setIntelligenceSnapshot(response.data.snapshot);
      setIntelligenceReadiness(response.data.readiness);
    } catch {
      // Non-fatal for the job detail page — the compact status line just won't render.
    } finally {
      setIntelligenceLoading(false);
    }
  }, [organizationId, jobId]);

  useEffect(() => {
    if (!isSyncing && activeOrganization?.type === 'company' && canView) {
      fetchIntelligenceStatus();
    }
  }, [isSyncing, activeOrganization, canView, fetchIntelligenceStatus]);

  const fetchApplications = useCallback(async () => {
    if (!organizationId || !jobId) return;
    setApplicationsLoading(true);
    setApplicationsError(null);
    try {
      const response = await employerApi.listApplications(organizationId, { jobId, page: applicationsPage, limit: APPLICATIONS_PAGE_LIMIT });
      setApplications(response.data.applications);
      setApplicationsTotal(response.data.pagination.total);
      // A fresh page of rows invalidates any prior cross-page selection.
      setSelectedApplicationIds(new Set());
    } catch (err: any) {
      setApplicationsError(err.message || 'Failed to load applications');
    } finally {
      setApplicationsLoading(false);
    }
  }, [organizationId, jobId, applicationsPage]);

  useEffect(() => {
    if (!isSyncing && activeOrganization?.type === 'company' && canView && canViewCandidates) {
      fetchApplications();
    }
  }, [isSyncing, activeOrganization, canView, canViewCandidates, fetchApplications]);

  const fetchRanking = useCallback(async () => {
    if (!organizationId || !jobId) return;
    setRankingLoading(true);
    setRankingError(null);
    try {
      const response = await employerApi.getEmployerJobRanking(organizationId, jobId, appliedRankingFilters);
      setRanking(response.data);
    } catch (err: any) {
      setRankingError(err.message || 'Failed to load candidate ranking');
    } finally {
      setRankingLoading(false);
    }
  }, [organizationId, jobId, appliedRankingFilters]);

  useEffect(() => {
    if (!isSyncing && activeOrganization?.type === 'company' && canView && canViewCandidates) {
      fetchRanking();
    }
  }, [isSyncing, activeOrganization, canView, canViewCandidates, fetchRanking]);

  const handleApplyRankingFilters = (e: React.FormEvent) => {
    e.preventDefault();
    setAppliedRankingFilters({
      status: rankingStatusInput || undefined,
      minScore: rankingMinScoreInput ? Number(rankingMinScoreInput) : undefined,
      search: rankingSearchInput || undefined,
    });
  };

  const handleClearRankingFilters = () => {
    setRankingStatusInput('');
    setRankingMinScoreInput('');
    setRankingSearchInput('');
    setAppliedRankingFilters({});
  };

  const fetchComparison = useCallback(async () => {
    if (!organizationId || !jobId) return;
    setComparisonLoading(true);
    setComparisonError(null);
    try {
      const response = await employerApi.getEmployerJobCandidateComparison(organizationId, jobId, appliedComparisonFilters);
      setComparison(response.data);
    } catch (err: any) {
      setComparisonError(err.message || 'Failed to load candidate comparison');
    } finally {
      setComparisonLoading(false);
    }
  }, [organizationId, jobId, appliedComparisonFilters]);

  useEffect(() => {
    if (!isSyncing && activeOrganization?.type === 'company' && canView && canViewCandidates) {
      fetchComparison();
    }
  }, [isSyncing, activeOrganization, canView, canViewCandidates, fetchComparison]);

  const handleApplyComparisonFilters = (e: React.FormEvent) => {
    e.preventDefault();
    setAppliedComparisonFilters({
      status: comparisonStatusInput || undefined,
      minOverallScore: comparisonMinScoreInput ? Number(comparisonMinScoreInput) : undefined,
      search: comparisonSearchInput || undefined,
    });
  };

  const handleClearComparisonFilters = () => {
    setComparisonStatusInput('');
    setComparisonMinScoreInput('');
    setComparisonSearchInput('');
    setAppliedComparisonFilters({});
  };

  const fetchPipeline = useCallback(async () => {
    if (!organizationId || !jobId) return;
    setPipelineLoading(true);
    setPipelineError(null);
    try {
      const response = await employerApi.getEmployerJobHiringPipeline(organizationId, jobId);
      setPipeline(response.data);
    } catch (err: any) {
      setPipelineError(err.message || 'Failed to load hiring pipeline');
    } finally {
      setPipelineLoading(false);
    }
  }, [organizationId, jobId]);

  useEffect(() => {
    if (!isSyncing && activeOrganization?.type === 'company' && canView && canViewCandidates) {
      fetchPipeline();
    }
  }, [isSyncing, activeOrganization, canView, canViewCandidates, fetchPipeline]);

  const HIGH_IMPACT_STAGE_STATUSES = new Set<EmployerJobApplicationStatus>(['hired', 'rejected', 'withdrawn'] as EmployerJobApplicationStatus[]);

  const handleMoveStage = async (applicationId: string, candidateName: string, targetStatus: EmployerJobApplicationStatus) => {
    if (!organizationId) return;
    if (
      HIGH_IMPACT_STAGE_STATUSES.has(targetStatus) &&
      !window.confirm(`Move ${candidateName} to "${APPLICATION_STATUS_LABELS[targetStatus]}"? This may be a terminal stage.`)
    ) {
      return;
    }
    setMovingApplicationId(applicationId);
    setMoveStageError(null);
    try {
      await employerApi.moveApplicationPipelineStage(organizationId, applicationId, targetStatus);
      await fetchPipeline();
    } catch (err: any) {
      setMoveStageError(err.message || 'Failed to update pipeline stage');
    } finally {
      setMovingApplicationId(null);
    }
  };

  const pipelineMatchesFilters = (row: { candidate: { firstName: string; lastName: string }; assessment: { finalized: boolean } }) => {
    if (pipelineFinalizedOnly && !row.assessment.finalized) return false;
    if (pipelineSearchInput.trim()) {
      const needle = pipelineSearchInput.trim().toLowerCase();
      const name = `${row.candidate.firstName} ${row.candidate.lastName}`.toLowerCase();
      if (!name.includes(needle)) return false;
    }
    return true;
  };

  const fetchPipelineAnalytics = useCallback(async () => {
    if (!organizationId || !jobId) return;
    setPipelineAnalyticsLoading(true);
    setPipelineAnalyticsError(null);
    try {
      const response = await employerApi.getEmployerJobPipelineAnalytics(organizationId, jobId);
      setPipelineAnalytics(response.data);
    } catch (err: any) {
      setPipelineAnalyticsError(err.message || 'Failed to load pipeline analytics');
    } finally {
      setPipelineAnalyticsLoading(false);
    }
  }, [organizationId, jobId]);

  useEffect(() => {
    if (!isSyncing && activeOrganization?.type === 'company' && canView) {
      fetchPipelineAnalytics();
    }
  }, [isSyncing, activeOrganization, canView, fetchPipelineAnalytics]);

  const fetchCollaborationAnalytics = useCallback(async () => {
    if (!organizationId || !jobId) return;
    setCollaborationAnalyticsLoading(true);
    setCollaborationAnalyticsError(null);
    try {
      const response = await employerApi.getEmployerJobCollaborationAnalytics(organizationId, jobId);
      setCollaborationAnalytics(response.data);
    } catch (err: any) {
      setCollaborationAnalyticsError(err.message || 'Failed to load collaboration analytics');
    } finally {
      setCollaborationAnalyticsLoading(false);
    }
  }, [organizationId, jobId]);

  useEffect(() => {
    if (!isSyncing && activeOrganization?.type === 'company' && canView && canViewAnalytics) {
      fetchCollaborationAnalytics();
    }
  }, [isSyncing, activeOrganization, canView, canViewAnalytics, fetchCollaborationAnalytics]);

  const fetchJobShortlist = useCallback(async () => {
    if (!organizationId || !jobId) return;
    setJobShortlistLoading(true);
    setJobShortlistError(null);
    try {
      const response = await employerApi.getEmployerJobShortlist(organizationId, jobId);
      setJobShortlist(response.data.shortlisted);
    } catch (err: any) {
      setJobShortlistError(err.message || 'Failed to load shortlisted candidates');
    } finally {
      setJobShortlistLoading(false);
    }
  }, [organizationId, jobId]);

  useEffect(() => {
    if (!isSyncing && activeOrganization?.type === 'company' && canView && canViewCandidates) {
      fetchJobShortlist();
    }
  }, [isSyncing, activeOrganization, canView, canViewCandidates, fetchJobShortlist]);

  const fetchWorkflowRules = useCallback(async () => {
    if (!organizationId || !jobId) return;
    setWorkflowRulesLoading(true);
    setWorkflowRulesError(null);
    try {
      const response = await employerApi.listEmployerHiringWorkflowRules(organizationId, jobId);
      setWorkflowRules(response.data.rules);
    } catch (err: any) {
      setWorkflowRulesError(err.message || 'Failed to load workflow rules');
    } finally {
      setWorkflowRulesLoading(false);
    }
  }, [organizationId, jobId]);

  useEffect(() => {
    if (!isSyncing && activeOrganization?.type === 'company' && canView) {
      fetchWorkflowRules();
    }
  }, [isSyncing, activeOrganization, canView, fetchWorkflowRules]);

  const resetWorkflowForm = () => {
    setEditingWorkflowRuleId(null);
    setWorkflowName('');
    setWorkflowTrigger('report_ready');
    setWorkflowConditions([]);
    setWorkflowActions([]);
    setSaveWorkflowRuleError(null);
  };

  const handleOpenCreateWorkflowRule = () => {
    resetWorkflowForm();
    setShowWorkflowForm(true);
  };

  const handleOpenEditWorkflowRule = (rule: EmployerHiringWorkflowRule) => {
    setEditingWorkflowRuleId(rule.id);
    setWorkflowName(rule.name);
    setWorkflowTrigger(rule.trigger);
    setWorkflowConditions(rule.conditions.map((c) => ({ field: c.field, operator: c.operator, value: c.value })));
    setWorkflowActions(rule.actions.map((a) => ({ type: a.type, noteText: a.config.noteText, pipelineStatus: a.config.pipelineStatus })));
    setSaveWorkflowRuleError(null);
    setShowWorkflowForm(true);
  };

  const handleSaveWorkflowRule = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!organizationId || !jobId) return;
    setSavingWorkflowRule(true);
    setSaveWorkflowRuleError(null);
    try {
      const input: EmployerHiringWorkflowRuleInput = {
        name: workflowName,
        trigger: workflowTrigger,
        conditions: workflowConditions,
        actions: workflowActions.map((a) => ({ type: a.type, config: { noteText: a.noteText, pipelineStatus: a.pipelineStatus } })),
      };
      if (editingWorkflowRuleId) {
        await employerApi.updateEmployerHiringWorkflowRule(organizationId, jobId, editingWorkflowRuleId, input);
      } else {
        await employerApi.createEmployerHiringWorkflowRule(organizationId, jobId, input);
      }
      setShowWorkflowForm(false);
      resetWorkflowForm();
      fetchWorkflowRules();
    } catch (err: any) {
      setSaveWorkflowRuleError(err.message || 'Failed to save workflow rule');
    } finally {
      setSavingWorkflowRule(false);
    }
  };

  const handleArchiveWorkflowRule = async (ruleId: string) => {
    if (!organizationId || !jobId) return;
    if (!window.confirm('Archive this workflow rule? It will stop running and become read-only.')) return;
    setArchivingWorkflowRuleId(ruleId);
    try {
      await employerApi.archiveEmployerHiringWorkflowRule(organizationId, jobId, ruleId);
      fetchWorkflowRules();
    } catch (err: any) {
      setWorkflowRulesError(err.message || 'Failed to archive workflow rule');
    } finally {
      setArchivingWorkflowRuleId(null);
    }
  };

  const handleShortlist = async (applicationId: string, candidateName: string) => {
    if (!organizationId) return;
    if (!window.confirm(`Shortlist ${candidateName} for this job?`)) return;
    setShortlistActionError(null);
    setShortlistingApplicationId(applicationId);
    try {
      await employerApi.shortlistApplication(organizationId, applicationId);
      // No optimistic update — refetch both the ranking table and the shortlist section from the server.
      await Promise.all([fetchRanking(), fetchJobShortlist()]);
    } catch (err: any) {
      setShortlistActionError(err.message || 'Failed to shortlist candidate');
    } finally {
      setShortlistingApplicationId(null);
    }
  };

  const applicationsTotalPages = Math.max(1, Math.ceil(applicationsTotal / APPLICATIONS_PAGE_LIMIT));
  const appliedCandidateIds = new Set(applications.map((a) => a.candidateId));

  const canAddCandidate =
    canManage && !!job && job.status !== 'archived' && job.status !== 'closed';
  const canShortlist = canManage && job?.status !== 'archived';

  // Eligibility mirrors the single-invite precondition exactly (application
  // detail page: invitations can only be created for a SHORTLISTED
  // application) — never a separate/looser rule for the bulk path.
  const shortlistedOnPage = applications.filter((a) => a.status === 'shortlisted');
  const canBulkInvite = canManage && job?.status !== 'archived';

  const toggleApplicationSelected = (applicationId: string) => {
    setSelectedApplicationIds((prev) => {
      const next = new Set(prev);
      if (next.has(applicationId)) next.delete(applicationId);
      else next.add(applicationId);
      return next;
    });
  };

  const toggleSelectAllShortlisted = () => {
    setSelectedApplicationIds((prev) => {
      const allSelected = shortlistedOnPage.length > 0 && shortlistedOnPage.every((a) => prev.has(a.id));
      if (allSelected) return new Set();
      return new Set(shortlistedOnPage.map((a) => a.id));
    });
  };

  const handleBulkInvite = async () => {
    if (!organizationId || selectedApplicationIds.size === 0) return;
    const count = selectedApplicationIds.size;
    // QA-BL-046 (QA-6B, design 13.1.5): show every recipient address back to the recruiter before anything is sent.
    const recipients = applications
      .filter((a) => selectedApplicationIds.has(a.id))
      .map((a) => `- ${a.candidate ? `${a.candidate.firstName} ${a.candidate.lastName}: ${a.candidate.email}` : 'Candidate (address on file)'}`);
    if (
      !window.confirm(
        `Send an assessment invitation to ${count} selected candidate${count === 1 ? '' : 's'}?\n\nThe links will be emailed to:\n${recipients.join('\n')}\n\nCheck these addresses are correct. Anyone who can read a mailbox can open that assessment.`
      )
    )
      return;

    setBulkInviteError(null);
    setBulkInviteResult(null);
    setBulkInviteSubmitting(true);
    try {
      const response = await employerApi.bulkCreateInterviewInvitations(organizationId, {
        applicationIds: Array.from(selectedApplicationIds),
      });
      setBulkInviteResult(response.data);
      setSelectedApplicationIds(new Set());
      // Refresh so status/derived state (e.g. any future invitation badges) reflects the just-created invitations.
      await fetchApplications();
    } catch (err: any) {
      setBulkInviteError(err.message || 'Failed to send bulk invitations');
    } finally {
      setBulkInviteSubmitting(false);
    }
  };

  const handleOpenAddCandidate = () => {
    setShowAddCandidate(true);
    setCandidateSearch('');
    setCandidateSearchResults([]);
    setCandidateSearchError(null);
    setAddCandidateError(null);
  };

  const handleSearchCandidates = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!organizationId) return;
    setCandidateSearchLoading(true);
    setCandidateSearchError(null);
    try {
      const response = await employerApi.listCandidates(organizationId, { search: candidateSearch || undefined, status: 'active', limit: 20 });
      setCandidateSearchResults(response.data.candidates);
    } catch (err: any) {
      setCandidateSearchError(err.message || 'Failed to search candidates');
    } finally {
      setCandidateSearchLoading(false);
    }
  };

  const handleAddCandidate = async (candidate: EmployerCandidate) => {
    if (!organizationId || !jobId) return;
    setAddCandidateError(null);
    setAddingCandidateId(candidate.id);
    try {
      await employerApi.createApplication(organizationId, { jobId, candidateId: candidate.id, source: 'manual' });
      setShowAddCandidate(false);
      setApplicationsPage(1);
      await fetchApplications();
    } catch (err: any) {
      setAddCandidateError(err.message || 'Failed to add candidate to this job');
    } finally {
      setAddingCandidateId(null);
    }
  };

  const handleOpenAddMember = async () => {
    if (!organizationId || !jobId) return;
    setAddError(null);
    setAddMembershipId('');
    setAddRole('recruiter');
    setShowAddMember(true);
    try {
      const response = await employerApi.getAvailableMembers(organizationId, jobId);
      setAvailableMembers(response.data.members);
    } catch (err: any) {
      setAddError(err.message || 'Failed to load available members');
    }
  };

  const handleAddMember = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!organizationId || !jobId) return;
    if (!addMembershipId) {
      setAddError('Select a member');
      return;
    }
    setAddSubmitting(true);
    setAddError(null);
    try {
      await employerApi.addHiringTeamMember(organizationId, jobId, { membershipId: addMembershipId, role: addRole });
      setShowAddMember(false);
      await fetchHiringTeam();
    } catch (err: any) {
      setAddError(err.message || 'Failed to add hiring team member');
    } finally {
      setAddSubmitting(false);
    }
  };

  const handleRoleChange = async (teamMemberId: string, role: EmployerJobHiringTeamRole) => {
    if (!organizationId || !jobId) return;
    setTeamActionError(null);
    setRoleUpdatingId(teamMemberId);
    try {
      await employerApi.updateHiringTeamMemberRole(organizationId, jobId, teamMemberId, role);
      await fetchHiringTeam();
    } catch (err: any) {
      setTeamActionError(err.message || 'Failed to update role');
    } finally {
      setRoleUpdatingId(null);
    }
  };

  const handleRemoveMember = async (row: HiringTeamMember) => {
    if (!organizationId || !jobId) return;
    if (!window.confirm(`Remove ${row.member?.name || 'this member'} from the hiring team?`)) return;
    setTeamActionError(null);
    setRemovingId(row.id);
    try {
      await employerApi.removeHiringTeamMember(organizationId, jobId, row.id);
      await fetchHiringTeam();
    } catch (err: any) {
      setTeamActionError(err.message || 'Failed to remove hiring team member');
    } finally {
      setRemovingId(null);
    }
  };

  const field = <K extends keyof JobFormState>(key: K, value: JobFormState[K]) => {
    setForm((prev) => ({ ...prev, [key]: value }));
  };

  const handleSave = async () => {
    if (!organizationId || !jobId) return;
    if (!form.title.trim()) {
      setSaveError('Title is required');
      return;
    }
    setSaving(true);
    setSaveError(null);
    setSaved(false);
    try {
      const response = await employerApi.updateJob(organizationId, jobId, jobFormToUpdatePayload(form));
      setJob(response.data.job);
      setForm(jobToFormState(response.data.job));
      setIsEditing(false);
      setSaved(true);
      setTimeout(() => setSaved(false), 3000);
    } catch (err: any) {
      setSaveError(err.message || 'Failed to update job');
    } finally {
      setSaving(false);
    }
  };

  const handleCancel = () => {
    if (job) setForm(jobToFormState(job));
    setSaveError(null);
    setIsEditing(false);
  };

  const handleStatusChange = async (targetStatus: EmployerJobStatus) => {
    if (!organizationId || !jobId) return;
    if (CONFIRM_REQUIRED_STATUSES.includes(targetStatus)) {
      const verb = targetStatus === 'archived' ? 'archive' : 'close';
      if (!window.confirm(`Are you sure you want to ${verb} this job?`)) return;
    }
    setStatusError(null);
    setStatusSuccess(null);
    setStatusActionPending(targetStatus);
    try {
      // No optimistic mutation — `job` only ever updates from the server's
      // own response, both for the job detail and the history list below.
      const response = await employerApi.updateJobStatus(organizationId, jobId, targetStatus);
      setJob(response.data.job);
      setForm(jobToFormState(response.data.job));
      setStatusSuccess(`Status updated to ${STATUS_LABELS[response.data.job.status]}.`);
      setTimeout(() => setStatusSuccess(null), 3000);
      // Newest change is always on page 1 — if we're already there, refetch
      // directly; otherwise jump back to page 1 (the effect below refetches
      // once `historyPage` actually changes).
      if (historyPage === 1) {
        await fetchHistory();
      } else {
        setHistoryPage(1);
      }
    } catch (err: any) {
      setStatusError(err.message || 'Failed to update job status');
    } finally {
      setStatusActionPending(null);
    }
  };

  if (isOrganizationLoading) {
    return (
      <AuthenticatedLayout>
        <div className="flex items-center justify-center" style={{ minHeight: 'calc(100vh - 64px)' }}>
          <div className="text-center">
            <Loader2 className="w-9 h-9 text-primary-600 animate-spin mx-auto mb-4" />
            <p className="text-mentor-text-secondary text-sm font-medium">Loading organization...</p>
          </div>
        </div>
      </AuthenticatedLayout>
    );
  }

  if (contextError || !activeOrganization || isOrganizationUnavailable) {
    return (
      <AuthenticatedLayout>
        <div className="flex items-center justify-center p-4" style={{ minHeight: 'calc(100vh - 64px)' }}>
          <div className="card max-w-md w-full text-center">
            <AlertCircle className="w-12 h-12 text-mentor-error mx-auto mb-4" />
            <h2 className="section-title text-lg mb-2">Couldn't load organization</h2>
            <p className="text-sm text-mentor-text-secondary mb-6">
              {contextError || "You don't have access to this organization, or it no longer exists."}
            </p>
            <button onClick={() => navigate('/dashboard')} className="btn btn-primary">
              Back to Dashboard
            </button>
          </div>
        </div>
      </AuthenticatedLayout>
    );
  }

  if (activeOrganization.type !== 'company') {
    return (
      <AuthenticatedLayout>
        <main className="page-container py-8">
          <div className="card max-w-md mx-auto text-center">
            <AlertCircle className="w-12 h-12 text-mentor-warning mx-auto mb-4" />
            <h2 className="section-title text-lg mb-2">Not available</h2>
            <p className="text-sm text-mentor-text-secondary">Jobs are only available for company organizations.</p>
          </div>
        </main>
      </AuthenticatedLayout>
    );
  }

  if (!canView) {
    return (
      <AuthenticatedLayout>
        <main className="page-container py-8">
          <div className="card max-w-md mx-auto text-center">
            <AlertCircle className="w-12 h-12 text-mentor-warning mx-auto mb-4" />
            <h2 className="section-title text-lg mb-2">No access</h2>
            <p className="text-sm text-mentor-text-secondary">You don't have permission to view this job.</p>
          </div>
        </main>
      </AuthenticatedLayout>
    );
  }

  return (
    <AuthenticatedLayout>
      <main className="page-container py-8 max-w-3xl">
        <Link
          to={`/organizations/${organizationId}/employer/jobs`}
          className="inline-flex items-center gap-1.5 text-sm text-mentor-text-secondary hover:text-mentor-text mb-4"
        >
          <ChevronLeft size={16} />
          Back to Jobs
        </Link>

        {loading ? (
          <div className="card p-10 text-center">
            <Loader2 className="w-8 h-8 text-primary-600 animate-spin mx-auto mb-3" />
            <p className="text-mentor-text-muted text-sm">Loading job...</p>
          </div>
        ) : loadError || !job ? (
          <div className="card p-10 text-center">
            <AlertCircle className="w-12 h-12 text-mentor-error mx-auto mb-4" />
            <h3 className="section-title mb-1.5">Couldn't load job</h3>
            <p className="text-sm text-mentor-text-secondary mb-5">{loadError || 'Job not found'}</p>
            <button onClick={fetchJob} className="btn btn-primary">
              Try Again
            </button>
          </div>
        ) : (
          <>
            <div className="page-header flex items-start justify-between gap-4">
              <div>
                <div className="flex items-center gap-2 flex-wrap mb-1">
                  <h1 className="page-title mb-0">{job.title}</h1>
                  <span className={`badge ${STATUS_BADGE[job.status]}`}>{STATUS_LABELS[job.status]}</span>
                </div>
                <p className="page-subtitle">{job.jobCode || 'No job code'}</p>
              </div>
              {canManage && !isEditing && (
                <button onClick={() => setIsEditing(true)} className="btn btn-secondary shrink-0">
                  <Pencil size={16} />
                  Edit
                </button>
              )}
            </div>

            {isOrganizationReadOnly(activeOrganization.status) && (
              <div className="flex items-start gap-2.5 bg-amber-50 dark:bg-future-warning/10 border border-amber-200 dark:border-future-warning/20 rounded-lg p-4 mb-6">
                <AlertCircle size={18} className="text-mentor-warning mt-0.5 shrink-0" />
                <p className="text-sm text-amber-800 dark:text-future-warning">
                  This organization is {organizationReadOnlyLabel(activeOrganization.status)}. This job is read-only.
                </p>
              </div>
            )}

            {canManage && (EMPLOYER_JOB_STATUS_TRANSITIONS[job.status]?.length ?? 0) > 0 && (
              <div className="card mb-6">
                {statusError && (
                  <div className="flex items-start gap-2 bg-red-50 dark:bg-future-error/10 border border-red-200 dark:border-future-error/20 rounded-lg p-3 mb-4">
                    <AlertCircle size={16} className="text-mentor-error mt-0.5 shrink-0" />
                    <p className="text-sm text-mentor-error">{statusError}</p>
                  </div>
                )}
                {statusSuccess && (
                  <div className="flex items-start gap-2 bg-mentor-mint dark:bg-future-success/10 border border-emerald-200 dark:border-future-success/20 rounded-lg p-3 mb-4">
                    <CheckCircle2 size={16} className="text-mentor-success mt-0.5 shrink-0" />
                    <p className="text-sm text-mentor-success">{statusSuccess}</p>
                  </div>
                )}
                <p className="label mb-2">Status Actions</p>
                <div className="flex flex-wrap items-center gap-3">
                  {EMPLOYER_JOB_STATUS_TRANSITIONS[job.status].map((targetStatus) => (
                    <button
                      key={targetStatus}
                      onClick={() => handleStatusChange(targetStatus)}
                      disabled={statusActionPending !== null}
                      className="btn btn-secondary"
                    >
                      {statusActionPending === targetStatus ? 'Updating...' : actionLabel(job.status, targetStatus)}
                    </button>
                  ))}
                </div>
              </div>
            )}

            <div className="card">
              {saveError && (
                <div className="flex items-start gap-2 bg-red-50 dark:bg-future-error/10 border border-red-200 dark:border-future-error/20 rounded-lg p-3 mb-5">
                  <AlertCircle size={16} className="text-mentor-error mt-0.5 shrink-0" />
                  <p className="text-sm text-mentor-error">{saveError}</p>
                </div>
              )}
              {saved && (
                <div className="flex items-start gap-2 bg-mentor-mint dark:bg-future-success/10 border border-emerald-200 dark:border-future-success/20 rounded-lg p-3 mb-5">
                  <CheckCircle2 size={16} className="text-mentor-success mt-0.5 shrink-0" />
                  <p className="text-sm text-mentor-success">Job saved.</p>
                </div>
              )}

              {isEditing ? (
                <div className="space-y-5">
                  <div>
                    <label htmlFor="job-detail-title" className="label">Title</label>
                    <input id="job-detail-title" type="text" value={form.title} onChange={(e) => field('title', e.target.value)} className="input" maxLength={200} />
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                    <div>
                      <label htmlFor="job-detail-job-code" className="label">Job Code</label>
                      <input id="job-detail-job-code" type="text" value={form.jobCode} onChange={(e) => field('jobCode', e.target.value)} className="input" maxLength={50} />
                    </div>
                    <div>
                      <label htmlFor="job-detail-department" className="label">Department</label>
                      <input id="job-detail-department"
                        type="text"
                        value={form.department}
                        onChange={(e) => field('department', e.target.value)}
                        className="input"
                        maxLength={150}
                      />
                    </div>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                    <div>
                      <label htmlFor="job-detail-location" className="label">Location</label>
                      <input id="job-detail-location" type="text" value={form.location} onChange={(e) => field('location', e.target.value)} className="input" maxLength={200} />
                    </div>
                    <div>
                      <label htmlFor="job-detail-workplace-type" className="label">Workplace Type</label>
                      <select id="job-detail-workplace-type"
                        value={form.workplaceType}
                        onChange={(e) => field('workplaceType', e.target.value as JobFormState['workplaceType'])}
                        className="input"
                      >
                        <option value="">Select</option>
                        {EMPLOYER_JOB_WORKPLACE_TYPES.map((w) => (
                          <option key={w.value} value={w.value}>
                            {w.label}
                          </option>
                        ))}
                      </select>
                    </div>
                    <div>
                      <label htmlFor="job-detail-employment-type" className="label">Employment Type</label>
                      <select id="job-detail-employment-type"
                        value={form.employmentType}
                        onChange={(e) => field('employmentType', e.target.value as JobFormState['employmentType'])}
                        className="input"
                      >
                        <option value="">Select</option>
                        {EMPLOYER_JOB_EMPLOYMENT_TYPES.map((et) => (
                          <option key={et.value} value={et.value}>
                            {et.label}
                          </option>
                        ))}
                      </select>
                    </div>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                    <div>
                      <label htmlFor="job-detail-experience-min-years" className="label">Min Experience (years)</label>
                      <input id="job-detail-experience-min-years"
                        type="number"
                        min={0}
                        value={form.experienceMinYears}
                        onChange={(e) => field('experienceMinYears', e.target.value)}
                        className="input"
                      />
                    </div>
                    <div>
                      <label htmlFor="job-detail-experience-max-years" className="label">Max Experience (years)</label>
                      <input id="job-detail-experience-max-years"
                        type="number"
                        min={0}
                        value={form.experienceMaxYears}
                        onChange={(e) => field('experienceMaxYears', e.target.value)}
                        className="input"
                      />
                    </div>
                    <div>
                      <label htmlFor="job-detail-openings" className="label">Openings</label>
                      <input id="job-detail-openings" type="number" min={1} value={form.openings} onChange={(e) => field('openings', e.target.value)} className="input" />
                    </div>
                  </div>

                  <div>
                    <label htmlFor="job-detail-description" className="label">Description</label>
                    <textarea id="job-detail-description"
                      value={form.description}
                      onChange={(e) => field('description', e.target.value)}
                      className="input"
                      rows={4}
                      maxLength={5000}
                    />
                  </div>

                  <div>
                    <label htmlFor="job-detail-responsibilities-text" className="label">Responsibilities (one per line, or comma-separated)</label>
                    <textarea id="job-detail-responsibilities-text"
                      value={form.responsibilitiesText}
                      onChange={(e) => field('responsibilitiesText', e.target.value)}
                      className="input"
                      rows={3}
                    />
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                    <div>
                      <label htmlFor="job-detail-required-skills-text" className="label">Required Skills (one per line, or comma-separated)</label>
                      <textarea id="job-detail-required-skills-text"
                        value={form.requiredSkillsText}
                        onChange={(e) => field('requiredSkillsText', e.target.value)}
                        className="input"
                        rows={3}
                      />
                    </div>
                    <div>
                      <label htmlFor="job-detail-preferred-skills-text" className="label">Preferred Skills (one per line, or comma-separated)</label>
                      <textarea id="job-detail-preferred-skills-text"
                        value={form.preferredSkillsText}
                        onChange={(e) => field('preferredSkillsText', e.target.value)}
                        className="input"
                        rows={3}
                      />
                    </div>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                    <div>
                      <label htmlFor="job-detail-salary-min" className="label">Salary Min</label>
                      <input id="job-detail-salary-min" type="number" min={0} value={form.salaryMin} onChange={(e) => field('salaryMin', e.target.value)} className="input" />
                    </div>
                    <div>
                      <label htmlFor="job-detail-salary-max" className="label">Salary Max</label>
                      <input id="job-detail-salary-max" type="number" min={0} value={form.salaryMax} onChange={(e) => field('salaryMax', e.target.value)} className="input" />
                    </div>
                    <div>
                      <label htmlFor="job-detail-salary-currency" className="label">Currency</label>
                      <input id="job-detail-salary-currency"
                        type="text"
                        value={form.salaryCurrency}
                        onChange={(e) => field('salaryCurrency', e.target.value)}
                        className="input"
                        maxLength={10}
                      />
                    </div>
                  </div>

                  <div className="sm:w-1/3">
                    <label htmlFor="job-detail-application-deadline" className="label">Application Deadline</label>
                    <input id="job-detail-application-deadline"
                      type="date"
                      value={form.applicationDeadline}
                      onChange={(e) => field('applicationDeadline', e.target.value)}
                      className="input"
                    />
                  </div>

                  <div className="flex items-center gap-3 pt-2">
                    <button onClick={handleSave} disabled={saving} className="btn btn-primary">
                      {saving ? 'Saving...' : 'Save Changes'}
                    </button>
                    <button onClick={handleCancel} disabled={saving} className="btn btn-secondary">
                      Cancel
                    </button>
                  </div>
                </div>
              ) : (
                <dl className="grid grid-cols-1 sm:grid-cols-2 gap-x-6 gap-y-5">
                  <div>
                    <dt className="text-xs font-medium text-mentor-text-muted mb-1">Department</dt>
                    <dd className="text-sm text-mentor-text">{job.department || '—'}</dd>
                  </div>
                  <div>
                    <dt className="text-xs font-medium text-mentor-text-muted mb-1">Location</dt>
                    <dd className="text-sm text-mentor-text">{job.location || '—'}</dd>
                  </div>
                  <div>
                    <dt className="text-xs font-medium text-mentor-text-muted mb-1">Workplace Type</dt>
                    <dd className="text-sm text-mentor-text">{workplaceLabel(job.workplaceType) || '—'}</dd>
                  </div>
                  <div>
                    <dt className="text-xs font-medium text-mentor-text-muted mb-1">Employment Type</dt>
                    <dd className="text-sm text-mentor-text">{employmentLabel(job.employmentType) || '—'}</dd>
                  </div>
                  <div>
                    <dt className="text-xs font-medium text-mentor-text-muted mb-1">Experience</dt>
                    <dd className="text-sm text-mentor-text">
                      {job.experienceMinYears !== undefined || job.experienceMaxYears !== undefined
                        ? `${job.experienceMinYears ?? 0} – ${job.experienceMaxYears ?? '∞'} yrs`
                        : '—'}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-xs font-medium text-mentor-text-muted mb-1">Openings</dt>
                    <dd className="text-sm text-mentor-text">{job.openings ?? '—'}</dd>
                  </div>
                  <div>
                    <dt className="text-xs font-medium text-mentor-text-muted mb-1">Salary</dt>
                    <dd className="text-sm text-mentor-text">{formatSalary(job)}</dd>
                  </div>
                  <div>
                    <dt className="text-xs font-medium text-mentor-text-muted mb-1">Application Deadline</dt>
                    <dd className="text-sm text-mentor-text">{formatDate(job.applicationDeadline)}</dd>
                  </div>
                  <div className="sm:col-span-2">
                    <dt className="text-xs font-medium text-mentor-text-muted mb-1">Description</dt>
                    <dd className="text-sm text-mentor-text whitespace-pre-wrap">{job.description || '—'}</dd>
                  </div>
                  <div className="sm:col-span-2">
                    <dt className="text-xs font-medium text-mentor-text-muted mb-1.5">Responsibilities</dt>
                    <dd className="text-sm text-mentor-text">
                      {job.responsibilities && job.responsibilities.length > 0 ? (
                        <ul className="list-disc list-inside space-y-1">
                          {job.responsibilities.map((item, i) => (
                            <li key={i}>{item}</li>
                          ))}
                        </ul>
                      ) : (
                        '—'
                      )}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-xs font-medium text-mentor-text-muted mb-1.5">Required Skills</dt>
                    <dd className="flex flex-wrap gap-1.5">
                      {job.requiredSkills && job.requiredSkills.length > 0
                        ? job.requiredSkills.map((skill) => (
                            <span key={skill} className="badge badge-info">
                              {skill}
                            </span>
                          ))
                        : '—'}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-xs font-medium text-mentor-text-muted mb-1.5">Preferred Skills</dt>
                    <dd className="flex flex-wrap gap-1.5">
                      {job.preferredSkills && job.preferredSkills.length > 0
                        ? job.preferredSkills.map((skill) => (
                            <span key={skill} className="badge badge-neutral">
                              {skill}
                            </span>
                          ))
                        : '—'}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-xs font-medium text-mentor-text-muted mb-1">Created</dt>
                    <dd className="text-sm text-mentor-text">{formatDate(job.createdAt)}</dd>
                  </div>
                  <div>
                    <dt className="text-xs font-medium text-mentor-text-muted mb-1">Last Updated</dt>
                    <dd className="text-sm text-mentor-text">{formatDate(job.updatedAt)}</dd>
                  </div>
                </dl>
              )}
            </div>

            <div className="card mt-6">
              <div className="flex items-center justify-between mb-4">
                <h2 className="section-title flex items-center gap-2 mb-0">
                  <FileText size={18} className="text-mentor-text-muted" />
                  Job Description
                </h2>
                <button
                  onClick={() => navigate(`/organizations/${organizationId}/employer/jobs/${jobId}/jd`)}
                  className="btn btn-secondary"
                >
                  {jdCurrent ? 'View / Edit' : 'Add Job Description'}
                </button>
              </div>

              {!intelligenceLoading &&
                jdCurrent &&
                (() => {
                  const status = getIntelligenceStatus(intelligenceReadiness, intelligenceSnapshot);
                  if (!status) return null;
                  return (
                    <button
                      onClick={() => navigate(`/organizations/${organizationId}/employer/jobs/${jobId}/jd`)}
                      className="flex items-center gap-2 mb-4 text-left"
                    >
                      <ShieldCheck size={14} className="text-mentor-text-muted" />
                      <span className="text-xs text-mentor-text-muted">JD Intelligence:</span>
                      <span className={`badge ${status.badge}`}>{status.label}</span>
                    </button>
                  );
                })()}

              {jdLoading ? (
                <div className="p-6 text-center">
                  <Loader2 className="w-6 h-6 text-primary-600 animate-spin mx-auto" />
                </div>
              ) : jdError ? (
                <div className="p-6 text-center">
                  <AlertCircle className="w-10 h-10 text-mentor-error mx-auto mb-3" />
                  <p className="text-sm text-mentor-text-secondary mb-4">{jdError}</p>
                  <button onClick={fetchJobDescription} className="btn btn-primary">
                    Try Again
                  </button>
                </div>
              ) : !jdCurrent ? (
                <p className="text-sm text-mentor-text-secondary text-center py-6">No job description added yet.</p>
              ) : (
                <div>
                  <div className="flex items-center gap-2 flex-wrap mb-2">
                    <span className="badge badge-info">Version {jdCurrent.version}</span>
                    <span className="badge badge-neutral">{JD_SOURCE_TYPE_LABELS[jdCurrent.sourceType] || jdCurrent.sourceType}</span>
                    <span className="text-xs text-mentor-text-muted">Added {formatDate(jdCurrent.createdAt)}</span>
                  </div>
                  <p className="text-sm text-mentor-text-secondary whitespace-pre-wrap">{truncate(jdCurrent.rawText, 400)}</p>
                </div>
              )}
            </div>

            <div className="card mt-6 p-0 overflow-hidden">
              <div className="px-6 py-4 border-b border-mentor-border flex items-center gap-2">
                <HistoryIcon size={18} className="text-mentor-text-muted" />
                <h2 className="section-title mb-0">Status History</h2>
              </div>
              {historyLoading ? (
                <div className="p-8 text-center">
                  <Loader2 className="w-6 h-6 text-primary-600 animate-spin mx-auto" />
                </div>
              ) : historyError ? (
                <div className="p-8 text-center">
                  <AlertCircle className="w-10 h-10 text-mentor-error mx-auto mb-3" />
                  <p className="text-sm text-mentor-text-secondary mb-4">{historyError}</p>
                  <button onClick={fetchHistory} className="btn btn-primary">
                    Try Again
                  </button>
                </div>
              ) : history.length === 0 ? (
                <div className="p-8 text-center">
                  <p className="text-sm text-mentor-text-secondary">No status changes yet.</p>
                </div>
              ) : (
                <div className="divide-y divide-mentor-border">
                  {history.map((row) => (
                    <div key={row.id} className="flex flex-col sm:flex-row sm:items-center gap-2 px-6 py-3.5">
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className={`badge ${STATUS_BADGE[row.fromStatus]}`}>{STATUS_LABELS[row.fromStatus]}</span>
                        <span className="text-mentor-text-muted text-xs">&rarr;</span>
                        <span className={`badge ${STATUS_BADGE[row.toStatus]}`}>{STATUS_LABELS[row.toStatus]}</span>
                      </div>
                      <div className="sm:ml-auto text-xs text-mentor-text-muted">
                        {formatDateTime(row.changedAt)} &middot; by {row.changedByName || 'Former member'}
                      </div>
                    </div>
                  ))}
                </div>
              )}

              {!historyLoading && !historyError && historyTotalPages > 1 && (
                <div className="px-4 sm:px-6 py-4 border-t border-mentor-border flex items-center justify-between gap-4">
                  <p className="text-xs text-mentor-text-muted">
                    Page {historyPage} of {historyTotalPages}
                  </p>
                  <div className="flex items-center gap-2">
                    <button
                      onClick={() => setHistoryPage((p) => Math.max(1, p - 1))}
                      disabled={historyPage <= 1}
                      className="btn btn-secondary px-3 py-2"
                      aria-label="Previous page"
                    >
                      <ChevronLeft size={16} />
                    </button>
                    <button
                      onClick={() => setHistoryPage((p) => Math.min(historyTotalPages, p + 1))}
                      disabled={historyPage >= historyTotalPages}
                      className="btn btn-secondary px-3 py-2"
                      aria-label="Next page"
                    >
                      <ChevronRight size={16} />
                    </button>
                  </div>
                </div>
              )}
            </div>

            <div className="card mt-6">
              {(() => {
                const canManageTeam = canManage && job.status !== 'archived';
                return (
                  <>
                    <div className="flex items-center justify-between mb-4">
                      <h2 className="section-title flex items-center gap-2 mb-0">
                        <Users size={18} className="text-mentor-text-muted" />
                        Hiring Team
                      </h2>
                      {canManageTeam && !showAddMember && (
                        <button onClick={handleOpenAddMember} className="btn btn-secondary">
                          <Plus size={16} />
                          Add Member
                        </button>
                      )}
                    </div>

                    {job.status === 'archived' && (
                      <p className="text-xs text-mentor-text-muted mb-4">
                        This job is archived — its hiring team is read-only.
                      </p>
                    )}

                    {showAddMember && (
                      <form onSubmit={handleAddMember} className="surface-muted p-4 mb-4 space-y-3">
                        {addError && (
                          <div className="flex items-start gap-2 bg-red-50 dark:bg-future-error/10 border border-red-200 dark:border-future-error/20 rounded-lg p-3">
                            <AlertCircle size={16} className="text-mentor-error mt-0.5 shrink-0" />
                            <p className="text-sm text-mentor-error">{addError}</p>
                          </div>
                        )}
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                          <div>
                            <label htmlFor="job-detail-add-membership-id" className="label">Member</label>
                            <select id="job-detail-add-membership-id" value={addMembershipId} onChange={(e) => setAddMembershipId(e.target.value)} className="input">
                              <option value="">Select a member</option>
                              {availableMembers.map((m) => (
                                <option key={m.id} value={m.id}>
                                  {m.name || m.email || m.id} ({m.organizationRole})
                                </option>
                              ))}
                            </select>
                            {availableMembers.length === 0 && (
                              <p className="text-xs text-mentor-text-muted mt-1">No available members to add.</p>
                            )}
                          </div>
                          <div>
                            <label htmlFor="job-detail-add-role" className="label">Hiring Team Role</label>
                            <select id="job-detail-add-role"
                              value={addRole}
                              onChange={(e) => setAddRole(e.target.value as EmployerJobHiringTeamRole)}
                              className="input"
                            >
                              {EMPLOYER_JOB_HIRING_TEAM_ROLES.map((r) => (
                                <option key={r.value} value={r.value}>
                                  {r.label}
                                </option>
                              ))}
                            </select>
                          </div>
                        </div>
                        <div className="flex items-center gap-3">
                          <button type="submit" disabled={addSubmitting} className="btn btn-primary">
                            {addSubmitting ? 'Adding...' : 'Add'}
                          </button>
                          <button type="button" onClick={() => setShowAddMember(false)} className="btn btn-secondary">
                            Cancel
                          </button>
                        </div>
                      </form>
                    )}

                    {teamActionError && (
                      <div className="flex items-start gap-2 bg-red-50 dark:bg-future-error/10 border border-red-200 dark:border-future-error/20 rounded-lg p-3 mb-4">
                        <AlertCircle size={16} className="text-mentor-error mt-0.5 shrink-0" />
                        <p className="text-sm text-mentor-error">{teamActionError}</p>
                      </div>
                    )}

                    {hiringTeamLoading ? (
                      <div className="p-8 text-center">
                        <Loader2 className="w-6 h-6 text-primary-600 animate-spin mx-auto" />
                      </div>
                    ) : hiringTeamError ? (
                      <div className="p-8 text-center">
                        <AlertCircle className="w-10 h-10 text-mentor-error mx-auto mb-3" />
                        <p className="text-sm text-mentor-text-secondary mb-4">{hiringTeamError}</p>
                        <button onClick={fetchHiringTeam} className="btn btn-primary">
                          Try Again
                        </button>
                      </div>
                    ) : hiringTeam.length === 0 ? (
                      <p className="text-sm text-mentor-text-secondary text-center py-6">No hiring team members yet.</p>
                    ) : (
                      <div className="divide-y divide-mentor-border">
                        {hiringTeam.map((row) => (
                          <div key={row.id} className="flex flex-col sm:flex-row sm:items-center gap-3 py-3">
                            <div className="flex-1 min-w-0">
                              <p className="text-sm font-medium text-mentor-text truncate">
                                {row.member?.name || row.member?.email || 'Former member'}
                              </p>
                              <p className="text-xs text-mentor-text-muted">
                                {row.member?.email || '—'} &middot; org role: {row.member?.organizationRole || '—'} &middot; added{' '}
                                {formatDate(row.createdAt)}
                              </p>
                            </div>
                            <div className="flex items-center gap-2 shrink-0">
                              {canManageTeam ? (
                                <select
                                  value={row.role}
                                  onChange={(e) => handleRoleChange(row.id, e.target.value as EmployerJobHiringTeamRole)}
                                  disabled={roleUpdatingId === row.id || removingId === row.id}
                                  aria-label={`Hiring team role for ${row.member?.name || 'member'}`}
                                  className="input py-1.5 text-xs w-auto"
                                >
                                  {EMPLOYER_JOB_HIRING_TEAM_ROLES.map((r) => (
                                    <option key={r.value} value={r.value}>
                                      {r.label}
                                    </option>
                                  ))}
                                </select>
                              ) : (
                                <span className="badge badge-info">{hiringTeamRoleLabel(row.role)}</span>
                              )}
                              {canManageTeam && (
                                <button
                                  onClick={() => handleRemoveMember(row)}
                                  disabled={roleUpdatingId === row.id || removingId === row.id}
                                  className="btn btn-secondary px-3 py-1.5 text-xs"
                                  aria-label="Remove hiring team member"
                                >
                                  <Trash2 size={14} />
                                </button>
                              )}
                            </div>
                          </div>
                        ))}
                      </div>
                    )}
                  </>
                );
              })()}
            </div>

            {/* QA-BL-006: candidate/application sections need candidates:view — organization membership alone is not enough. */}
            {canViewCandidates && (
            <>
            <div className="card mt-6">
              <div className="flex items-center justify-between mb-4">
                <h2 className="section-title flex items-center gap-2 mb-0">
                  <Briefcase size={18} className="text-mentor-text-muted" />
                  Applications
                </h2>
                {canAddCandidate && !showAddCandidate && (
                  <button onClick={handleOpenAddCandidate} className="btn btn-secondary">
                    <Plus size={16} />
                    Add Candidate
                  </button>
                )}
              </div>

              {job.status === 'archived' && (
                <p className="text-xs text-mentor-text-muted mb-4">This job is archived — applications are read-only.</p>
              )}
              {job.status === 'closed' && (
                <p className="text-xs text-mentor-text-muted mb-4">This job is closed — no new candidates can be added.</p>
              )}

              {canBulkInvite && shortlistedOnPage.length > 0 && (
                <div className="surface-muted flex flex-wrap items-center gap-3 p-3 mb-4">
                  <label className="flex items-center gap-2 text-xs text-mentor-text-secondary cursor-pointer">
                    <input
                      type="checkbox"
                      checked={shortlistedOnPage.length > 0 && shortlistedOnPage.every((a) => selectedApplicationIds.has(a.id))}
                      onChange={toggleSelectAllShortlisted}
                      aria-label="Select all shortlisted candidates on this page"
                    />
                    Select all shortlisted ({shortlistedOnPage.length})
                  </label>
                  <span className="text-xs text-mentor-text-muted">
                    {selectedApplicationIds.size} selected
                  </span>
                  <button
                    onClick={handleBulkInvite}
                    disabled={selectedApplicationIds.size === 0 || bulkInviteSubmitting}
                    className="btn btn-primary ml-auto"
                  >
                    <Send size={16} />
                    {bulkInviteSubmitting ? 'Sending...' : `Invite ${selectedApplicationIds.size || ''} to Assessment`.trim()}
                  </button>
                </div>
              )}

              {bulkInviteError && (
                <div className="flex items-start gap-2 bg-red-50 dark:bg-future-error/10 border border-red-200 dark:border-future-error/20 rounded-lg p-3 mb-4">
                  <AlertCircle size={16} className="text-mentor-error mt-0.5 shrink-0" />
                  <p className="text-sm text-mentor-error">{bulkInviteError}</p>
                </div>
              )}

              {bulkInviteResult && (
                <div className="surface-muted p-3 mb-4 text-xs">
                  <p className="text-mentor-text mb-1">
                    {bulkInviteResult.invited} of {bulkInviteResult.total} invitation{bulkInviteResult.total === 1 ? '' : 's'} sent
                    {bulkInviteResult.failed > 0 ? `, ${bulkInviteResult.failed} failed` : ''}.
                  </p>
                  {bulkInviteResult.failed > 0 && (
                    <ul className="list-disc list-inside text-mentor-text-muted space-y-0.5">
                      {bulkInviteResult.results
                        .filter((r) => r.status === 'failed')
                        .map((r) => (
                          <li key={r.applicationId}>
                            {applications.find((a) => a.id === r.applicationId)?.candidate
                              ? `${applications.find((a) => a.id === r.applicationId)!.candidate!.firstName} ${
                                  applications.find((a) => a.id === r.applicationId)!.candidate!.lastName
                                }`
                              : r.applicationId}
                            : {r.error}
                          </li>
                        ))}
                    </ul>
                  )}
                  <button onClick={() => setBulkInviteResult(null)} className="text-mentor-text-muted underline mt-1">
                    Dismiss
                  </button>
                </div>
              )}

              {showAddCandidate && (
                <div className="surface-muted p-4 mb-4">
                  <div className="flex items-center justify-between mb-3">
                    <p className="label mb-0">Add Candidate</p>
                    <button onClick={() => setShowAddCandidate(false)} className="text-mentor-text-muted hover:text-mentor-text" aria-label="Close">
                      <X size={16} />
                    </button>
                  </div>
                  {addCandidateError && (
                    <div className="flex items-start gap-2 bg-red-50 dark:bg-future-error/10 border border-red-200 dark:border-future-error/20 rounded-lg p-3 mb-3">
                      <AlertCircle size={16} className="text-mentor-error mt-0.5 shrink-0" />
                      <p className="text-sm text-mentor-error">{addCandidateError}</p>
                    </div>
                  )}
                  <form onSubmit={handleSearchCandidates} className="flex items-center gap-2 mb-3">
                    <input
                      type="text"
                      value={candidateSearch}
                      onChange={(e) => setCandidateSearch(e.target.value)}
                      placeholder="Search candidates by name or email..."
                      className="input flex-1"
                    />
                    <button type="submit" disabled={candidateSearchLoading} className="btn btn-primary">
                      {candidateSearchLoading ? 'Searching...' : 'Search'}
                    </button>
                  </form>

                  {candidateSearchError ? (
                    <p className="text-sm text-mentor-error">{candidateSearchError}</p>
                  ) : candidateSearchResults.length === 0 ? (
                    <p className="text-sm text-mentor-text-secondary">
                      {candidateSearchLoading ? 'Searching...' : 'Search for a candidate to add to this job.'}
                    </p>
                  ) : (
                    <div className="divide-y divide-mentor-border max-h-72 overflow-y-auto">
                      {candidateSearchResults.map((candidate) => {
                        const alreadyApplied = appliedCandidateIds.has(candidate.id);
                        return (
                          <div key={candidate.id} className="flex items-center justify-between gap-3 py-2.5">
                            <div className="min-w-0">
                              <p className="text-sm font-medium text-mentor-text truncate">
                                {candidate.firstName} {candidate.lastName}
                              </p>
                              <p className="text-xs text-mentor-text-muted truncate">{candidate.email}</p>
                            </div>
                            <button
                              onClick={() => handleAddCandidate(candidate)}
                              disabled={alreadyApplied || addingCandidateId === candidate.id}
                              className="btn btn-secondary px-3 py-1.5 text-xs shrink-0"
                            >
                              {alreadyApplied ? 'Already Applied' : addingCandidateId === candidate.id ? 'Adding...' : 'Add'}
                            </button>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              )}

              {applicationsLoading ? (
                <div className="p-8 text-center">
                  <Loader2 className="w-6 h-6 text-primary-600 animate-spin mx-auto" />
                </div>
              ) : applicationsError ? (
                <div className="p-8 text-center">
                  <AlertCircle className="w-10 h-10 text-mentor-error mx-auto mb-3" />
                  <p className="text-sm text-mentor-text-secondary mb-4">{applicationsError}</p>
                  <button onClick={fetchApplications} className="btn btn-primary">
                    Try Again
                  </button>
                </div>
              ) : applications.length === 0 ? (
                <p className="text-sm text-mentor-text-secondary text-center py-6">No candidates have applied to this job yet.</p>
              ) : (
                <div className="divide-y divide-mentor-border">
                  {applications.map((application) => (
                    <div
                      key={application.id}
                      onClick={() => navigate(`/organizations/${organizationId}/employer/applications/${application.id}`)}
                      className="flex flex-col sm:flex-row sm:items-center gap-2 py-3 cursor-pointer hover:bg-mentor-surface transition-colors"
                    >
                      {canBulkInvite && application.status === 'shortlisted' && (
                        <input
                          type="checkbox"
                          checked={selectedApplicationIds.has(application.id)}
                          onChange={() => toggleApplicationSelected(application.id)}
                          onClick={(e) => e.stopPropagation()}
                          aria-label={`Select ${application.candidate ? `${application.candidate.firstName} ${application.candidate.lastName}` : 'candidate'} for bulk assessment invitation`}
                          className="shrink-0"
                        />
                      )}
                      <div className="flex-1 min-w-0">
                        <Link
                          to={`/organizations/${organizationId}/employer/candidates/${application.candidateId}`}
                          onClick={(e) => e.stopPropagation()}
                          className="text-sm font-medium text-mentor-text hover:underline"
                        >
                          {application.candidate ? `${application.candidate.firstName} ${application.candidate.lastName}` : 'Unknown candidate'}
                        </Link>
                        <p className="text-xs text-mentor-text-muted">{application.candidate?.email || '—'}</p>
                      </div>
                      <div className="flex items-center gap-2 flex-wrap shrink-0">
                        <span className="badge badge-neutral">{application.source}</span>
                        <span className={`badge ${APPLICATION_STATUS_BADGE[application.status]}`}>
                          {APPLICATION_STATUS_LABELS[application.status]}
                        </span>
                        <span className="text-xs text-mentor-text-muted whitespace-nowrap">{formatDate(application.appliedAt)}</span>
                      </div>
                    </div>
                  ))}
                </div>
              )}

              {!applicationsLoading && !applicationsError && applicationsTotalPages > 1 && (
                <div className="px-1 py-4 border-t border-mentor-border flex items-center justify-between gap-4 mt-2">
                  <p className="text-xs text-mentor-text-muted">
                    Page {applicationsPage} of {applicationsTotalPages}
                  </p>
                  <div className="flex items-center gap-2">
                    <button
                      onClick={() => setApplicationsPage((p) => Math.max(1, p - 1))}
                      disabled={applicationsPage <= 1}
                      className="btn btn-secondary px-3 py-2"
                      aria-label="Previous page"
                    >
                      <ChevronLeft size={16} />
                    </button>
                    <button
                      onClick={() => setApplicationsPage((p) => Math.min(applicationsTotalPages, p + 1))}
                      disabled={applicationsPage >= applicationsTotalPages}
                      className="btn btn-secondary px-3 py-2"
                      aria-label="Next page"
                    >
                      <ChevronRight size={16} />
                    </button>
                  </div>
                </div>
              )}
            </div>

            <div className="card mt-6">
              <h2 className="section-title flex items-center gap-2 mb-1">
                <ListOrdered size={18} className="text-mentor-text-muted" />
                Candidate Ranking
              </h2>
              <p className="text-xs text-mentor-text-muted mb-4">
                Ranking uses Explainable Score (19B). The AI screening score is shown for reference only.
              </p>

              <form onSubmit={handleApplyRankingFilters} className="flex flex-wrap items-end gap-3 mb-4">
                <div>
                  <label htmlFor="job-detail-ranking-status-input" className="label mb-1 block">Status</label>
                  <select id="job-detail-ranking-status-input"
                    value={rankingStatusInput}
                    onChange={(e) => setRankingStatusInput(e.target.value as EmployerJobApplicationStatus | '')}
                    className="input"
                  >
                    <option value="">All statuses</option>
                    {APPLICATION_STATUS_OPTIONS.map((status) => (
                      <option key={status} value={status}>
                        {APPLICATION_STATUS_LABELS[status]}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label htmlFor="job-detail-ranking-min-score-input" className="label mb-1 block">Min. Score</label>
                  <input id="job-detail-ranking-min-score-input"
                    type="number"
                    min={0}
                    max={100}
                    value={rankingMinScoreInput}
                    onChange={(e) => setRankingMinScoreInput(e.target.value)}
                    placeholder="0"
                    className="input w-24"
                  />
                </div>
                <div className="flex-1 min-w-[180px]">
                  <label htmlFor="job-detail-ranking-search-input" className="label mb-1 block">Search Candidate</label>
                  <input id="job-detail-ranking-search-input"
                    type="text"
                    value={rankingSearchInput}
                    onChange={(e) => setRankingSearchInput(e.target.value)}
                    placeholder="Name or email..."
                    className="input w-full"
                  />
                </div>
                <button type="submit" className="btn btn-primary">
                  Apply
                </button>
                <button type="button" onClick={handleClearRankingFilters} className="btn btn-secondary">
                  Clear
                </button>
              </form>

              {rankingLoading ? (
                <div className="p-8 text-center">
                  <Loader2 className="w-6 h-6 text-primary-600 animate-spin mx-auto" />
                </div>
              ) : rankingError ? (
                <div className="p-8 text-center">
                  <AlertCircle className="w-10 h-10 text-mentor-error mx-auto mb-3" />
                  <p className="text-sm text-mentor-text-secondary mb-4">{rankingError}</p>
                  <button onClick={fetchRanking} className="btn btn-primary">
                    Try Again
                  </button>
                </div>
              ) : !ranking || ranking.summary.totalApplications === 0 ? (
                <p className="text-sm text-mentor-text-secondary text-center py-6">No applications yet.</p>
              ) : (
                <>
                  <p className="text-xs text-mentor-text-muted mb-3">
                    {ranking.summary.rankedCount} ranked &middot; {ranking.summary.unrankedCount} not yet ranked
                    {ranking.summary.averageScore !== undefined && (
                      <>
                        {' '}
                        &middot; avg {ranking.summary.averageScore} &middot; high {ranking.summary.highestScore} &middot; low{' '}
                        {ranking.summary.lowestScore}
                      </>
                    )}
                  </p>

                  {ranking.ranked.length === 0 ? (
                    <p className="text-sm text-mentor-text-secondary py-4">
                      {Object.keys(appliedRankingFilters).some((k) => (appliedRankingFilters as any)[k])
                        ? 'No ranked candidates match these filters.'
                        : 'No candidates have an explainable score yet.'}
                    </p>
                  ) : (
                    <div tabIndex={0} role="region" aria-label="Scrollable content" className="overflow-x-auto -mx-2">
                      <table className="w-full text-sm">
                        <thead>
                          <tr className="text-left text-xs text-mentor-text-muted border-b border-mentor-border">
                            <th className="px-2 py-2 font-medium">Rank</th>
                            <th className="px-2 py-2 font-medium">Candidate</th>
                            <th className="px-2 py-2 font-medium">Status</th>
                            <th className="px-2 py-2 font-medium">Explainable</th>
                            <th className="px-2 py-2 font-medium">AI Score</th>
                            <th className="px-2 py-2 font-medium">Recommendation</th>
                            <th className="px-2 py-2 font-medium">Gaps</th>
                            <th className="px-2 py-2 font-medium">Applied</th>
                            <th className="px-2 py-2 font-medium">Shortlist</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-mentor-border">
                          {ranking.ranked.map((row) => (
                            <tr key={row.applicationId}>
                              <td className="px-2 py-2.5 font-semibold text-mentor-text">#{row.rank}</td>
                              <td className="px-2 py-2.5">
                                <Link
                                  to={`/organizations/${organizationId}/employer/candidates/${row.candidate.id}`}
                                  className="font-medium text-mentor-text hover:underline"
                                >
                                  {row.candidate.firstName} {row.candidate.lastName}
                                </Link>
                                <p className="text-xs text-mentor-text-muted">{row.candidate.email}</p>
                              </td>
                              <td className="px-2 py-2.5">
                                <span className={`badge ${APPLICATION_STATUS_BADGE[row.applicationStatus]}`}>
                                  {APPLICATION_STATUS_LABELS[row.applicationStatus]}
                                </span>
                              </td>
                              <td className="px-2 py-2.5 font-semibold text-mentor-text">{row.explainableScore}/100</td>
                              <td className="px-2 py-2.5 text-mentor-text-secondary">{row.aiScreeningScore}/100</td>
                              <td className="px-2 py-2.5">
                                <span className={`badge ${RECOMMENDATION_BADGE[row.recommendation]}`}>
                                  {RECOMMENDATION_LABELS[row.recommendation]}
                                </span>
                              </td>
                              <td className="px-2 py-2.5 text-xs text-mentor-text-secondary whitespace-nowrap">
                                {row.gapSummary ? `${row.gapSummary.criticalGapCount}c / ${row.gapSummary.highGapCount}h` : '—'}
                              </td>
                              <td className="px-2 py-2.5 text-xs text-mentor-text-muted whitespace-nowrap">
                                <Link to={`/organizations/${organizationId}/employer/applications/${row.applicationId}`} className="hover:underline">
                                  {formatDate(row.scoredAt)}
                                </Link>
                              </td>
                              <td className="px-2 py-2.5 whitespace-nowrap">
                                {row.applicationStatus === 'shortlisted' ? (
                                  <span className="badge badge-success">Shortlisted</span>
                                ) : row.applicationStatus === 'screening' && canShortlist ? (
                                  <button
                                    onClick={() => handleShortlist(row.applicationId, `${row.candidate.firstName} ${row.candidate.lastName}`)}
                                    disabled={shortlistingApplicationId === row.applicationId}
                                    className="btn btn-secondary px-3 py-1.5 text-xs"
                                  >
                                    <Star size={14} />
                                    {shortlistingApplicationId === row.applicationId ? 'Shortlisting...' : 'Shortlist'}
                                  </button>
                                ) : (
                                  <span className="text-xs text-mentor-text-muted">—</span>
                                )}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}

                  {shortlistActionError && (
                    <div className="flex items-start gap-2 bg-red-50 dark:bg-future-error/10 border border-red-200 dark:border-future-error/20 rounded-lg p-3 mt-3">
                      <AlertCircle size={16} className="text-mentor-error mt-0.5 shrink-0" />
                      <p className="text-sm text-mentor-error">{shortlistActionError}</p>
                    </div>
                  )}

                  {ranking.unranked.length > 0 && (
                    <div className="mt-5 pt-4 border-t border-mentor-border">
                      <p className="label mb-2">Not yet ranked</p>
                      <div className="divide-y divide-mentor-border">
                        {ranking.unranked.map((row) => (
                          <Link
                            key={row.applicationId}
                            to={`/organizations/${organizationId}/employer/applications/${row.applicationId}`}
                            className="flex items-center justify-between gap-3 py-2.5 hover:bg-mentor-surface transition-colors -mx-2 px-2 rounded"
                          >
                            <div className="min-w-0">
                              <p className="text-sm font-medium text-mentor-text truncate">
                                {row.candidate.firstName} {row.candidate.lastName}
                              </p>
                              <p className="text-xs text-mentor-text-muted truncate">{row.candidate.email}</p>
                            </div>
                            <span className="badge badge-neutral shrink-0">{UNRANKED_REASON_LABELS[row.reason] || row.reason}</span>
                          </Link>
                        ))}
                      </div>
                    </div>
                  )}
                </>
              )}
            </div>

            <div className="card mt-6">
              <h2 className="section-title flex items-center gap-2 mb-1">
                <Scale size={18} className="text-mentor-text-muted" />
                Assessment Comparison
              </h2>
              <p className="text-xs text-mentor-text-muted mb-4">
                Ordered by finalized post-assessment evidence (comparisonPosition) — distinct from Candidate Ranking above, which uses
                pre-interview screening scores.
              </p>

              <form onSubmit={handleApplyComparisonFilters} className="flex flex-wrap items-end gap-3 mb-4">
                <div>
                  <label htmlFor="job-detail-comparison-status-input" className="label mb-1 block">Status</label>
                  <select id="job-detail-comparison-status-input"
                    value={comparisonStatusInput}
                    onChange={(e) => setComparisonStatusInput(e.target.value as EmployerJobApplicationStatus | '')}
                    className="input"
                  >
                    <option value="">All statuses</option>
                    {APPLICATION_STATUS_OPTIONS.map((status) => (
                      <option key={status} value={status}>
                        {APPLICATION_STATUS_LABELS[status]}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label htmlFor="job-detail-comparison-min-score-input" className="label mb-1 block">Min. Overall Score</label>
                  <input id="job-detail-comparison-min-score-input"
                    type="number"
                    min={0}
                    max={100}
                    value={comparisonMinScoreInput}
                    onChange={(e) => setComparisonMinScoreInput(e.target.value)}
                    placeholder="0"
                    className="input w-24"
                  />
                </div>
                <div className="flex-1 min-w-[180px]">
                  <label htmlFor="job-detail-comparison-search-input" className="label mb-1 block">Search Candidate</label>
                  <input id="job-detail-comparison-search-input"
                    type="text"
                    value={comparisonSearchInput}
                    onChange={(e) => setComparisonSearchInput(e.target.value)}
                    placeholder="First or last name..."
                    className="input w-full"
                  />
                </div>
                <button type="submit" className="btn btn-primary">
                  Apply
                </button>
                <button type="button" onClick={handleClearComparisonFilters} className="btn btn-secondary">
                  Clear
                </button>
              </form>

              {comparisonLoading ? (
                <div className="p-8 text-center">
                  <Loader2 className="w-6 h-6 text-primary-600 animate-spin mx-auto" />
                </div>
              ) : comparisonError ? (
                <div className="p-8 text-center">
                  <AlertCircle className="w-10 h-10 text-mentor-error mx-auto mb-3" />
                  <p className="text-sm text-mentor-text-secondary mb-4">{comparisonError}</p>
                  <button onClick={fetchComparison} className="btn btn-primary">
                    Try Again
                  </button>
                </div>
              ) : !comparison || comparison.summary.totalApplications === 0 ? (
                <p className="text-sm text-mentor-text-secondary text-center py-6">No applications yet.</p>
              ) : (
                <>
                  <div className="grid grid-cols-2 sm:grid-cols-3 gap-3 mb-4">
                    <div className="surface-muted p-3">
                      <p className="text-xs text-mentor-text-muted">Finalized</p>
                      <p className="text-lg font-semibold text-mentor-text">{comparison.summary.finalizedCount}</p>
                    </div>
                    <div className="surface-muted p-3">
                      <p className="text-xs text-mentor-text-muted">Awaiting Finalization</p>
                      <p className="text-lg font-semibold text-mentor-text">{comparison.summary.notReadyCount}</p>
                    </div>
                    <div className="surface-muted p-3">
                      <p className="text-xs text-mentor-text-muted">Average Score</p>
                      <p className="text-lg font-semibold text-mentor-text">
                        {comparison.summary.averageOverallScore !== undefined ? `${comparison.summary.averageOverallScore}/100` : '—'}
                      </p>
                    </div>
                  </div>

                  {comparison.comparison.length === 0 ? (
                    <p className="text-sm text-mentor-text-secondary py-4">
                      {Object.keys(appliedComparisonFilters).some((k) => (appliedComparisonFilters as any)[k])
                        ? 'No finalized candidates match these filters.'
                        : 'No candidates have a finalized assessment yet.'}
                    </p>
                  ) : (
                    <div tabIndex={0} role="region" aria-label="Scrollable content" className="overflow-x-auto -mx-2">
                      <table className="w-full text-sm">
                        <thead>
                          <tr className="text-left text-xs text-mentor-text-muted border-b border-mentor-border">
                            <th className="px-2 py-2 font-medium">#</th>
                            <th className="px-2 py-2 font-medium">Candidate</th>
                            <th className="px-2 py-2 font-medium">Status</th>
                            <th className="px-2 py-2 font-medium">Overall</th>
                            <th className="px-2 py-2 font-medium">Rubric</th>
                            <th className="px-2 py-2 font-medium">Coverage</th>
                            <th className="px-2 py-2 font-medium">Weight</th>
                            <th className="px-2 py-2 font-medium">Evidence</th>
                            <th className="px-2 py-2 font-medium">Follow-up</th>
                            <th className="px-2 py-2 font-medium">Finalized</th>
                            <th className="px-2 py-2 font-medium" />
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-mentor-border">
                          {comparison.comparison.map((row) => (
                            <React.Fragment key={row.applicationId}>
                              <tr>
                                <td className="px-2 py-2.5 font-semibold text-mentor-text">#{row.comparisonPosition}</td>
                                <td className="px-2 py-2.5">
                                  <Link
                                    to={`/organizations/${organizationId}/employer/applications/${row.applicationId}`}
                                    className="font-medium text-mentor-text hover:underline"
                                  >
                                    {row.candidate.firstName} {row.candidate.lastName}
                                  </Link>
                                </td>
                                <td className="px-2 py-2.5">
                                  <span className={`badge ${APPLICATION_STATUS_BADGE[row.applicationStatus]}`}>
                                    {APPLICATION_STATUS_LABELS[row.applicationStatus]}
                                  </span>
                                </td>
                                <td className="px-2 py-2.5 font-semibold text-mentor-text">{row.assessment.overallScore}/100</td>
                                <td className="px-2 py-2.5 text-mentor-text-secondary">{row.assessment.averageRubricScore}/5</td>
                                <td className="px-2 py-2.5 text-mentor-text-secondary">{row.assessment.competencyCoveragePercent}%</td>
                                <td className="px-2 py-2.5 text-mentor-text-secondary">{row.assessment.assessedWeight}%</td>
                                <td className="px-2 py-2.5 text-xs text-mentor-text-secondary whitespace-nowrap">
                                  {row.assessment.evidenceSummary.strongCount}s/{row.assessment.evidenceSummary.sufficientCount}sf/
                                  {row.assessment.evidenceSummary.partialCount}p/{row.assessment.evidenceSummary.insufficientCount}i
                                </td>
                                <td className="px-2 py-2.5 text-xs text-mentor-text-secondary whitespace-nowrap">
                                  {row.assessment.evidenceSummary.followUpCompetencyCount} (
                                  {row.assessment.evidenceSummary.criticalFollowUpCount} critical)
                                </td>
                                <td className="px-2 py-2.5 text-xs text-mentor-text-muted whitespace-nowrap">
                                  {formatDate(row.assessment.finalizedAt)}
                                </td>
                                <td className="px-2 py-2.5 whitespace-nowrap">
                                  <button
                                    onClick={() =>
                                      setExpandedComparisonRow(expandedComparisonRow === row.applicationId ? null : row.applicationId)
                                    }
                                    className="btn btn-secondary px-2 py-1"
                                    aria-label="Toggle competency detail"
                                  >
                                    {expandedComparisonRow === row.applicationId ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
                                  </button>
                                </td>
                              </tr>
                              {expandedComparisonRow === row.applicationId && (
                                <tr>
                                  <td colSpan={11} className="px-2 py-3 bg-mentor-surface">
                                    <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
                                      {row.competencies.map((c) => (
                                        <div key={c.competencyName} className="surface-muted p-2">
                                          <p className="text-xs font-medium text-mentor-text">
                                            {c.competencyName} <span className="text-mentor-text-muted capitalize">({c.importance})</span>
                                          </p>
                                          <p className="text-xs text-mentor-text-secondary">
                                            JD Weight: {c.jdWeight}% &middot; Score: {c.score}/5 &middot;{' '}
                                            <span className="capitalize">{c.evidenceStatus}</span>
                                          </p>
                                        </div>
                                      ))}
                                    </div>
                                  </td>
                                </tr>
                              )}
                            </React.Fragment>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}

                  {comparison.notReady.length > 0 && (
                    <div className="mt-5 pt-4 border-t border-mentor-border">
                      <p className="label mb-2">Assessment not finalized</p>
                      <div className="divide-y divide-mentor-border">
                        {comparison.notReady.map((row) => (
                          <Link
                            key={row.applicationId}
                            to={`/organizations/${organizationId}/employer/applications/${row.applicationId}`}
                            className="flex items-center justify-between gap-3 py-2.5 hover:bg-mentor-surface transition-colors -mx-2 px-2 rounded"
                          >
                            <p className="text-sm font-medium text-mentor-text truncate">
                              {row.candidate.firstName} {row.candidate.lastName}
                            </p>
                            <span className="badge badge-neutral shrink-0">Assessment not finalized</span>
                          </Link>
                        ))}
                      </div>
                    </div>
                  )}
                </>
              )}
            </div>

            <div className="card mt-6">
              <h2 className="section-title flex items-center gap-2 mb-1">
                <LayoutGrid size={18} className="text-mentor-text-muted" />
                Hiring Pipeline
              </h2>
              <p className="text-xs text-mentor-text-muted mb-4">
                Existing application stages — moving a card here changes the application's real status. Distinct from Screening Ranking
                and Assessment Comparison above.
              </p>

              <div className="flex flex-wrap items-end gap-3 mb-4">
                <div className="flex-1 min-w-[180px]">
                  <label htmlFor="job-detail-pipeline-search-input" className="label mb-1 block">Search Candidate</label>
                  <input id="job-detail-pipeline-search-input"
                    type="text"
                    value={pipelineSearchInput}
                    onChange={(e) => setPipelineSearchInput(e.target.value)}
                    placeholder="Name..."
                    className="input w-full"
                  />
                </div>
                <label className="flex items-center gap-2 text-sm text-mentor-text-secondary pb-2">
                  <input
                    type="checkbox"
                    checked={pipelineFinalizedOnly}
                    onChange={(e) => setPipelineFinalizedOnly(e.target.checked)}
                  />
                  Finalized assessment only
                </label>
              </div>

              {pipelineLoading ? (
                <div className="p-8 text-center">
                  <Loader2 className="w-6 h-6 text-primary-600 animate-spin mx-auto" />
                </div>
              ) : pipelineError ? (
                <div className="p-8 text-center">
                  <AlertCircle className="w-10 h-10 text-mentor-error mx-auto mb-3" />
                  <p className="text-sm text-mentor-text-secondary mb-4">{pipelineError}</p>
                  <button onClick={fetchPipeline} className="btn btn-primary">
                    Try Again
                  </button>
                </div>
              ) : !pipeline || pipeline.summary.totalActiveApplications === 0 ? (
                <p className="text-sm text-mentor-text-secondary text-center py-6">No applications yet.</p>
              ) : (
                <>
                  <p className="text-xs text-mentor-text-muted mb-3">
                    {pipeline.summary.totalActiveApplications} active &middot; {pipeline.summary.finalizedAssessmentCount} finalized
                    assessments &middot; {pipeline.summary.offerCount} offer &middot; {pipeline.summary.hiredCount} hired &middot;{' '}
                    {pipeline.summary.rejectedCount} rejected
                  </p>

                  {moveStageError && (
                    <div className="flex items-start gap-2 bg-red-50 dark:bg-future-error/10 border border-red-200 dark:border-future-error/20 rounded-lg p-3 mb-3">
                      <AlertCircle size={16} className="text-mentor-error mt-0.5 shrink-0" />
                      <p className="text-sm text-mentor-error">{moveStageError}</p>
                    </div>
                  )}

                  {/* Desktop: Kanban-style row of columns */}
                  <div className="hidden md:flex gap-4 overflow-x-auto pb-2">
                    {pipeline.columns.map((column) => {
                      const visibleApps = column.applications.filter(pipelineMatchesFilters);
                      return (
                        <div key={column.status} className="w-64 shrink-0 surface-muted p-3">
                          <p className="text-sm font-medium text-mentor-text mb-2">
                            {APPLICATION_STATUS_LABELS[column.status]} <span className="text-mentor-text-muted">({column.count})</span>
                          </p>
                          <div className="space-y-2">
                            {visibleApps.length === 0 ? (
                              <p className="text-xs text-mentor-text-muted">No candidates.</p>
                            ) : (
                              visibleApps.map((app) => (
                                <div key={app.applicationId} className="card p-2.5">
                                  <Link
                                    to={`/organizations/${organizationId}/employer/applications/${app.applicationId}`}
                                    className="text-sm font-medium text-mentor-text hover:underline"
                                  >
                                    {app.candidate.firstName} {app.candidate.lastName}
                                  </Link>
                                  <p className="text-xs text-mentor-text-muted">Applied {formatDate(app.appliedAt)}</p>
                                  {app.assessment.finalized ? (
                                    <div className="mt-1 space-y-0.5">
                                      <span className="badge badge-success">Finalized</span>
                                      <p className="text-xs text-mentor-text-secondary">
                                        {app.assessment.overallScore}/100 &middot; {app.assessment.competencyCoveragePercent}% coverage
                                        {app.assessment.criticalFollowUpCount !== undefined &&
                                        app.assessment.criticalFollowUpCount > 0
                                          ? ` · ${app.assessment.criticalFollowUpCount} critical follow-up`
                                          : ''}
                                      </p>
                                    </div>
                                  ) : (
                                    <span className="badge badge-neutral mt-1">Not finalized</span>
                                  )}
                                  {canManage && EMPLOYER_JOB_APPLICATION_STATUS_TRANSITIONS[app.status]?.length > 0 && (
                                    <select
                                      value=""
                                      disabled={movingApplicationId === app.applicationId}
                                      aria-label={`Move ${app.candidate.firstName} ${app.candidate.lastName} to stage`}
                                      onChange={(e) => {
                                        const target = e.target.value as EmployerJobApplicationStatus;
                                        e.target.value = '';
                                        if (target) {
                                          handleMoveStage(app.applicationId, `${app.candidate.firstName} ${app.candidate.lastName}`, target);
                                        }
                                      }}
                                      className="input w-full mt-2 text-xs"
                                    >
                                      <option value="">Move to...</option>
                                      {EMPLOYER_JOB_APPLICATION_STATUS_TRANSITIONS[app.status].map((nextStatus) => (
                                        <option key={nextStatus} value={nextStatus}>
                                          {APPLICATION_STATUS_LABELS[nextStatus]}
                                        </option>
                                      ))}
                                    </select>
                                  )}
                                </div>
                              ))
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>

                  {/* Mobile: stacked stage sections */}
                  <div className="md:hidden space-y-4">
                    {pipeline.columns.map((column) => {
                      const visibleApps = column.applications.filter(pipelineMatchesFilters);
                      if (visibleApps.length === 0) return null;
                      return (
                        <div key={column.status}>
                          <p className="label mb-2">
                            {APPLICATION_STATUS_LABELS[column.status]} ({column.count})
                          </p>
                          <div className="space-y-2">
                            {visibleApps.map((app) => (
                              <div key={app.applicationId} className="surface-muted p-3">
                                <Link
                                  to={`/organizations/${organizationId}/employer/applications/${app.applicationId}`}
                                  className="text-sm font-medium text-mentor-text hover:underline"
                                >
                                  {app.candidate.firstName} {app.candidate.lastName}
                                </Link>
                                <p className="text-xs text-mentor-text-muted">Applied {formatDate(app.appliedAt)}</p>
                                {app.assessment.finalized ? (
                                  <p className="text-xs text-mentor-text-secondary mt-1">
                                    <span className="badge badge-success">Finalized</span> {app.assessment.overallScore}/100 &middot;{' '}
                                    {app.assessment.competencyCoveragePercent}% coverage
                                  </p>
                                ) : (
                                  <span className="badge badge-neutral mt-1">Not finalized</span>
                                )}
                                {canManage && EMPLOYER_JOB_APPLICATION_STATUS_TRANSITIONS[app.status]?.length > 0 && (
                                  <select
                                    value=""
                                    disabled={movingApplicationId === app.applicationId}
                                    onChange={(e) => {
                                      const target = e.target.value as EmployerJobApplicationStatus;
                                      e.target.value = '';
                                      if (target) {
                                        handleMoveStage(app.applicationId, `${app.candidate.firstName} ${app.candidate.lastName}`, target);
                                      }
                                    }}
                                    aria-label={`Move ${app.candidate.firstName} ${app.candidate.lastName} to stage`}
                                    className="input w-full mt-2 text-xs"
                                  >
                                    <option value="">Move to...</option>
                                    {EMPLOYER_JOB_APPLICATION_STATUS_TRANSITIONS[app.status].map((nextStatus) => (
                                      <option key={nextStatus} value={nextStatus}>
                                        {APPLICATION_STATUS_LABELS[nextStatus]}
                                      </option>
                                    ))}
                                  </select>
                                )}
                              </div>
                            ))}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </>
              )}
            </div>
            </>
            )}

            <div className="card mt-6">
              <h2 className="section-title flex items-center gap-2 mb-1">
                <BarChart3 size={18} className="text-mentor-text-muted" />
                Pipeline Analytics
              </h2>
              <p className="text-xs text-mentor-text-muted mb-4">
                Deterministic funnel &amp; conversion analytics — no AI, never persisted.
              </p>

              {pipelineAnalyticsLoading ? (
                <div className="p-8 text-center">
                  <Loader2 className="w-6 h-6 text-primary-600 animate-spin mx-auto" />
                </div>
              ) : pipelineAnalyticsError ? (
                <div className="p-8 text-center">
                  <AlertCircle className="w-10 h-10 text-mentor-error mx-auto mb-3" />
                  <p className="text-sm text-mentor-text-secondary mb-4">{pipelineAnalyticsError}</p>
                  <button onClick={fetchPipelineAnalytics} className="btn btn-primary">
                    Try Again
                  </button>
                </div>
              ) : !pipelineAnalytics || pipelineAnalytics.currentPipeline.totalActiveApplications === 0 ? (
                <p className="text-sm text-mentor-text-secondary text-center py-6">No applications yet.</p>
              ) : (
                <div className="space-y-6">
                  {!pipelineAnalytics.dataCoverage.historicalTrackingComplete && (
                    <div className="flex items-start gap-2 bg-amber-50 dark:bg-future-warning/10 border border-amber-200 dark:border-future-warning/20 rounded-lg p-3">
                      <AlertCircle size={16} className="text-mentor-warning mt-0.5 shrink-0" />
                      <p className="text-sm text-amber-800 dark:text-future-warning">
                        Historical funnel analytics are based only on tracked activity since pipeline history was introduced.
                      </p>
                    </div>
                  )}

                  <div>
                    <p className="label mb-2">Current Pipeline ({pipelineAnalytics.currentPipeline.totalActiveApplications} active)</p>
                    <div className="space-y-1.5">
                      {pipelineAnalytics.currentPipeline.stages.map((s) => {
                        const pct =
                          pipelineAnalytics.currentPipeline.totalActiveApplications > 0
                            ? (s.count / pipelineAnalytics.currentPipeline.totalActiveApplications) * 100
                            : 0;
                        return (
                          <div key={s.status} className="flex items-center gap-2">
                            <span className="text-xs text-mentor-text-secondary w-24 shrink-0">{APPLICATION_STATUS_LABELS[s.status]}</span>
                            <div className="flex-1 h-2 rounded bg-mentor-surface overflow-hidden">
                              <div className="h-full bg-primary-500 dark:bg-future-violet" style={{ width: `${pct}%` }} />
                            </div>
                            <span className="text-xs text-mentor-text-muted w-8 text-right shrink-0">{s.count}</span>
                          </div>
                        );
                      })}
                    </div>
                  </div>

                  <div>
                    <p className="label mb-2">Observed Funnel (stored activity only)</p>
                    <div className="space-y-1.5">
                      {pipelineAnalytics.observedFunnel.map((f) => (
                        <div key={f.stage} className="flex items-center gap-2">
                          <span className="text-xs text-mentor-text-secondary w-24 shrink-0">{APPLICATION_STATUS_LABELS[f.stage]}</span>
                          <span className="text-sm font-medium text-mentor-text w-10 shrink-0">{f.observedReachedCount}</span>
                          <span className="text-xs text-mentor-text-muted">
                            {f.conversionFromPreviousPercent !== null ? `${f.conversionFromPreviousPercent}% conversion` : '—'}
                          </span>
                        </div>
                      ))}
                    </div>
                  </div>

                  <div className="grid grid-cols-2 sm:grid-cols-5 gap-3">
                    <div className="surface-muted p-3">
                      <p className="text-xs text-mentor-text-muted">Open Pipeline</p>
                      <p className="text-lg font-semibold text-mentor-text">{pipelineAnalytics.outcomes.openPipelineCount}</p>
                    </div>
                    <div className="surface-muted p-3">
                      <p className="text-xs text-mentor-text-muted">Offer</p>
                      <p className="text-lg font-semibold text-mentor-text">{pipelineAnalytics.outcomes.offerCount}</p>
                    </div>
                    <div className="surface-muted p-3">
                      <p className="text-xs text-mentor-text-muted">Hired</p>
                      <p className="text-lg font-semibold text-mentor-text">{pipelineAnalytics.outcomes.hiredCount}</p>
                    </div>
                    <div className="surface-muted p-3">
                      <p className="text-xs text-mentor-text-muted">Rejected</p>
                      <p className="text-lg font-semibold text-mentor-text">{pipelineAnalytics.outcomes.rejectedCount}</p>
                    </div>
                    <div className="surface-muted p-3">
                      <p className="text-xs text-mentor-text-muted">Withdrawn</p>
                      <p className="text-lg font-semibold text-mentor-text">{pipelineAnalytics.outcomes.withdrawnCount}</p>
                    </div>
                  </div>

                  <div>
                    <p className="label mb-2">Stage Transition Timing (observed only)</p>
                    <div tabIndex={0} role="region" aria-label="Scrollable content" className="overflow-x-auto -mx-2">
                      <table className="w-full text-sm">
                        <thead>
                          <tr className="text-left text-xs text-mentor-text-muted border-b border-mentor-border">
                            <th className="px-2 py-2 font-medium">Transition</th>
                            <th className="px-2 py-2 font-medium">Samples</th>
                            <th className="px-2 py-2 font-medium">Avg</th>
                            <th className="px-2 py-2 font-medium">Median</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-mentor-border">
                          {pipelineAnalytics.transitionTiming.map((t) => (
                            <tr key={t.transition}>
                              <td className="px-2 py-2 text-xs text-mentor-text-secondary">{t.transition.replace('_to_', ' → ')}</td>
                              <td className="px-2 py-2 text-xs text-mentor-text-muted">{t.observedSampleCount}</td>
                              <td className="px-2 py-2 text-xs text-mentor-text-secondary">
                                {t.averageHours !== undefined ? `${t.averageHours}h` : '—'}
                              </td>
                              <td className="px-2 py-2 text-xs text-mentor-text-secondary">
                                {t.medianHours !== undefined ? `${t.medianHours}h` : '—'}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </div>

                  <p className="text-xs text-mentor-text-muted">
                    Tracking coverage: {pipelineAnalytics.dataCoverage.trackedApplications}/{pipelineAnalytics.dataCoverage.totalApplications}{' '}
                    applications ({pipelineAnalytics.dataCoverage.trackingCoveragePercent}%)
                  </p>
                </div>
              )}
            </div>

            {canViewAnalytics && (
            <div className="card mt-6">
              <h2 className="section-title flex items-center gap-2 mb-1">
                <Activity size={18} className="text-mentor-text-muted" />
                Collaboration Analytics
              </h2>
              <p className="text-xs text-mentor-text-muted mb-4">
                Collaboration activity &amp; communication activity — deterministic counts, never a recruiter performance score.
              </p>

              {collaborationAnalyticsLoading ? (
                <div className="p-8 text-center">
                  <Loader2 className="w-6 h-6 text-primary-600 animate-spin mx-auto" />
                </div>
              ) : collaborationAnalyticsError ? (
                <div className="p-8 text-center">
                  <AlertCircle className="w-10 h-10 text-mentor-error mx-auto mb-3" />
                  <p className="text-sm text-mentor-text-secondary mb-4">{collaborationAnalyticsError}</p>
                  <button onClick={fetchCollaborationAnalytics} className="btn btn-primary">
                    Try Again
                  </button>
                </div>
              ) : !collaborationAnalytics || collaborationAnalytics.coverage.totalApplications === 0 ? (
                <p className="text-sm text-mentor-text-secondary text-center py-6">No applications yet.</p>
              ) : (
                <div className="space-y-6">
                  <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3">
                    <div className="surface-muted p-3">
                      <p className="text-xs text-mentor-text-muted">With Collaborators</p>
                      <p className="text-lg font-semibold text-mentor-text">
                        {collaborationAnalytics.coverage.applicationsWithCollaborators}
                      </p>
                    </div>
                    <div className="surface-muted p-3">
                      <p className="text-xs text-mentor-text-muted">Internal Notes</p>
                      <p className="text-lg font-semibold text-mentor-text">{collaborationAnalytics.collaboration.totalInternalNotes}</p>
                    </div>
                    <div className="surface-muted p-3">
                      <p className="text-xs text-mentor-text-muted">Mentions</p>
                      <p className="text-lg font-semibold text-mentor-text">{collaborationAnalytics.collaboration.totalMentions}</p>
                    </div>
                    <div className="surface-muted p-3">
                      <p className="text-xs text-mentor-text-muted">Communications</p>
                      <p className="text-lg font-semibold text-mentor-text">{collaborationAnalytics.communication.totalCommunications}</p>
                    </div>
                    <div className="surface-muted p-3">
                      <p className="text-xs text-mentor-text-muted">Decision Logs</p>
                      <p className="text-lg font-semibold text-mentor-text">{collaborationAnalytics.decisionActivity.totalDecisionLogs}</p>
                    </div>
                    <div className="surface-muted p-3">
                      <p className="text-xs text-mentor-text-muted">Unread Notifications</p>
                      <p className="text-lg font-semibold text-mentor-text">{collaborationAnalytics.notifications.unreadNotifications}</p>
                    </div>
                  </div>

                  <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
                    <div>
                      <p className="label mb-2">Collaborator Role Distribution</p>
                      <div className="space-y-1.5">
                        {Object.entries(collaborationAnalytics.collaboration.collaborationRoleCounts).map(([role, count]) => {
                          const max = Math.max(1, collaborationAnalytics.collaboration.totalCollaboratorAssignments);
                          return (
                            <div key={role} className="flex items-center gap-2">
                              <span className="text-xs text-mentor-text-secondary w-24 shrink-0 capitalize">{role}</span>
                              <div className="flex-1 h-2 rounded bg-mentor-surface overflow-hidden">
                                <div className="h-full bg-primary-500 dark:bg-future-violet" style={{ width: `${(count / max) * 100}%` }} />
                              </div>
                              <span className="text-xs text-mentor-text-muted w-8 text-right shrink-0">{count}</span>
                            </div>
                          );
                        })}
                      </div>
                    </div>

                    <div>
                      <p className="label mb-2">Communication Channel Distribution</p>
                      <div className="space-y-1.5">
                        {Object.entries(collaborationAnalytics.communication.channelCounts).map(([channel, count]) => {
                          const max = Math.max(1, collaborationAnalytics.communication.totalCommunications);
                          return (
                            <div key={channel} className="flex items-center gap-2">
                              <span className="text-xs text-mentor-text-secondary w-20 shrink-0 capitalize">{channel.replace('_', ' ')}</span>
                              <div className="flex-1 h-2 rounded bg-mentor-surface overflow-hidden">
                                <div className="h-full bg-primary-500 dark:bg-future-violet" style={{ width: `${(count / max) * 100}%` }} />
                              </div>
                              <span className="text-xs text-mentor-text-muted w-8 text-right shrink-0">{count}</span>
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  </div>

                  <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
                    <div>
                      <p className="label mb-2">Inbound vs Outbound</p>
                      <div className="flex items-center gap-4">
                        <span className="badge badge-info">Employer → Candidate: {collaborationAnalytics.communication.outboundCount}</span>
                        <span className="badge badge-neutral">Candidate → Employer: {collaborationAnalytics.communication.inboundCount}</span>
                      </div>
                    </div>

                    <div>
                      <p className="label mb-2">Observed Response Time</p>
                      {collaborationAnalytics.communication.observedResponseSamples > 0 ? (
                        <p className="text-sm text-mentor-text-secondary">
                          Avg {collaborationAnalytics.communication.averageResponseHours}h &middot; Median{' '}
                          {collaborationAnalytics.communication.medianResponseHours}h &middot;{' '}
                          {collaborationAnalytics.communication.observedResponseSamples} observed sample
                          {collaborationAnalytics.communication.observedResponseSamples === 1 ? '' : 's'}
                        </p>
                      ) : (
                        <p className="text-sm text-mentor-text-muted">No observed inbound → outbound pairs yet.</p>
                      )}
                    </div>
                  </div>

                  <div>
                    <p className="label mb-2">Communication Type Distribution</p>
                    <div className="space-y-1.5">
                      {Object.entries(collaborationAnalytics.communication.typeCounts)
                        .filter(([, count]) => count > 0)
                        .map(([type, count]) => {
                          const max = Math.max(1, collaborationAnalytics.communication.totalCommunications);
                          return (
                            <div key={type} className="flex items-center gap-2">
                              <span className="text-xs text-mentor-text-secondary w-40 shrink-0 capitalize">{type.replace(/_/g, ' ')}</span>
                              <div className="flex-1 h-2 rounded bg-mentor-surface overflow-hidden">
                                <div className="h-full bg-primary-500 dark:bg-future-violet" style={{ width: `${(count / max) * 100}%` }} />
                              </div>
                              <span className="text-xs text-mentor-text-muted w-8 text-right shrink-0">{count}</span>
                            </div>
                          );
                        })}
                      {collaborationAnalytics.communication.totalCommunications === 0 && (
                        <p className="text-xs text-mentor-text-muted">No communications recorded yet.</p>
                      )}
                    </div>
                  </div>

                  <div>
                    <p className="label mb-2">30-Day Activity Trend (UTC)</p>
                    <div className="flex items-end gap-0.5 h-24 overflow-x-auto">
                      {collaborationAnalytics.activityTrend.map((day) => {
                        const total = day.notes + day.communications + day.decisions;
                        const max = Math.max(1, ...collaborationAnalytics.activityTrend.map((d) => d.notes + d.communications + d.decisions));
                        return (
                          <div
                            key={day.date}
                            title={`${day.date}: ${day.notes} notes, ${day.communications} communications, ${day.decisions} decisions`}
                            className="w-2.5 bg-primary-500 rounded-t shrink-0"
                            style={{ height: `${Math.max(2, (total / max) * 100)}%` }}
                          />
                        );
                      })}
                    </div>
                  </div>
                </div>
              )}
            </div>
            )}

            {canViewCandidates && (
            <div className="card mt-6">
              <h2 className="section-title flex items-center gap-2 mb-4">
                <Star size={18} className="text-mentor-text-muted" />
                Shortlisted Candidates
              </h2>

              {jobShortlistLoading ? (
                <div className="p-6 text-center">
                  <Loader2 className="w-6 h-6 text-primary-600 animate-spin mx-auto" />
                </div>
              ) : jobShortlistError ? (
                <div className="p-6 text-center">
                  <AlertCircle className="w-10 h-10 text-mentor-error mx-auto mb-3" />
                  <p className="text-sm text-mentor-text-secondary mb-4">{jobShortlistError}</p>
                  <button onClick={fetchJobShortlist} className="btn btn-primary">
                    Try Again
                  </button>
                </div>
              ) : jobShortlist.length === 0 ? (
                <p className="text-sm text-mentor-text-secondary text-center py-6">No candidates shortlisted yet.</p>
              ) : (
                <div className="divide-y divide-mentor-border">
                  {jobShortlist.map((row) => (
                    <div key={row.applicationId} className="flex flex-col sm:flex-row sm:items-center gap-2 py-3">
                      <div className="flex-1 min-w-0">
                        {row.candidate ? (
                          <Link
                            to={`/organizations/${organizationId}/employer/candidates/${row.candidate.id}`}
                            className="text-sm font-medium text-mentor-text hover:underline"
                          >
                            {row.candidate.firstName} {row.candidate.lastName}
                          </Link>
                        ) : (
                          <p className="text-sm font-medium text-mentor-text">Unknown candidate</p>
                        )}
                        <p className="text-xs text-mentor-text-muted">{row.candidate?.email || '—'}</p>
                      </div>
                      <div className="flex items-center gap-2 flex-wrap shrink-0">
                        {row.explainableScore !== null && (
                          <span className="text-sm font-semibold text-mentor-text">{row.explainableScore}/100</span>
                        )}
                        <span className={`badge ${APPLICATION_STATUS_BADGE[row.applicationStatus]}`}>
                          {APPLICATION_STATUS_LABELS[row.applicationStatus]}
                        </span>
                        <Link
                          to={`/organizations/${organizationId}/employer/applications/${row.applicationId}`}
                          className="text-xs text-mentor-text-muted hover:underline whitespace-nowrap"
                        >
                          {row.shortlistedAt ? formatDate(row.shortlistedAt) : '—'}
                        </Link>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
            )}

            <div className="card mt-6">
              <div className="flex items-center justify-between gap-3 flex-wrap mb-1">
                <h2 className="section-title">Workflow Automation</h2>
                {canManage && workflowRulesEditable && !showWorkflowForm && (
                  <button onClick={handleOpenCreateWorkflowRule} className="btn btn-primary px-3 py-1.5 text-xs">
                    Create Rule
                  </button>
                )}
              </div>
              <p className="text-xs text-mentor-text-muted mb-4">
                Deterministic (no AI) internal automation only — notes, notifications, and non-terminal pipeline moves. Never an
                automatic hire/reject decision.
              </p>
              {canManage && !workflowRulesEditable && (
                <p className="text-xs text-mentor-text-muted mb-4">
                  This job is {job.status} — its workflow rules can't be created or edited. You can still archive a rule to switch it off.
                </p>
              )}

              {showWorkflowForm && (
                <form onSubmit={handleSaveWorkflowRule} className="surface-muted p-4 space-y-3 mb-4">
                  <p className="text-sm font-medium text-mentor-text">{editingWorkflowRuleId ? 'Edit Rule' : 'Create Rule'}</p>
                  <div>
                    <label htmlFor="job-detail-workflow-name" className="label">Name</label>
                    <input id="job-detail-workflow-name" value={workflowName} onChange={(e) => setWorkflowName(e.target.value)} className="input" maxLength={200} />
                  </div>
                  <div>
                    <label htmlFor="job-detail-workflow-trigger" className="label">Trigger</label>
                    <select id="job-detail-workflow-trigger"
                      value={workflowTrigger}
                      onChange={(e) => setWorkflowTrigger(e.target.value as EmployerHiringWorkflowTrigger)}
                      className="input"
                    >
                      <option value="assessment_completed">Assessment Completed</option>
                      <option value="interview_finalized">Interview Finalized</option>
                      <option value="scenario_completed">Scenario Completed</option>
                      <option value="coding_completed">Coding Completed</option>
                      <option value="report_ready">Report Ready</option>
                    </select>
                  </div>

                  <div>
                    <div className="flex items-center justify-between mb-1.5">
                      <label className="label mb-0">Conditions (all must match)</label>
                      <button
                        type="button"
                        onClick={() => setWorkflowConditions((prev) => [...prev, { field: 'report_available', operator: 'equals', value: 'true' }])}
                        className="btn btn-secondary px-2 py-1 text-xs"
                      >
                        Add Condition
                      </button>
                    </div>
                    <div className="space-y-2">
                      {workflowConditions.map((c, i) => (
                        <div key={i} className="grid grid-cols-1 sm:grid-cols-4 gap-2">
                          <select
                            value={c.field}
                            onChange={(e) =>
                              setWorkflowConditions((prev) =>
                                prev.map((p, idx) => (idx === i ? { ...p, field: e.target.value as EmployerHiringWorkflowConditionField } : p))
                              )
                            }
                            className="input"
                          >
                            <option value="assessment_status">Assessment Status</option>
                            <option value="report_available">Report Available</option>
                            <option value="coding_report_available">Coding Report Available</option>
                            <option value="scenario_report_available">Scenario Report Available</option>
                            <option value="integrity_review_state">Integrity Review State</option>
                          </select>
                          <select
                            value={c.operator}
                            onChange={(e) =>
                              setWorkflowConditions((prev) =>
                                prev.map((p, idx) => (idx === i ? { ...p, operator: e.target.value as EmployerHiringWorkflowConditionOperator } : p))
                              )
                            }
                            className="input"
                          >
                            <option value="equals">Equals</option>
                            <option value="not_equals">Not Equals</option>
                          </select>
                          <input
                            value={c.value}
                            onChange={(e) => setWorkflowConditions((prev) => prev.map((p, idx) => (idx === i ? { ...p, value: e.target.value } : p)))}
                            placeholder="Value (e.g. true, review_suggested, completed)"
                            className="input"
                            maxLength={100}
                          />
                          <button
                            type="button"
                            onClick={() => setWorkflowConditions((prev) => prev.filter((_, idx) => idx !== i))}
                            className="btn btn-secondary px-2 py-1 text-xs"
                          >
                            Remove
                          </button>
                        </div>
                      ))}
                    </div>
                  </div>

                  <div>
                    <div className="flex items-center justify-between mb-1.5">
                      <label className="label mb-0">Actions</label>
                      <button
                        type="button"
                        onClick={() => setWorkflowActions((prev) => [...prev, { type: 'notify_hiring_team' }])}
                        className="btn btn-secondary px-2 py-1 text-xs"
                      >
                        Add Action
                      </button>
                    </div>
                    <div className="space-y-2">
                      {workflowActions.map((a, i) => (
                        <div key={i} className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                          <select
                            value={a.type}
                            onChange={(e) =>
                              setWorkflowActions((prev) =>
                                prev.map((p, idx) => (idx === i ? { type: e.target.value as EmployerHiringWorkflowActionType } : p))
                              )
                            }
                            className="input"
                          >
                            <option value="add_internal_note">Add Internal Note</option>
                            <option value="notify_hiring_team">Notify Hiring Team</option>
                            <option value="move_pipeline_stage">Move Pipeline Stage</option>
                          </select>
                          {a.type === 'add_internal_note' && (
                            <input
                              value={a.noteText || ''}
                              onChange={(e) => setWorkflowActions((prev) => prev.map((p, idx) => (idx === i ? { ...p, noteText: e.target.value } : p)))}
                              placeholder="Note text"
                              className="input sm:col-span-2"
                              maxLength={1000}
                            />
                          )}
                          {a.type === 'move_pipeline_stage' && (
                            <select
                              value={a.pipelineStatus || ''}
                              onChange={(e) =>
                                setWorkflowActions((prev) => prev.map((p, idx) => (idx === i ? { ...p, pipelineStatus: e.target.value } : p)))
                              }
                              className="input sm:col-span-2"
                            >
                              <option value="">Select a stage...</option>
                              <option value="applied">Applied</option>
                              <option value="screening">Screening</option>
                              <option value="shortlisted">Shortlisted</option>
                              <option value="interview">Interview</option>
                              <option value="offer">Offer</option>
                            </select>
                          )}
                          <button
                            type="button"
                            onClick={() => setWorkflowActions((prev) => prev.filter((_, idx) => idx !== i))}
                            className="btn btn-secondary px-2 py-1 text-xs"
                          >
                            Remove
                          </button>
                        </div>
                      ))}
                    </div>
                  </div>

                  {saveWorkflowRuleError && <p className="text-sm text-mentor-error">{saveWorkflowRuleError}</p>}
                  <div className="flex items-center gap-2">
                    <button
                      type="submit"
                      disabled={savingWorkflowRule || !workflowName.trim() || workflowActions.length === 0}
                      className="btn btn-primary px-3 py-1.5 text-xs"
                    >
                      {savingWorkflowRule ? 'Saving...' : editingWorkflowRuleId ? 'Save Changes' : 'Create'}
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setShowWorkflowForm(false);
                        resetWorkflowForm();
                      }}
                      className="btn btn-secondary px-3 py-1.5 text-xs"
                    >
                      Cancel
                    </button>
                  </div>
                </form>
              )}

              {workflowRulesLoading ? (
                <Loader2 className="w-5 h-5 text-primary-600 animate-spin" />
              ) : workflowRulesError ? (
                <div>
                  <p className="text-sm text-mentor-error mb-2">{workflowRulesError}</p>
                  <button onClick={fetchWorkflowRules} className="btn btn-secondary">
                    Try Again
                  </button>
                </div>
              ) : workflowRules.length === 0 ? (
                <p className="text-sm text-mentor-text-secondary text-center py-4">No workflow rules yet.</p>
              ) : (
                <div tabIndex={0} role="region" aria-label="Scrollable content" className="overflow-x-auto">
                  <table className="w-full text-sm">
                    <thead>
                      <tr className="text-left text-xs text-mentor-text-muted border-b border-mentor-border">
                        <th className="py-2 pr-3">Name</th>
                        <th className="py-2 pr-3">Trigger</th>
                        <th className="py-2 pr-3">Enabled</th>
                        <th className="py-2 pr-3">Conditions</th>
                        <th className="py-2 pr-3">Actions</th>
                        <th className="py-2 pr-3" />
                      </tr>
                    </thead>
                    <tbody>
                      {workflowRules.map((rule) => (
                        <tr key={rule.id} className="border-b border-mentor-border last:border-0">
                          <td className="py-2 pr-3 text-mentor-text">{rule.name}</td>
                          <td className="py-2 pr-3 text-mentor-text-secondary">{rule.trigger.replace(/_/g, ' ')}</td>
                          <td className="py-2 pr-3">
                            <span className={`badge ${rule.enabled && rule.status === 'active' ? 'badge-success' : 'badge-neutral'}`}>
                              {rule.status === 'archived' ? 'Archived' : rule.enabled ? 'Enabled' : 'Disabled'}
                            </span>
                          </td>
                          <td className="py-2 pr-3 text-mentor-text-secondary">{rule.conditions.length}</td>
                          <td className="py-2 pr-3 text-mentor-text-secondary">{rule.actions.length}</td>
                          <td className="py-2 pr-3">
                            {canManage && rule.status === 'active' && (
                              <div className="flex items-center gap-1.5">
                                {workflowRulesEditable && (
                                  <button onClick={() => handleOpenEditWorkflowRule(rule)} className="btn btn-secondary px-2 py-1 text-xs">
                                    Edit
                                  </button>
                                )}
                                <button
                                  onClick={() => handleArchiveWorkflowRule(rule.id)}
                                  disabled={archivingWorkflowRuleId === rule.id}
                                  className="btn btn-secondary px-2 py-1 text-xs"
                                >
                                  Archive
                                </button>
                              </div>
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          </>
        )}
      </main>
    </AuthenticatedLayout>
  );
};

export default EmployerJobDetailPage;
