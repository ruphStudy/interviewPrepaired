import React, { useState, useEffect, useRef } from 'react';
import { useNavigate } from 'react-router-dom';
import { useAuth } from '../contexts/AuthContext';
import AuthenticatedLayout from '../components/AuthenticatedLayout';
import axios from 'axios';
import { API_BASE_URL } from '../config/api.config';
import { planDisplayName, readablePlanCode } from '../utils/planLabel';
import {
  BarChart,
  Bar,
  LineChart,
  Line,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  Legend,
  ResponsiveContainer,
} from 'recharts';
import {
  AlertCircle,
  AlertTriangle,
  ArrowRight,
  BookOpen,
  Building2,
  CheckCircle2,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  ClipboardCheck,
  Coins,
  Eye,
  FileText,
  Gauge,
  Loader2,
  MessagesSquare,
  RefreshCw,
  RotateCcw,
  Search,
  ShieldCheck,
  Trash2,
  Undo2,
  UserCheck,
  UserX,
  Users,
  X,
  type LucideIcon,
} from 'lucide-react';
import { useChartTheme } from '../config/chartTheme';
import { useDebouncedValue } from '../hooks/useDebouncedValue';
import AdminCreditAdjustmentDialog, { type AdjustCreditsTarget } from '../components/admin/AdminCreditAdjustmentDialog';

/** The backend's `message` for a failed request, else `fallback`. */
const errorMessage = (err: unknown, fallback: string): string =>
  (err as { response?: { data?: { message?: string } } } | null)?.response?.data?.message || fallback;

interface DashboardStats {
  totalUsers: number;
  activeUsers: number;
  totalInterviews: number;
  completedInterviews: number;
  evaluatedInterviews: number;
  averageScore: number;
}

interface User {
  _id: string;
  name: string;
  email: string;
  role: 'user' | 'admin';
  isActive: boolean;
  createdAt: string;
  stats?: {
    totalInterviews: number;
    completedInterviews: number;
    averageScore: number;
  };
}

interface Interview {
  id: string;
  topic: string;
  difficulty: string;
  status: string;
  totalQuestions: number;
  overallScore: number;
  userName: string;
  userEmail: string;
  createdAt: string;
}

interface PaymentOrder {
  id: string;
  userId: string;
  userEmail?: string;
  purchaseType: string;
  planCode?: string;
  creditPackCode?: string;
  /** QA-BL-238 / QA-BL-284: catalog display names returned by the backend (absent for an unknown code). */
  planName?: string;
  creditPackName?: string;
  amountPaise: number;
  currency: string;
  status: string;
  providerOrderId?: string;
  providerPaymentId?: string;
  failureCode?: string;
  createdAt: string;
  paidAt?: string;
  refundedAt?: string;
  refundedAmountPaise?: number;
}

interface OperationalJob {
  id: string;
  jobType: string;
  status: string;
  attemptCount: number;
  maxAttempts: number;
  nextAttemptAt: string;
  failureCode?: string;
  failureMessage?: string;
  manualRetryCount: number;
  createdAt: string;
}

interface EmailDeliveryRow {
  id: string;
  recipientMasked: string;
  templateCode: string;
  status: string;
  provider: string;
  providerMessageId?: string;
  subjectSnapshot: string;
  relatedEntityType?: string;
  relatedEntityId?: string;
  attemptCount: number;
  maxAttempts: number;
  lastAttemptAt?: string;
  nextAttemptAt?: string;
  sentAt?: string;
  deliveredAt?: string;
  failedAt?: string;
  bouncedAt?: string;
  failureCode?: string;
  failureMessage?: string;
  createdAt: string;
}

interface StorageDiagnosticsResult {
  providerAvailable: boolean;
  sampledResumes: number;
  sampledKnowledgeDocuments: number;
  orphanedMetadata: Array<{ collection: string; id: string; objectKey: string }>;
}

interface PrivacyAuditEntry {
  action: string;
  actorUserId?: string;
  subjectUserId?: string;
  status: string;
  requestedAt: string;
  completedAt?: string;
  failureCode?: string;
}

