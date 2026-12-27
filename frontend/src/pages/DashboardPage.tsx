import React, { useState, useEffect } from 'react';
import { useNavigate } from 'react-router-dom';
import { useAuth } from '../contexts/AuthContext';
import AuthenticatedLayout from '../components/AuthenticatedLayout';
import axios from 'axios';
import { API_BASE_URL } from '../config/api.config';
import subscriptionApi from '../api/subscriptionApi';
import interviewerImage from '../assets/media/interviewer-idle.png';
import {
  MessagesSquare,
  CheckCircle2,
  Gauge,
  Trophy,
  Sparkles,
  ArrowRight,
  ChevronRight,
  History,
  Plus,
  ClipboardCheck,
  Wallet,
  AlertCircle,
} from 'lucide-react';

interface RecentInterview {
  id: string;
  topic: string;
  difficulty: string;
  status: string;
  overallScore?: number;
  totalQuestions: number;
  answeredQuestions: number;
  createdAt: string;
}

interface UserStats {
  totalInterviews: number;
  completedInterviews: number;
  averageScore: number;
  highestScore: number;
  lastInterviewScore: number;
}

interface AccountSummary {
  planName: string;
  balance: number;
}

const RESUMABLE_STATUSES = new Set(['created', 'in-progress', 'paused']);
const REPORT_READY_STATUSES = new Set(['completed', 'evaluated']);

const DashboardPage: React.FC = () => {
  const navigate = useNavigate();
  const { user, token } = useAuth();
  const [recentInterviews, setRecentInterviews] = useState<RecentInterview[]>([]);
  const [stats, setStats] = useState<UserStats | null>(null);
  const [loading, setLoading] = useState(true);
  const [dashboardError, setDashboardError] = useState<string | null>(null);
  const [accountSummary, setAccountSummary] = useState<AccountSummary | null>(null);

  useEffect(() => {
    fetchDashboardData();
    fetchAccountSummary();
    // token is stable for the authenticated page lifetime; if it changes the
    // AuthProvider redirects/re-renders the protected app.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const fetchAccountSummary = async () => {
    try {
      const [subscriptionResponse, creditsResponse] = await Promise.all([
        subscriptionApi.getMySubscription(),
        subscriptionApi.getMyCredits(),
      ]);
      setAccountSummary({
        planName: subscriptionResponse.data.plan.name,
        balance: creditsResponse.data.balance,
      });
    } catch (error) {
      console.error('Failed to fetch account summary:', error);
    }
  };

  const fetchDashboardData = async () => {
    setLoading(true);
    setDashboardError(null);
    try {
      const [interviewsResponse, statsResponse] = await Promise.all([
        axios.get(
          `${API_BASE_URL}/interview/history?page=1&limit=5`,
          { headers: { Authorization: `Bearer ${token}` } }
        ),
        axios.get(
          `${API_BASE_URL}/interview/stats`,
          { headers: { Authorization: `Bearer ${token}` } }
        ),
      ]);

      setRecentInterviews(interviewsResponse.data.data.interviews);
      setStats(statsResponse.data.data.stats);
    } catch (error: any) {
      console.error('Failed to fetch dashboard data:', error);
      setDashboardError(error?.response?.data?.message || 'We could not load your interview activity.');
    } finally {
      setLoading(false);
    }
  };

  const openInterview = (interview: RecentInterview) => {
    if (REPORT_READY_STATUSES.has(interview.status)) {
      navigate(`/report/${interview.id}`);
      return;
    }
    if (RESUMABLE_STATUSES.has(interview.status)) {
      navigate(`/interview/${interview.id}`);
      return;
    }
    navigate('/history');
  };

  const getStatusBadgeClass = (status: string) => {
    switch (status) {
      case 'evaluated':
        return 'badge-success';
      case 'completed':
        return 'badge-info';
      case 'in-progress':
        return 'badge-warning';
      default:
        return 'badge-neutral';
    }
  };

  const getScoreColorClass = (score: number) => {
    if (score >= 8) return 'text-mentor-success';
    if (score >= 6) return 'text-primary-600';
    if (score >= 4) return 'text-mentor-warning';
    return 'text-mentor-error';
  };

  const hasProgress = !!stats && stats.averageScore > 0;
  const hasCompletedInterview = !!stats && stats.completedInterviews > 0;

  const statCards = [
    { label: 'Total Interviews', value: String(stats?.totalInterviews ?? 0), icon: MessagesSquare },
    { label: 'Completed', value: String(stats?.completedInterviews ?? 0), icon: CheckCircle2 },
    { label: 'Average Score', value: (stats?.averageScore ?? 0).toFixed(1), icon: Gauge },
    { label: 'Highest Score', value: (stats?.highestScore ?? 0).toFixed(1), icon: Trophy },
  ];

  // Derived only from the interviews already loaded above — nothing invented.
  const resumableInterview = loading ? undefined : recentInterviews.find((interview) => RESUMABLE_STATUSES.has(interview.status));
  const scoredInterviews = recentInterviews
    .filter((interview): interview is RecentInterview & { overallScore: number } => typeof interview.overallScore === 'number')
    .slice()
    .sort((x, y) => new Date(x.createdAt).getTime() - new Date(y.createdAt).getTime());
  const showScoreChart = scoredInterviews.length >= 2;
  const scoresClimbing = showScoreChart && scoredInterviews[scoredInterviews.length - 1].overallScore > scoredInterviews[0].overallScore;
  const formatShortDate = (iso: string) => new Date(iso).toLocaleDateString(undefined, { day: 'numeric', month: 'short' });

  return (
    <AuthenticatedLayout>
      <div className="page-container py-6 md:py-8">
        <div className="flex flex-col lg:flex-row lg:items-end lg:justify-between gap-3 mb-6">
          <div>
            <h1 className="page-title text-[26px] md:text-[32px] font-extrabold tracking-[-0.02em]">Welcome back, {user?.name?.split(' ')[0]}</h1>
            <p className="page-subtitle">Let's keep building your interview confidence.</p>
          </div>
          {accountSummary && (
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm text-mentor-text-secondary">
              <Wallet size={16} className="text-primary-600 shrink-0" aria-hidden="true" />
              <span className="font-semibold text-mentor-text">{accountSummary.planName} Plan</span>
              <span aria-hidden="true">&middot;</span>
              <span><span className="font-semibold text-mentor-text">{accountSummary.balance}</span> credit{accountSummary.balance === 1 ? '' : 's'} remaining</span>
              <span aria-hidden="true">&middot;</span>
              <button onClick={() => navigate('/account')} className="font-semibold text-primary-600 hover:text-primary-700 underline-offset-2 hover:underline">View Account</button>
              <span aria-hidden="true">&middot;</span>
              <button onClick={() => navigate('/pricing')} className="font-semibold text-primary-600 hover:text-primary-700 underline-offset-2 hover:underline">Pricing</button>
            </div>
          )}
        </div>

        {dashboardError && (
          <div className="alert alert-danger mb-6 justify-between gap-4" role="alert">
            <div className="flex items-start gap-3">
              <AlertCircle size={18} className="mt-0.5 shrink-0" />
              <div>
                <p className="m-0 font-semibold">Some dashboard data could not be loaded</p>
                <p className="m-0 mt-0.5">{dashboardError}</p>
              </div>
            </div>
            <button onClick={fetchDashboardData} className="btn btn-secondary px-3 py-1.5 text-xs shrink-0">Retry</button>
          </div>
        )}

        {/* Hero: resume the newest unfinished interview, otherwise start one. */}
        <section className="relative overflow-hidden rounded-3xl bg-primary-600 dark:bg-future-cyan-soft text-white mb-6 grid grid-cols-1 md:grid-cols-[minmax(0,1.5fr)_minmax(0,1fr)]">
          <div className="p-6 sm:p-8 md:p-9 flex flex-col justify-center gap-4 min-w-0">
            {loading ? (
              <div className="space-y-3" role="status" aria-busy="true" aria-label="Loading your interviews">
                <div className="h-4 w-32 rounded bg-white/20 animate-pulse" />
                <div className="h-8 w-4/5 rounded bg-white/20 animate-pulse" />
                <div className="h-8 w-3/5 rounded bg-white/20 animate-pulse" />
              </div>
            ) : resumableInterview ? (
              <>
                <p className="m-0 text-sm font-semibold text-white/85">
                  {resumableInterview.topic} <span aria-hidden="true">&middot;</span> <span className="capitalize">{resumableInterview.difficulty}</span>
                </p>
                <h2 className="m-0 text-[26px] sm:text-[32px] leading-tight font-extrabold tracking-[-0.02em]">
                  {resumableInterview.answeredQuestions > 0
                    ? `Your interviewer is waiting at question ${Math.min(resumableInterview.answeredQuestions + 1, resumableInterview.totalQuestions)}`
                    : 'Your interview is ready to start'}
                </h2>
                <div className="flex items-center gap-3">
                  <div className="h-2 w-full max-w-[260px] rounded-full bg-white/25 overflow-hidden">
                    <div
                      className="h-full rounded-full bg-accent"
                      style={{ width: `${resumableInterview.totalQuestions ? Math.min(100, (resumableInterview.answeredQuestions / resumableInterview.totalQuestions) * 100) : 0}%` }}
                    />
                  </div>
                  <span className="text-sm font-bold whitespace-nowrap">{resumableInterview.answeredQuestions} of {resumableInterview.totalQuestions} answered</span>
                </div>
                <div className="flex flex-wrap gap-2.5 pt-1">
                  <button onClick={() => openInterview(resumableInterview)} className="btn btn-accent min-h-[48px] px-6 text-base">
                    Resume interview
                    <ArrowRight size={16} />
                  </button>
                  <button onClick={() => navigate('/setup')} className="btn min-h-[48px] px-4 border border-white/60 text-white hover:bg-white/10 focus-visible:ring-white">
                    <Plus size={16} />
                    New Interview
                  </button>
                  <button onClick={() => navigate('/history')} className="btn min-h-[48px] px-4 border border-white/60 text-white hover:bg-white/10 focus-visible:ring-white">
                    <History size={16} />
                    View History
                  </button>
                </div>
              </>
            ) : (
              <>
                <p className="m-0 text-sm font-semibold text-white/85 flex items-center gap-2"><Sparkles size={16} aria-hidden="true" />Practice interview</p>
                <h2 className="m-0 text-[26px] sm:text-[32px] leading-tight font-extrabold tracking-[-0.02em]">
                  {hasCompletedInterview ? 'Keep your momentum going' : 'Start your first practice interview'}
                </h2>
                <p className="m-0 text-base text-white/85 max-w-md">
                  {hasCompletedInterview ? 'Review your latest feedback or start another practice session.' : 'Choose a role or topic and get personalized feedback.'}
                </p>
                {hasCompletedInterview && stats && stats.lastInterviewScore > 0 && <p className="m-0 text-sm text-white/85">Last score: {stats.lastInterviewScore.toFixed(1)} / 10</p>}
                <div className="flex flex-wrap gap-2.5 pt-1">
                  <button onClick={() => navigate('/setup')} className="btn btn-accent min-h-[48px] px-6 text-base">
                    <Plus size={16} />
                    {hasCompletedInterview ? 'Practice Again' : 'Start Interview'}
                  </button>
                  <button onClick={() => navigate('/history')} className="btn min-h-[48px] px-4 border border-white/60 text-white hover:bg-white/10 focus-visible:ring-white">
                    <History size={16} />
                    View History
                  </button>
                </div>
              </>
            )}
          </div>
          <div className="hidden md:block relative min-h-[260px]">
            <img src={interviewerImage} alt="" loading="lazy" decoding="async" className="absolute inset-0 w-full h-full object-cover" />
          </div>
        </section>

        <div className={`grid grid-cols-1 gap-4 mb-6 ${showScoreChart ? 'lg:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)]' : ''}`}>
          {showScoreChart && (
            <section className="card">
              <div className="flex items-baseline justify-between gap-3 mb-5">
                <h2 className="section-title">{scoresClimbing ? 'Your scores are climbing' : 'Your recent scores'}</h2>
                <span className="text-xs text-mentor-text-muted">Out of 10</span>
              </div>
              <ol className="m-0 p-0 list-none flex items-end justify-around gap-3 h-[200px]" aria-label="Scores of your recent scored interviews, oldest to newest">
                {scoredInterviews.map((interview, index) => {
                  const latest = index === scoredInterviews.length - 1;
                  return (
                    <li key={interview.id} className="flex-1 max-w-[110px] h-full flex flex-col items-center justify-end gap-1.5 min-w-0">
                      <span className="text-base font-bold text-mentor-text">{interview.overallScore.toFixed(1)}</span>
                      <div
                        className={`w-full max-w-[84px] rounded-t-lg ${latest ? 'bg-primary-600 dark:bg-future-violet' : 'bg-mentor-surface dark:bg-future-elevated border border-mentor-border border-b-0'}`}
                        style={{ height: `${Math.max(6, Math.min(100, (interview.overallScore / 10) * 100)) * 0.62}%` }}
                        aria-hidden="true"
                      />
                      <span className="text-xs font-semibold text-mentor-text truncate max-w-full" title={interview.topic}>{interview.topic}</span>
                      <span className="text-[11px] text-mentor-text-muted">{formatShortDate(interview.createdAt)}</span>
                    </li>
                  );
                })}
              </ol>
            </section>
          )}

          <section className="card">
            <h2 className="section-title mb-4">Preparation Score</h2>
            {hasProgress && stats ? (
              <>
                <p className="text-xs font-medium text-mentor-text-muted mb-1">Average score</p>
                <div className="flex items-baseline gap-1.5 mb-4">
                  <span className="text-5xl font-extrabold tracking-tight text-mentor-text">{stats.averageScore.toFixed(1)}</span>
                  <span className="text-base text-mentor-text-muted">/ 10</span>
                </div>
                <div className="h-2.5 rounded-full bg-mentor-surface overflow-hidden mb-5">
                  <div
                    className="h-full rounded-full bg-primary-600 dark:bg-future-violet transition-all"
                    style={{ width: `${Math.min(100, Math.max(0, (stats.averageScore / 10) * 100))}%` }}
                  />
                </div>
                <div className="grid grid-cols-3 gap-4 pt-4 border-t border-mentor-border">
                  <div><p className="text-xs text-mentor-text-muted mb-1">Completed</p><p className="text-lg font-semibold text-mentor-text">{stats.completedInterviews}</p></div>
                  <div><p className="text-xs text-mentor-text-muted mb-1">Highest Score</p><p className="text-lg font-semibold text-mentor-text">{stats.highestScore.toFixed(1)}</p></div>
                  <div><p className="text-xs text-mentor-text-muted mb-1">Last Score</p><p className="text-lg font-semibold text-mentor-text">{stats.lastInterviewScore.toFixed(1)}</p></div>
                </div>
              </>
            ) : (
              <p className="text-sm text-mentor-text-secondary">Complete your first interview to start tracking progress.</p>
            )}
          </section>
        </div>

        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-4 mb-6">
          {statCards.map(({ label, value, icon: Icon }) => (
            <div key={label} className="card-flat p-4 sm:p-5 flex items-center justify-between gap-3">
              <div className="min-w-0"><p className="text-xs font-medium text-mentor-text-muted mb-1">{label}</p><p className="text-2xl font-bold text-mentor-text">{value}</p></div>
              <div className="w-10 h-10 rounded-xl bg-primary-50 dark:bg-future-violet/10 flex items-center justify-center shrink-0"><Icon size={20} className="text-primary-600" aria-hidden="true" /></div>
            </div>
          ))}
        </div>

        <section className="card p-0 overflow-hidden">
          <div className="px-5 sm:px-6 py-4 border-b border-mentor-border flex items-center justify-between">
            <h2 className="section-title">Recent Interviews</h2>
            <button onClick={() => navigate('/history')} className="text-sm font-semibold text-primary-600 hover:text-primary-700 underline underline-offset-2">View All</button>
          </div>

          {loading ? (
            <div className="p-10 text-center"><div className="inline-block h-8 w-8 rounded-full border-2 border-mentor-border border-t-primary-600 animate-spin"></div><p className="text-mentor-text-muted text-sm mt-3">Loading...</p></div>
          ) : recentInterviews.length === 0 ? (
            <div className="p-10 text-center">
              <div className="w-12 h-12 rounded-full bg-mentor-aqua flex items-center justify-center mx-auto mb-4"><MessagesSquare size={22} className="text-primary-600" /></div>
              <h3 className="section-title mb-1.5">No interviews yet</h3>
              <p className="text-sm text-mentor-text-secondary mb-5">Start your first mock interview and begin tracking your progress.</p>
              <button onClick={() => navigate('/setup')} className="btn btn-primary">Start Interview</button>
            </div>
          ) : (
            <div className="divide-y divide-mentor-border">
              {recentInterviews.map((interview) => (
                <button
                  type="button"
                  key={interview.id}
                  className="w-full text-left flex items-center gap-3 sm:gap-4 px-5 sm:px-6 py-4 hover:bg-mentor-surface transition-colors"
                  onClick={() => openInterview(interview)}
                >
                  <div className="hidden sm:flex w-10 h-10 rounded-xl bg-mentor-aqua items-center justify-center shrink-0"><ClipboardCheck size={18} className="text-primary-600" /></div>
                  <div className="flex-1 min-w-0">
                    <h3 className="text-[15px] font-semibold text-mentor-text truncate mb-0.5">{interview.topic}</h3>
                    <div className="flex items-center gap-x-2 gap-y-1 text-xs text-mentor-text-muted flex-wrap"><span className="capitalize">{interview.difficulty}</span><span>&middot;</span><span>{interview.answeredQuestions}/{interview.totalQuestions} questions</span><span>&middot;</span><span>{new Date(interview.createdAt).toLocaleDateString()}</span></div>
                  </div>
                  <span className={`badge ${getStatusBadgeClass(interview.status)} hidden sm:inline-flex`}>{interview.status}</span>
                  {interview.overallScore !== undefined && <div className="text-right shrink-0 w-12"><div className={`text-lg font-bold ${getScoreColorClass(interview.overallScore)}`}>{interview.overallScore.toFixed(1)}</div><div className="text-[11px] text-mentor-text-muted">/ 10.0</div></div>}
                  <div className="flex items-center gap-1 text-sm font-semibold text-primary-600 shrink-0">
                    <span className="hidden sm:inline">{REPORT_READY_STATUSES.has(interview.status) ? 'Report' : RESUMABLE_STATUSES.has(interview.status) ? 'Resume' : 'Details'}</span>
                    <ChevronRight size={18} className="text-mentor-text-muted" />
                  </div>
                  <span className={`badge ${getStatusBadgeClass(interview.status)} sm:hidden`}>{interview.status}</span>
                </button>
              ))}
            </div>
          )}
        </section>

        <div className="mt-6 surface-muted p-5 sm:p-6">
          <h3 className="section-title mb-3">Small habits, better interviews</h3>
          <ul className="space-y-2.5 text-sm text-mentor-text-secondary">
            <li className="flex items-start gap-2.5"><CheckCircle2 size={16} className="text-primary-600 mt-0.5 shrink-0" /><span>Practice regularly to improve your communication skills</span></li>
            <li className="flex items-start gap-2.5"><CheckCircle2 size={16} className="text-primary-600 mt-0.5 shrink-0" /><span>Review your feedback to identify areas for improvement</span></li>
            <li className="flex items-start gap-2.5"><CheckCircle2 size={16} className="text-primary-600 mt-0.5 shrink-0" /><span>Try different difficulty levels to challenge yourself</span></li>
          </ul>
        </div>
      </div>
    </AuthenticatedLayout>
  );
};

export default DashboardPage;