const AdminDashboard: React.FC = () => {
  const navigate = useNavigate();
  const { token, isAdmin } = useAuth();
  const [activeTab, setActiveTab] = useState<AdminTab>('dashboard');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  // QA-BL-027: results and failures of row actions show inline (dismissible) instead of a browser alert().
  const [actionNotice, setActionNotice] = useState<{ tone: 'danger' | 'info'; message: string; detail?: string } | null>(null);
  const actionFailed = (err: unknown, fallback: string) => setActionNotice({ tone: 'danger', message: errorMessage(err, fallback) });
  useEffect(() => setActionNotice(null), [activeTab]);

  // Dashboard data
  const [stats, setStats] = useState<DashboardStats | null>(null);
  const [topicStats, setTopicStats] = useState<Array<{ topic: string; count: number }>>([]);
  const [recentInterviews, setRecentInterviews] = useState<any[]>([]);

  // Users data
  const [users, setUsers] = useState<User[]>([]);
  const [usersPage, setUsersPage] = useState(1);
  const [usersTotal, setUsersTotal] = useState(0);
  const [usersSearch, setUsersSearch] = useState('');
  const [usersSearchInput, setUsersSearchInput] = useState('');

  // Interviews data
  const [interviews, setInterviews] = useState<Interview[]>([]);
  const [interviewsPage, setInterviewsPage] = useState(1);
  const [interviewsTotal, setInterviewsTotal] = useState(0);

  // Analytics data
  const [interviewTrend, setInterviewTrend] = useState<any[]>([]);
  const [scoresByDifficulty, setScoresByDifficulty] = useState<any[]>([]);

  // Payment orders data (PR-BILL-8 — support troubleshooting: stuck/failed payments, refunds)
  const [paymentOrders, setPaymentOrders] = useState<PaymentOrder[]>([]);
  const [paymentOrdersPage, setPaymentOrdersPage] = useState(1);
  const [paymentOrdersTotal, setPaymentOrdersTotal] = useState(0);
  const [paymentOrdersStatus, setPaymentOrdersStatus] = useState('');

  // Operational jobs data (PR-OPS-1/2 — support/ops visibility into dead-lettered/failed jobs)
  const [operationalJobs, setOperationalJobs] = useState<OperationalJob[]>([]);
  const [jobsPage, setJobsPage] = useState(1);
  const [jobsTotal, setJobsTotal] = useState(0);
  const [jobsStatus, setJobsStatus] = useState('');

  // Privacy audit data (PR-PRIVACY-5 — read-only trail for support tickets)
  const [privacyAudit, setPrivacyAudit] = useState<PrivacyAuditEntry[]>([]);
  const [privacyPage, setPrivacyPage] = useState(1);
  const [privacyTotal, setPrivacyTotal] = useState(0);

  // Email delivery diagnostics (PR-COMM-6) — masked recipient only, no raw body/secrets.
  const [emailDeliveries, setEmailDeliveries] = useState<EmailDeliveryRow[]>([]);
  const [emailPage, setEmailPage] = useState(1);
  const [emailTotal, setEmailTotal] = useState(0);
  const [emailStatus, setEmailStatus] = useState('');
  const [emailTemplateCode, setEmailTemplateCode] = useState('');
  const [emailTemplateCodeInput, setEmailTemplateCodeInput] = useState('');
  const [expandedDeliveryId, setExpandedDeliveryId] = useState<string | null>(null);

  // Storage orphan-metadata diagnostics (PR-STORAGE-5) — read-only, bounded sample scan, never deletes.
  const [storageDiagnostics, setStorageDiagnostics] = useState<StorageDiagnosticsResult | null>(null);
  const [storageLoading, setStorageLoading] = useState(false);
  const [storageError, setStorageError] = useState('');

  // Super Admin interview-credit adjustment (QA-5, QA-BL-141): the user whose credits are being adjusted.
  const [creditTarget, setCreditTarget] = useState<AdjustCreditsTarget | null>(null);

  // Redirect if not admin
  useEffect(() => {
    if (!isAdmin) {
      navigate('/setup');
    }
  }, [isAdmin, navigate]);

  // QA-BL-150/155: free-text filters keep their own input state (the field stays mounted and focused
  // while a request runs); the request follows the settled text, and a new search starts at page 1.
  const debouncedUsersSearch = useDebouncedValue(usersSearchInput);
  useEffect(() => {
    if (debouncedUsersSearch === usersSearch) return;
    setUsersSearch(debouncedUsersSearch);
    setUsersPage(1);
  }, [debouncedUsersSearch, usersSearch]);

  const debouncedEmailTemplateCode = useDebouncedValue(emailTemplateCodeInput);
  useEffect(() => {
    if (debouncedEmailTemplateCode === emailTemplateCode) return;
    setEmailTemplateCode(debouncedEmailTemplateCode);
    setEmailPage(1);
  }, [debouncedEmailTemplateCode, emailTemplateCode]);

  // Fetch dashboard data
  useEffect(() => {
    if (activeTab === 'dashboard') {
      fetchDashboard();
    } else if (activeTab === 'users') {
      fetchUsers();
    } else if (activeTab === 'interviews') {
      fetchInterviews();
    } else if (activeTab === 'analytics') {
      fetchAnalytics();
    } else if (activeTab === 'payments') {
      fetchPaymentOrders();
    } else if (activeTab === 'jobs') {
      fetchOperationalJobs();
    } else if (activeTab === 'privacy') {
      fetchPrivacyAudit();
    } else if (activeTab === 'email') {
      fetchEmailDeliveries();
    } else if (activeTab === 'storage') {
      fetchStorageDiagnostics();
    }
  }, [
    activeTab,
    usersPage,
    usersSearch,
    interviewsPage,
    paymentOrdersPage,
    paymentOrdersStatus,
    jobsPage,
    jobsStatus,
    privacyPage,
    emailPage,
    emailStatus,
    emailTemplateCode,
  ]);

  const authConfig = (params?: Record<string, string | number>) => ({
    headers: { Authorization: `Bearer ${token}` },
    params,
  });

  /**
   * One load path for every tab list. Each load clears the previous load error (QA-BL-152) and only the
   * newest load may apply its result, error or loading state, so a slow response for an earlier tab,
   * page or filter never overwrites the current one. Query values go through axios `params`, which
   * URL-encodes them (QA-BL-154 / QA-BL-023).
   */
  const loadSeq = useRef(0);
  const runLoad = async <T,>(path: string, params: Record<string, string | number>, apply: (data: T) => void, fallback: string) => {
    const seq = ++loadSeq.current;
    setLoading(true);
    setError('');
    try {
      const response = await axios.get<{ data: T }>(`${API_BASE_URL}${path}`, authConfig(params));
      if (seq === loadSeq.current) apply(response.data.data);
    } catch (err: unknown) {
      if (seq === loadSeq.current) setError(errorMessage(err, fallback));
    } finally {
      if (seq === loadSeq.current) setLoading(false);
    }
  };

  /** Adds only the filters that are set, so an empty filter is not sent as `status=`. */
  const withFilters = (base: Record<string, string | number>, filters: Record<string, string>) => {
    const params = { ...base };
    for (const [key, value] of Object.entries(filters)) if (value) params[key] = value;
    return params;
  };

  const fetchDashboard = () =>
    runLoad<{ stats: DashboardStats; topicStats: Array<{ topic: string; count: number }>; recentInterviews: Interview[] }>(
      '/admin/dashboard',
      {},
      (data) => {
        setStats(data.stats);
        setTopicStats(data.topicStats);
        setRecentInterviews(data.recentInterviews);
      },
      'Failed to load dashboard'
    );

  const fetchUsers = () =>
    runLoad<{ users: User[]; pagination: { total: number } }>(
      '/admin/users',
      withFilters({ page: usersPage, limit: 10 }, { search: usersSearch }),
      (data) => {
        setUsers(data.users);
        setUsersTotal(data.pagination.total);
      },
      'Failed to load users'
    );

  const fetchInterviews = () =>
    runLoad<{ interviews: Interview[]; pagination: { total: number } }>(
      '/admin/interviews',
      { page: interviewsPage, limit: 10 },
      (data) => {
        setInterviews(data.interviews);
        setInterviewsTotal(data.pagination.total);
      },
      'Failed to load interviews'
    );

  const fetchAnalytics = () =>
    runLoad<{ interviewTrend: unknown[]; scoresByDifficulty: unknown[] }>(
      '/admin/analytics',
      {},
      (data) => {
        setInterviewTrend(data.interviewTrend);
        setScoresByDifficulty(data.scoresByDifficulty);
      },
      'Failed to load analytics'
    );

  const fetchPaymentOrders = () =>
    runLoad<{ orders: PaymentOrder[]; total: number }>(
      '/admin/payment-orders',
      withFilters({ page: paymentOrdersPage, limit: 10 }, { status: paymentOrdersStatus }),
      (data) => {
        setPaymentOrders(data.orders);
        setPaymentOrdersTotal(data.total);
      },
      'Failed to load payment orders'
    );

  const reconcilePaymentOrder = async (orderId: string) => {
    try {
      const response = await axios.get(`${API_BASE_URL}/admin/payment-orders/${orderId}/reconcile`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      setActionNotice({ tone: 'info', message: `Reconciliation result for order ${orderId}`, detail: JSON.stringify(response.data.data, null, 2) });
    } catch (err: any) {
      actionFailed(err, 'Failed to reconcile payment order');
    }
  };

  const refundPaymentOrder = async (order: PaymentOrder) => {
    const reason = window.prompt(
      `Refund reason for order ${order.id} (₹${(order.amountPaise / 100).toFixed(2)}):`
    );
    if (!reason) return;
    try {
      await axios.post(
        `${API_BASE_URL}/admin/payment-orders/${order.id}/refund`,
        { reason },
        { headers: { Authorization: `Bearer ${token}` } }
      );
      fetchPaymentOrders();
    } catch (err: any) {
      actionFailed(err, 'Failed to refund payment order');
    }
  };

  const fetchOperationalJobs = () =>
    runLoad<{ jobs: OperationalJob[]; total: number }>(
      '/admin/operational-jobs',
      withFilters({ page: jobsPage, limit: 10 }, { status: jobsStatus }),
      (data) => {
        setOperationalJobs(data.jobs);
        setJobsTotal(data.total);
      },
      'Failed to load operational jobs'
    );

  const retryOperationalJob = async (jobId: string) => {
    if (!confirm('Retry this job now?')) return;
    try {
      await axios.post(
        `${API_BASE_URL}/admin/operational-jobs/${jobId}/retry`,
        {},
        { headers: { Authorization: `Bearer ${token}` } }
      );
      fetchOperationalJobs();
    } catch (err: any) {
      actionFailed(err, 'Failed to retry job');
    }
  };

  const fetchPrivacyAudit = () =>
    runLoad<{ entries: PrivacyAuditEntry[]; total: number }>(
      '/admin/privacy-audit',
      { page: privacyPage, limit: 10 },
      (data) => {
        setPrivacyAudit(data.entries);
        setPrivacyTotal(data.total);
      },
      'Failed to load privacy audit trail'
    );

  const fetchEmailDeliveries = () =>
    runLoad<{ deliveries: EmailDeliveryRow[]; total: number }>(
      '/admin/email-deliveries',
      withFilters({ page: emailPage, limit: 10 }, { status: emailStatus, templateCode: emailTemplateCode }),
      (data) => {
        setEmailDeliveries(data.deliveries);
        setEmailTotal(data.total);
      },
      'Failed to load email deliveries'
    );

  const fetchStorageDiagnostics = async () => {
    setStorageLoading(true);
    setStorageError('');
    try {
      const response = await axios.get(`${API_BASE_URL}/admin/storage/orphan-scan`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      setStorageDiagnostics(response.data.data);
    } catch (err: any) {
      setStorageError(err.response?.data?.message || 'Failed to run storage diagnostics');
    } finally {
      setStorageLoading(false);
    }
  };

  const deleteUser = async (userId: string) => {
    if (
      !confirm(
        'Delete this user? Access is revoked immediately and personal data (name/email/interviews) is anonymized and cleaned up shortly after. Billing history is preserved. This cannot be undone.'
      )
    ) {
      return;
    }
    try {
      await axios.delete(`${API_BASE_URL}/admin/users/${userId}`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      fetchUsers();
    } catch (err: any) {
      // QA-BL-370 (QA-5C): the sole owner of an organization cannot be deleted until ownership is transferred —
      // show the server message plus the organizations that block it.
      const blocking: Array<{ name: string; type: string; status: string }> | undefined =
        err?.response?.data?.code === 'SOLE_OWNER_ORGANIZATIONS' ? err.response.data.errors?.organizations : undefined;
      if (blocking && blocking.length > 0) {
        const list = blocking.map((o) => `${o.name} (${o.type}, ${o.status})`).join('; ');
        setActionNotice({ tone: 'danger', message: `${errorMessage(err, 'Failed to delete user')} Organizations owned: ${list}.` });
        return;
      }
      actionFailed(err, 'Failed to delete user');
    }
  };

  const toggleUserActive = async (userId: string, isActive: boolean) => {
    try {
      await axios.put(
        `${API_BASE_URL}/admin/users/${userId}`,
        { isActive: !isActive },
        { headers: { Authorization: `Bearer ${token}` } }
      );
      fetchUsers();
    } catch (err: any) {
      actionFailed(err, 'Failed to update user');
    }
  };

  const deleteInterview = async (interviewId: string) => {
    if (!confirm('Are you sure you want to delete this interview?')) {
      return;
    }
    try {
      await axios.delete(`${API_BASE_URL}/admin/interviews/${interviewId}`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      fetchInterviews();
    } catch (err: any) {
      actionFailed(err, 'Failed to delete interview');
    }
  };

  const loadingCard = (
    <div className="card p-16 text-center">
      <Loader2 className="w-8 h-8 text-primary-600 animate-spin mx-auto mb-3" />
      <p className="text-mentor-text-muted text-sm">Loading...</p>
    </div>
  );

  const chart = useChartTheme();
  const tableWrap = 'card p-0 overflow-hidden';
  const th = 'px-4 sm:px-6 py-3 text-left whitespace-nowrap';
  const td = 'px-4 sm:px-6 py-3 whitespace-nowrap text-sm';
  const rowAction = 'btn px-3 py-1.5 text-xs';

  return (
    <AuthenticatedLayout>
      <main className="page-container py-8">
        <div className="page-header flex flex-col sm:flex-row sm:items-start sm:justify-between gap-4">
          <div>
            <h1 className="page-title flex items-center gap-2">
              <ShieldCheck size={26} className="text-primary-600 dark:text-future-violet" aria-hidden />
              Super Admin
            </h1>
            <p className="page-subtitle">Platform users, interviews, payments and operational diagnostics.</p>
          </div>
          {/* B2B organization provisioning (PR-PROVISIONING) lives on its own page — see OrganizationsAdminPage.tsx's doc comment for why it isn't a tab here. */}
          <button onClick={() => navigate('/admin/organizations')} className="btn btn-secondary self-start shrink-0">
            <Building2 size={16} />
            Organizations
            <ArrowRight size={14} />
          </button>
        </div>

        <div className="tabs mb-6 overflow-x-auto" role="tablist">
          {ADMIN_TABS.map((tab) => (
            <button
              key={tab.key}
              role="tab"
              aria-selected={activeTab === tab.key}
              onClick={() => setActiveTab(tab.key)}
              className={`tab whitespace-nowrap ${activeTab === tab.key ? 'tab-active' : ''}`}
            >
              {tab.label}
            </button>
          ))}
        </div>

        {error && (
          <div className="alert alert-danger mb-4" role="alert">
            <AlertCircle size={16} className="mt-0.5 shrink-0" />
            <p>{error}</p>
          </div>
        )}

        {actionNotice && (
          <div className={`alert ${actionNotice.tone === 'danger' ? 'alert-danger' : 'alert-info'} mb-4`} role={actionNotice.tone === 'danger' ? 'alert' : 'status'}>
            {actionNotice.tone === 'danger' ? <AlertCircle size={16} className="mt-0.5 shrink-0" /> : <CheckCircle2 size={16} className="mt-0.5 shrink-0" />}
            <div className="min-w-0 flex-1">
              <p className="font-medium">{actionNotice.message}</p>
              {actionNotice.detail && (
                <pre className="mt-2 max-h-64 overflow-auto rounded-md bg-white/70 dark:bg-future-surface p-2 text-xs font-mono text-mentor-text dark:text-future-text whitespace-pre-wrap break-all">{actionNotice.detail}</pre>
              )}
            </div>
            <button type="button" onClick={() => setActionNotice(null)} className="shrink-0 rounded-md p-1 hover:bg-black/5 dark:hover:bg-white/10 focus:outline-none focus-visible:ring-2 focus-visible:ring-current" aria-label="Dismiss message">
              <X size={16} />
            </button>
          </div>
        )}

        {/* QA-BL-150: a load replaces only the list area of a tab (loadingCard), so filter inputs stay mounted and focused. */}
        <>
            {/* Dashboard Tab */}
            {activeTab === 'dashboard' && (loading ? loadingCard : stats && (
              <div className="space-y-6">
                <div className="grid grid-cols-2 lg:grid-cols-3 gap-3 sm:gap-4">
                  <StatCard title="Total Users" value={stats.totalUsers} icon={Users} />
                  <StatCard title="Active Users" value={stats.activeUsers} icon={UserCheck} />
                  <StatCard title="Total Interviews" value={stats.totalInterviews} icon={MessagesSquare} />
                  <StatCard title="Completed" value={stats.completedInterviews} icon={CheckCircle2} />
                  <StatCard title="Evaluated" value={stats.evaluatedInterviews} icon={ClipboardCheck} />
                  <StatCard title="Avg Score" value={stats.averageScore.toFixed(2)} icon={Gauge} />
                </div>

                <div className="grid grid-cols-1 lg:grid-cols-[minmax(0,1fr)_minmax(0,2fr)] gap-6">
                  <div className="card">
                    <h2 className="section-title mb-4">Popular Topics</h2>
                    {topicStats.length === 0 ? (
                      <p className="text-sm text-mentor-text-secondary">No interviews yet.</p>
                    ) : (
                      <ul className="divide-y divide-mentor-border dark:divide-future-border">
                        {topicStats.map((topic, idx) => (
                          <li key={idx} className="flex justify-between items-center gap-3 py-2 text-sm">
                            <span className="text-mentor-text truncate">{topic.topic}</span>
                            <span className="text-mentor-text-muted whitespace-nowrap">{topic.count} interviews</span>
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>

                  <div className={tableWrap}>
                    <h2 className="section-title px-6 pt-6 mb-3">Recent Interviews</h2>
                    <div className="overflow-x-auto" tabIndex={0} role="region" aria-label="Recent interviews">
                      <table className="min-w-full">
                        <thead>
                          <tr className="table-head border-b border-mentor-border dark:border-future-border">
                            <th className={th}>Topic</th>
                            <th className={th}>User</th>
                            <th className={th}>Status</th>
                            <th className={th}>Date</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-mentor-border dark:divide-future-border">
                          {recentInterviews.map((interview) => (
                            <tr key={interview.id}>
                              <td className={`${td} text-mentor-text`}>{interview.topic}</td>
                              <td className={`${td} text-mentor-text-secondary`}>{interview.userName}</td>
                              <td className={td}>
                                <StatusBadge status={interview.status} />
                              </td>
                              <td className={`${td} text-mentor-text-muted`}>{new Date(interview.createdAt).toLocaleDateString()}</td>
                            </tr>
                          ))}
                          {recentInterviews.length === 0 && <EmptyRow colSpan={4} text="No interviews yet." />}
                        </tbody>
                      </table>
                    </div>
                  </div>
                </div>
              </div>
            ))}

            {/* Users Tab */}
            {activeTab === 'users' && (
              <div className="space-y-4">
                <div className="flex flex-wrap justify-between items-center gap-3">
                  <div className="relative w-full sm:w-72">
                    <Search size={16} className="absolute left-3 top-1/2 -translate-y-1/2 text-mentor-text-muted" aria-hidden />
                    <input
                      type="text"
                      placeholder="Search users..."
                      aria-label="Search users"
                      value={usersSearchInput}
                      onChange={(e) => setUsersSearchInput(e.target.value)}
                      className="input pl-9"
                    />
                  </div>
                  <div className="text-sm text-mentor-text-muted">Total: {usersTotal} users</div>
                </div>

                {loading ? (
                  loadingCard
                ) : (
                  <>
                    <div className={tableWrap}>
                      <div className="overflow-x-auto" tabIndex={0} role="region" aria-label="Users">
                        <table className="min-w-full">
                          <thead>
                            <tr className="table-head border-b border-mentor-border dark:border-future-border">
                              <th className={th}>Name</th>
                              <th className={th}>Email</th>
                              <th className={th}>Role</th>
                              <th className={th}>Status</th>
                              <th className={`${th} text-right`}>Actions</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-mentor-border dark:divide-future-border">
                            {users.map((user) => (
                              <tr key={user._id}>
                                <td className={`${td} font-medium text-mentor-text`}>{user.name}</td>
                                <td className={`${td} text-mentor-text-secondary`}>{user.email}</td>
                                <td className={td}>
                                  <span className={`badge ${user.role === 'admin' ? 'badge-info' : 'badge-neutral'} capitalize`}>
                                    {user.role === 'admin' && <ShieldCheck size={12} aria-hidden />}
                                    {user.role}
                                  </span>
                                </td>
                                <td className={td}>
                                  <span className={`badge ${user.isActive ? 'badge-success' : 'badge-danger'}`}>
                                    {user.isActive ? 'Active' : 'Inactive'}
                                  </span>
                                </td>
                                <td className={`${td} text-right`}>
                                  <div className="flex justify-end gap-2">
                                    <button
                                      type="button"
                                      onClick={() => setCreditTarget({ id: user._id, name: user.name, email: user.email })}
                                      className={`${rowAction} btn-financial`}
                                      aria-label={`Adjust credits for ${user.name}`}
                                    >
                                      <Coins size={14} aria-hidden />
                                      Adjust credits
                                    </button>
                                    <button
                                      onClick={() => toggleUserActive(user._id, user.isActive)}
                                      className={`${rowAction} ${user.isActive ? 'btn-danger-outline' : 'btn-secondary'}`}
                                    >
                                      {user.isActive ? <UserX size={14} /> : <UserCheck size={14} />}
                                      {user.isActive ? 'Deactivate' : 'Activate'}
                                    </button>
                                    <button onClick={() => deleteUser(user._id)} className={`${rowAction} btn-danger-outline`}>
                                      <Trash2 size={14} />
                                      Delete
                                    </button>
                                  </div>
                                </td>
                              </tr>
                            ))}
                            {users.length === 0 && <EmptyRow colSpan={5} text="No users match this search." />}
                          </tbody>
                        </table>
                      </div>
                    </div>

                    <Pager
                      page={usersPage}
                      totalPages={Math.ceil(usersTotal / 10)}
                      onPrev={() => setUsersPage((p) => Math.max(1, p - 1))}
                      onNext={() => setUsersPage((p) => p + 1)}
                    />
                  </>
                )}
              </div>
            )}

            {/* Interviews Tab */}
            {activeTab === 'interviews' && (loading ? loadingCard : (
              <div className="space-y-4">
                <div className="text-sm text-mentor-text-muted">Total: {interviewsTotal} interviews</div>

                <div className={tableWrap}>
                  <div className="overflow-x-auto" tabIndex={0} role="region" aria-label="Interviews">
                    <table className="min-w-full">
                      <thead>
                        <tr className="table-head border-b border-mentor-border dark:border-future-border">
                          <th className={th}>Topic</th>
                          <th className={th}>User</th>
                          <th className={th}>Difficulty</th>
                          <th className={th}>Status</th>
                          <th className={th}>Score</th>
                          <th className={`${th} text-right`}>Actions</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-mentor-border dark:divide-future-border">
                        {interviews.map((interview) => (
                          <tr key={interview.id}>
                            <td className={`${td} text-mentor-text`}>{interview.topic}</td>
                            <td className={`${td} text-mentor-text-secondary`}>{interview.userName}</td>
                            <td className={`${td} text-mentor-text-secondary capitalize`}>{interview.difficulty}</td>
                            <td className={td}>
                              <StatusBadge status={interview.status} />
                            </td>
                            <td className={`${td} text-mentor-text`}>
                              {interview.overallScore ? interview.overallScore.toFixed(2) : 'N/A'}
                            </td>
                            <td className={`${td} text-right`}>
                              <div className="flex justify-end gap-2">
                                <button onClick={() => navigate(`/report/${interview.id}`)} className={`${rowAction} btn-secondary`}>
                                  <Eye size={14} />
                                  View
                                </button>
                                <button onClick={() => deleteInterview(interview.id)} className={`${rowAction} btn-danger-outline`}>
                                  <Trash2 size={14} />
                                  Delete
                                </button>
                              </div>
                            </td>
                          </tr>
                        ))}
                        {interviews.length === 0 && <EmptyRow colSpan={6} text="No interviews yet." />}
                      </tbody>
                    </table>
                  </div>
                </div>

                <Pager
                  page={interviewsPage}
                  totalPages={Math.ceil(interviewsTotal / 10)}
                  onPrev={() => setInterviewsPage((p) => Math.max(1, p - 1))}
                  onNext={() => setInterviewsPage((p) => p + 1)}
                />
              </div>
            ))}

            {/* Analytics Tab */}
            {activeTab === 'analytics' && (loading ? loadingCard : (
              <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
                <div className="card">
                  <h2 className="section-title mb-4">Interview Trend (Last 30 Days)</h2>
                  {interviewTrend.length === 0 ? (
                    <p className="text-sm text-mentor-text-secondary py-10 text-center">No interviews in the last 30 days.</p>
                  ) : (
                    <ResponsiveContainer width="100%" height={300}>
                      <LineChart data={interviewTrend}>
                        <CartesianGrid strokeDasharray="3 3" stroke={chart.grid} />
                        {/* QA-BL-179: the margin keeps the first date clear of the y-axis "0". */}
                        <XAxis dataKey="_id" tick={{ fill: chart.axis, fontSize: 12 }} tickMargin={8} stroke={chart.grid} />
                        <YAxis allowDecimals={false} tick={{ fill: chart.axis, fontSize: 12 }} stroke={chart.grid} />
                        <Tooltip contentStyle={chart.tooltip} labelStyle={chart.tooltipLabel} />
                        <Legend wrapperStyle={chart.legend} />
                        <Line type="monotone" dataKey="count" name="Interviews" stroke={chart.primary} strokeWidth={2} dot={{ r: 3, fill: chart.primary }} />
                      </LineChart>
                    </ResponsiveContainer>
                  )}
                </div>

                <div className="card">
                  <h2 className="section-title mb-4">Average Scores by Difficulty</h2>
                  {scoresByDifficulty.length === 0 ? (
                    <p className="text-sm text-mentor-text-secondary py-10 text-center">No scored interviews yet.</p>
                  ) : (
                    <ResponsiveContainer width="100%" height={300}>
                      <BarChart data={scoresByDifficulty}>
                        <CartesianGrid strokeDasharray="3 3" stroke={chart.grid} vertical={false} />
                        <XAxis dataKey="_id" tick={{ fill: chart.axis, fontSize: 12 }} stroke={chart.grid} />
                        <YAxis tick={{ fill: chart.axis, fontSize: 12 }} stroke={chart.grid} />
                        <Tooltip contentStyle={chart.tooltip} labelStyle={chart.tooltipLabel} cursor={{ fill: chart.grid, opacity: 0.4 }} />
                        <Legend wrapperStyle={chart.legend} />
                        <Bar dataKey="averageScore" name="Average score" fill={chart.primaryFill} radius={[6, 6, 0, 0]} />
                      </BarChart>
                    </ResponsiveContainer>
                  )}
                </div>
              </div>
            ))}

            {/* Payment Orders Tab (PR-BILL-8) — troubleshoot stuck/failed payments, refund */}
            {activeTab === 'payments' && (
              <div className="space-y-4">
                <div className="flex flex-wrap justify-between items-center gap-3">
                  <select
                    value={paymentOrdersStatus}
                    aria-label="Filter by payment status"
                    onChange={(e) => {
                      setPaymentOrdersPage(1);
                      setPaymentOrdersStatus(e.target.value);
                    }}
                    className="input w-auto"
                  >
                    <option value="">All statuses</option>
                    <option value="created">created</option>
                    <option value="provider_created">provider_created</option>
                    <option value="payment_pending">payment_pending</option>
                    <option value="paid">paid</option>
                    <option value="failed">failed</option>
                    <option value="cancelled">cancelled</option>
                    <option value="expired">expired</option>
                    <option value="refunded">refunded</option>
                    <option value="partially_refunded">partially_refunded</option>
                  </select>
                  <div className="text-sm text-mentor-text-muted">Total: {paymentOrdersTotal} orders</div>
                </div>

                {loading ? (
                  loadingCard
                ) : (
                  <>
                    <div className={tableWrap}>
                      <div className="overflow-x-auto" tabIndex={0} role="region" aria-label="Payment orders">
                        <table className="min-w-full">
                          <thead>
                            <tr className="table-head border-b border-mentor-border dark:border-future-border">
                              <th className={th}>User</th>
                              <th className={th}>Type</th>
                              <th className={th}>Amount</th>
                              <th className={th}>Status</th>
                              <th className={th}>Date</th>
                              <th className={`${th} text-right`}>Actions</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-mentor-border dark:divide-future-border">
                            {paymentOrders.map((order) => (
                              <tr key={order.id}>
                                <td className={`${td} text-mentor-text-secondary`}>{order.userEmail || order.userId}</td>
                                <td className={`${td} text-mentor-text`}>{order.planCode
                                  ? planDisplayName(order.planCode, { name: order.planName })
                                  : order.creditPackCode
                                    ? planDisplayName(order.creditPackCode, { name: order.creditPackName })
                                    : readablePlanCode(order.purchaseType)}</td>
                                <td className={`${td} font-semibold text-mentor-text tabular-nums`}>
                                  {(order.amountPaise / 100).toFixed(2)} {order.currency}
                                </td>
                                <td className={td}>
                                  <StatusBadge status={order.status} />
                                </td>
                                <td className={`${td} text-mentor-text-muted`}>{new Date(order.createdAt).toLocaleDateString()}</td>
                                <td className={`${td} text-right`}>
                                  <div className="flex justify-end gap-2">
                                    <button onClick={() => reconcilePaymentOrder(order.id)} className={`${rowAction} btn-secondary`}>
                                      <RefreshCw size={14} />
                                      Reconcile
                                    </button>
                                    {order.status === 'paid' && (
                                      <button onClick={() => refundPaymentOrder(order)} className={`${rowAction} btn-financial`}>
                                        <Undo2 size={14} />
                                        Refund
                                      </button>
                                    )}
                                  </div>
                                </td>
                              </tr>
                            ))}
                            {paymentOrders.length === 0 && <EmptyRow colSpan={6} text="No payment orders match this filter." />}
                          </tbody>
                        </table>
                      </div>
                    </div>

                    <Pager
                      page={paymentOrdersPage}
                      totalPages={Math.ceil(paymentOrdersTotal / 10)}
                      onPrev={() => setPaymentOrdersPage((p) => Math.max(1, p - 1))}
                      onNext={() => setPaymentOrdersPage((p) => p + 1)}
                    />
                  </>
                )}
              </div>
            )}

            {/* Operational Jobs Tab (PR-OPS-1/2) — dead-lettered/failed async job visibility + manual retry */}
            {activeTab === 'jobs' && (
              <div className="space-y-4">
                <div className="flex flex-wrap justify-between items-center gap-3">
                  <select
                    value={jobsStatus}
                    aria-label="Filter by job status"
                    onChange={(e) => {
                      setJobsPage(1);
                      setJobsStatus(e.target.value);
                    }}
                    className="input w-auto"
                  >
                    <option value="">All statuses</option>
                    <option value="pending">pending</option>
                    <option value="active">active</option>
                    <option value="completed">completed</option>
                    <option value="dead_letter">dead_letter</option>
                    <option value="cancelled">cancelled</option>
                  </select>
                  <div className="text-sm text-mentor-text-muted">Total: {jobsTotal} jobs</div>
                </div>

                {loading ? (
                  loadingCard
                ) : (
                  <>
                    <div className={tableWrap}>
                      <div className="overflow-x-auto" tabIndex={0} role="region" aria-label="Operational jobs">
                        <table className="min-w-full">
                          <thead>
                            <tr className="table-head border-b border-mentor-border dark:border-future-border">
                              <th className={th}>Type</th>
                              <th className={th}>Status</th>
                              <th className={th}>Attempts</th>
                              <th className={th}>Failure</th>
                              <th className={th}>Created</th>
                              <th className={`${th} text-right`}>Actions</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-mentor-border dark:divide-future-border">
                            {operationalJobs.map((job) => (
                              <tr key={job.id}>
                                <td className={`${td} text-mentor-text font-mono text-xs`}>{job.jobType}</td>
                                <td className={td}>
                                  <StatusBadge status={job.status} />
                                </td>
                                <td className={`${td} text-mentor-text tabular-nums`}>
                                  {job.attemptCount}/{job.maxAttempts}
                                </td>
                                <td className={`${td} text-mentor-text-muted`}>{job.failureCode || '—'}</td>
                                <td className={`${td} text-mentor-text-muted`}>{new Date(job.createdAt).toLocaleString()}</td>
                                <td className={`${td} text-right`}>
                                  {(job.status === 'dead_letter' || job.status === 'pending') && (
                                    <button onClick={() => retryOperationalJob(job.id)} className={`${rowAction} btn-secondary`}>
                                      <RotateCcw size={14} />
                                      Retry
                                    </button>
                                  )}
                                </td>
                              </tr>
                            ))}
                            {operationalJobs.length === 0 && <EmptyRow colSpan={6} text="No jobs match this filter." />}
                          </tbody>
                        </table>
                      </div>
                    </div>

                    <Pager
                      page={jobsPage}
                      totalPages={Math.ceil(jobsTotal / 10)}
                      onPrev={() => setJobsPage((p) => Math.max(1, p - 1))}
                      onNext={() => setJobsPage((p) => p + 1)}
                    />
                  </>
                )}
              </div>
            )}

            {/* Privacy Audit Tab (PR-PRIVACY-5) — read-only trail for support tickets / deletion proof */}
            {activeTab === 'privacy' && (loading ? loadingCard : (
              <div className="space-y-4">
                <div className="text-sm text-mentor-text-muted">Total: {privacyTotal} entries</div>

                <div className={tableWrap}>
                  <div className="overflow-x-auto" tabIndex={0} role="region" aria-label="Privacy audit trail">
                    <table className="min-w-full">
                      <thead>
                        <tr className="table-head border-b border-mentor-border dark:border-future-border">
                          <th className={th}>Action</th>
                          <th className={th}>Actor</th>
                          <th className={th}>Subject</th>
                          <th className={th}>Status</th>
                          <th className={th}>Requested</th>
                          <th className={th}>Completed</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-mentor-border dark:divide-future-border">
                        {privacyAudit.map((entry, idx) => (
                          <tr key={idx}>
                            <td className={`${td} text-mentor-text`}>{entry.action}</td>
                            <td className={`${td} text-mentor-text-muted font-mono text-xs`}>{entry.actorUserId || '—'}</td>
                            <td className={`${td} text-mentor-text-muted font-mono text-xs`}>{entry.subjectUserId || '—'}</td>
                            <td className={td}>
                              <StatusBadge status={entry.status} />
                            </td>
                            <td className={`${td} text-mentor-text-muted`}>{new Date(entry.requestedAt).toLocaleString()}</td>
                            <td className={`${td} text-mentor-text-muted`}>
                              {entry.completedAt ? new Date(entry.completedAt).toLocaleString() : '—'}
                            </td>
                          </tr>
                        ))}
                        {privacyAudit.length === 0 && <EmptyRow colSpan={6} text="No privacy audit entries yet." />}
                      </tbody>
                    </table>
                  </div>
                </div>

                <Pager
                  page={privacyPage}
                  totalPages={Math.ceil(privacyTotal / 10)}
                  onPrev={() => setPrivacyPage((p) => Math.max(1, p - 1))}
                  onNext={() => setPrivacyPage((p) => p + 1)}
                />
              </div>
            ))}

            {/* Email Delivery Diagnostics (PR-COMM-6) — masked recipient only, no raw body/secrets/tokens */}
            {activeTab === 'email' && (
              <div className="space-y-4">
                <div className="flex flex-wrap gap-3 items-center">
                  <select
                    value={emailStatus}
                    aria-label="Filter by delivery status"
                    onChange={(e) => {
                      setEmailPage(1);
                      setEmailStatus(e.target.value);
                    }}
                    className="input w-auto"
                  >
                    <option value="">All statuses</option>
                    <option value="queued">queued</option>
                    <option value="sent">sent</option>
                    <option value="delivered">delivered</option>
                    <option value="failed">failed</option>
                    <option value="bounced">bounced</option>
                  </select>
                  <input
                    type="text"
                    placeholder="Template code..."
                    aria-label="Filter by template code"
                    value={emailTemplateCodeInput}
                    onChange={(e) => setEmailTemplateCodeInput(e.target.value)}
                    className="input w-full sm:w-56"
                  />
                  <div className="text-sm text-mentor-text-muted sm:ml-auto">Total: {emailTotal}</div>
                </div>

                {loading ? (
                  loadingCard
                ) : (
                  <>
                    <div className={tableWrap}>
                      <div className="overflow-x-auto" tabIndex={0} role="region" aria-label="Email deliveries">
                        <table className="min-w-full">
                          <thead>
                            <tr className="table-head border-b border-mentor-border dark:border-future-border">
                              <th className={th}>Recipient</th>
                              <th className={th}>Template</th>
                              <th className={th}>Provider</th>
                              <th className={th}>Status</th>
                              <th className={th}>Attempts</th>
                              <th className={th}>Created</th>
                              <th className={`${th} text-right`}>Detail</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-mentor-border dark:divide-future-border">
                            {emailDeliveries.map((delivery) => (
                              <React.Fragment key={delivery.id}>
                                <tr>
                                  <td className={`${td} text-mentor-text`}>{delivery.recipientMasked}</td>
                                  <td className={`${td} text-mentor-text-secondary font-mono text-xs`}>{delivery.templateCode}</td>
                                  <td className={`${td} text-mentor-text-secondary`}>{delivery.provider}</td>
                                  <td className={td}>
                                    <StatusBadge status={delivery.status} />
                                  </td>
                                  <td className={`${td} text-mentor-text tabular-nums`}>
                                    {delivery.attemptCount}/{delivery.maxAttempts}
                                  </td>
                                  <td className={`${td} text-mentor-text-muted`}>{new Date(delivery.createdAt).toLocaleString()}</td>
                                  <td className={`${td} text-right`}>
                                    <button
                                      onClick={() => setExpandedDeliveryId((id) => (id === delivery.id ? null : delivery.id))}
                                      aria-expanded={expandedDeliveryId === delivery.id}
                                      className={`${rowAction} btn-secondary`}
                                    >
                                      {expandedDeliveryId === delivery.id ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
                                      {expandedDeliveryId === delivery.id ? 'Hide' : 'View'}
                                    </button>
                                  </td>
                                </tr>
                                {expandedDeliveryId === delivery.id && (
                                  <tr>
                                    <td colSpan={7} className="px-4 sm:px-6 py-4 surface-muted rounded-none text-sm text-mentor-text">
                                      <dl className="grid grid-cols-1 md:grid-cols-2 gap-x-6 gap-y-2">
                                        <DetailItem label="Subject" value={delivery.subjectSnapshot} wide />
                                        <DetailItem label="Provider message ID" value={delivery.providerMessageId || '—'} />
                                        <DetailItem
                                          label="Related entity"
                                          value={delivery.relatedEntityType ? `${delivery.relatedEntityType} (${delivery.relatedEntityId})` : '—'}
                                        />
                                        <DetailItem label="Sent" value={delivery.sentAt ? new Date(delivery.sentAt).toLocaleString() : '—'} />
                                        <DetailItem label="Delivered" value={delivery.deliveredAt ? new Date(delivery.deliveredAt).toLocaleString() : '—'} />
                                        <DetailItem label="Failed" value={delivery.failedAt ? new Date(delivery.failedAt).toLocaleString() : '—'} />
                                        <DetailItem label="Bounced" value={delivery.bouncedAt ? new Date(delivery.bouncedAt).toLocaleString() : '—'} />
                                        <DetailItem label="Next attempt" value={delivery.nextAttemptAt ? new Date(delivery.nextAttemptAt).toLocaleString() : '—'} />
                                        <DetailItem label="Failure code" value={delivery.failureCode || '—'} />
                                        <DetailItem label="Failure message" value={delivery.failureMessage || '—'} wide />
                                      </dl>
                                    </td>
                                  </tr>
                                )}
                              </React.Fragment>
                            ))}
                            {emailDeliveries.length === 0 && <EmptyRow colSpan={7} text="No email deliveries found." />}
                          </tbody>
                        </table>
                      </div>
                    </div>

                    <Pager
                      page={emailPage}
                      totalPages={Math.ceil(emailTotal / 10)}
                      onPrev={() => setEmailPage((p) => Math.max(1, p - 1))}
                      onNext={() => setEmailPage((p) => p + 1)}
                    />
                  </>
                )}
              </div>
            )}

            {/* Storage Orphan-Metadata Diagnostics (PR-STORAGE-5) — read-only, bounded sample scan, never deletes */}
            {activeTab === 'storage' && (
              <div className="space-y-4">
                <div className="flex flex-col sm:flex-row sm:justify-between sm:items-center gap-3">
                  <p className="text-sm text-mentor-text-secondary">
                    Checks a bounded, recent sample of tracked object-storage rows for DB-metadata-without-object drift. Read-only — never deletes anything.
                  </p>
                  <button onClick={fetchStorageDiagnostics} disabled={storageLoading} className="btn btn-primary shrink-0 self-start">
                    <RefreshCw size={16} className={storageLoading ? 'animate-spin' : ''} />
                    {storageLoading ? 'Scanning...' : 'Re-run Scan'}
                  </button>
                </div>

                {storageError && (
                  <div className="alert alert-danger" role="alert">
                    <AlertCircle size={16} className="mt-0.5 shrink-0" />
                    <p>{storageError}</p>
                  </div>
                )}

                {storageLoading ? (
                  <div className="card p-16 text-center">
                    <Loader2 className="w-8 h-8 text-primary-600 animate-spin mx-auto" />
                  </div>
                ) : storageDiagnostics ? (
                  <div className="space-y-4">
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 sm:gap-4">
                      <StatCard
                        title="Storage Provider"
                        value={storageDiagnostics.providerAvailable ? 'Available' : 'Not configured'}
                        icon={storageDiagnostics.providerAvailable ? CheckCircle2 : AlertTriangle}
                        tone={storageDiagnostics.providerAvailable ? 'success' : 'warning'}
                      />
                      <StatCard title="Sampled Resumes" value={storageDiagnostics.sampledResumes} icon={FileText} />
                      <StatCard title="Sampled Knowledge Docs" value={storageDiagnostics.sampledKnowledgeDocuments} icon={BookOpen} />
                    </div>

                    <div className={tableWrap}>
                      <div className="overflow-x-auto" tabIndex={0} role="region" aria-label="Orphaned storage metadata">
                        <table className="min-w-full">
                          <thead>
                            <tr className="table-head border-b border-mentor-border dark:border-future-border">
                              <th className={th}>Collection</th>
                              <th className={th}>Record ID</th>
                              <th className={th}>Object Key</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-mentor-border dark:divide-future-border">
                            {storageDiagnostics.orphanedMetadata.map((orphan) => (
                              <tr key={`${orphan.collection}-${orphan.id}`}>
                                <td className={`${td} text-mentor-text`}>{orphan.collection}</td>
                                <td className={`${td} text-mentor-text-muted font-mono text-xs`}>{orphan.id}</td>
                                <td className={`${td} text-mentor-text-muted font-mono text-xs`}>{orphan.objectKey}</td>
                              </tr>
                            ))}
                            {storageDiagnostics.orphanedMetadata.length === 0 && (
                              <EmptyRow colSpan={3} text="No orphaned metadata found in the sampled rows." />
                            )}
                          </tbody>
                        </table>
                      </div>
                    </div>
                  </div>
                ) : null}
              </div>
            )}
        </>
      </main>
      {creditTarget && <AdminCreditAdjustmentDialog target={creditTarget} token={token} onClose={() => setCreditTarget(null)} />}
    </AuthenticatedLayout>
  );
};

type AdminTab = 'dashboard' | 'users' | 'interviews' | 'analytics' | 'payments' | 'jobs' | 'privacy' | 'email' | 'storage';

const ADMIN_TABS: Array<{ key: AdminTab; label: string }> = [
  { key: 'dashboard', label: 'Dashboard' },
  { key: 'users', label: 'Users' },
  { key: 'interviews', label: 'Interviews' },
  { key: 'analytics', label: 'Analytics' },
  { key: 'payments', label: 'Payments' },
  { key: 'jobs', label: 'Jobs' },
  { key: 'privacy', label: 'Privacy' },
  { key: 'email', label: 'Email' },
  { key: 'storage', label: 'Storage' },
];

/** Status words stay visible; the colour only reinforces them. Unknown statuses fall back to neutral. */
const STATUS_BADGE: Record<string, string> = {
  evaluated: 'badge-success',
  completed: 'badge-success',
  paid: 'badge-success',
  sent: 'badge-success',
  delivered: 'badge-success',
  active: 'badge-info',
  'in-progress': 'badge-warning',
  in_progress: 'badge-warning',
  pending: 'badge-warning',
  queued: 'badge-warning',
  created: 'badge-warning',
  provider_created: 'badge-warning',
  payment_pending: 'badge-warning',
  refunded: 'badge-info',
  partially_refunded: 'badge-info',
  failed: 'badge-danger',
  bounced: 'badge-danger',
  dead_letter: 'badge-danger',
  cancelled: 'badge-neutral',
  expired: 'badge-neutral',
};

const StatusBadge: React.FC<{ status: string }> = ({ status }) => (
  <span className={`badge ${STATUS_BADGE[status] || 'badge-neutral'}`}>{status}</span>
);

const EmptyRow: React.FC<{ colSpan: number; text: string }> = ({ colSpan, text }) => (
  <tr>
    <td colSpan={colSpan} className="px-6 py-10 text-center text-sm text-mentor-text-secondary">
      {text}
    </td>
  </tr>
);

const DetailItem: React.FC<{ label: string; value: string; wide?: boolean }> = ({ label, value, wide }) => (
  <div className={wide ? 'md:col-span-2' : ''}>
    <dt className="inline text-mentor-text-muted">{label}: </dt>
    <dd className="inline break-words">{value}</dd>
  </div>
);

const Pager: React.FC<{ page: number; totalPages: number; onPrev: () => void; onNext: () => void }> = ({
  page,
  totalPages,
  onPrev,
  onNext,
}) => (
  <div className="flex justify-between items-center gap-3">
    <button onClick={onPrev} disabled={page === 1} className="btn btn-secondary px-3 py-2">
      <ChevronLeft size={16} />
      Previous
    </button>
    <span className="text-sm text-mentor-text-muted">
      Page {page} of {Math.max(1, totalPages)}
    </span>
    <button onClick={onNext} disabled={page >= totalPages} className="btn btn-secondary px-3 py-2">
      Next
      <ChevronRight size={16} />
    </button>
  </div>
);

const STAT_TONE = {
  default: 'bg-mentor-aqua text-primary-600 dark:bg-future-violet/10 dark:text-future-violet',
  success: 'bg-emerald-50 text-emerald-700 dark:bg-future-success/10 dark:text-future-success',
  warning: 'bg-amber-50 text-amber-700 dark:bg-future-warning/10 dark:text-future-warning',
};

const StatCard: React.FC<{ title: string; value: number | string; icon: LucideIcon; tone?: keyof typeof STAT_TONE }> = ({
  title,
  value,
  icon: Icon,
  tone = 'default',
}) => (
  <div className="card-flat flex items-center justify-between gap-3">
    <div className="min-w-0">
      <p className="text-xs sm:text-sm font-medium text-mentor-text-muted">{title}</p>
      <p className="text-xl sm:text-2xl font-bold text-mentor-text mt-1 truncate">{value}</p>
    </div>
    <div className={`w-10 h-10 sm:w-11 sm:h-11 rounded-xl flex items-center justify-center shrink-0 ${STAT_TONE[tone]}`}>
      <Icon size={20} aria-hidden />
    </div>
  </div>
);

export default AdminDashboard;
