import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import axios from 'axios';
import { useAuth } from '../contexts/AuthContext';
import AuthenticatedLayout from '../components/AuthenticatedLayout';
import { API_BASE_URL } from '../config/api.config';
import { useDebouncedValue } from '../hooks/useDebouncedValue';
import { planDisplayName } from '../utils/planLabel';
import AdminCreditAdjustmentDialog from '../components/admin/AdminCreditAdjustmentDialog';
import {
  AlertCircle,
  ArrowLeft,
  Briefcase,
  CalendarX,
  CheckCircle2,
  ChevronLeft,
  Coins,
  ChevronRight,
  FileSignature,
  GraduationCap,
  IndianRupee,
  Loader2,
  MailX,
  PauseCircle,
  PlayCircle,
  Plus,
  Search,
  Send,
  Settings2,
  UserCog,
  Wallet,
  X,
  XCircle,
} from 'lucide-react';

/**
 * Super Admin B2B organization provisioning (PR-PROVISIONING). A separate
 * route (`/admin/organizations`, gated identically to `/admin` via
 * `<ProtectedRoute adminOnly>` in App.tsx) rather than a new tab bolted onto
 * AdminDashboard.tsx — that file is already ~950 lines across 7 tabs, and
 * this feature (create org + owner, invitation lifecycle, suspend/
 * reactivate, owner transfer) is substantial enough to warrant its own
 * page rather than pushing that file past ~1500 lines. Mirrors
 * AdminDashboard.tsx's own conventions exactly: plain axios + Bearer token
 * (not the organizationApi.ts class, which is the MEMBER-facing org API,
 * not the Super-Admin provisioning one), AuthenticatedLayout, Tailwind
 * table/badge/button styling, `confirm()` for destructive actions.
 */

type OrgType = 'institute' | 'company';
type OrgStatus = 'active' | 'suspended' | 'archived';

interface OrganizationRow {
  id: string;
  name: string;
  slug: string;
  type: OrgType;
  status: OrgStatus;
  owner: { id: string; name?: string; email?: string };
  createdAt: string;
}

interface OrganizationDetail extends OrganizationRow {
  description?: string;
  website?: string;
  ownerInvitation: { id: string; status: string; email: string; expiresAt: string } | null;
  subscription: { planCode: string; planName?: string; status: string; currentPeriodEnd?: string } | null;
}

type ContractStatus = 'draft' | 'active' | 'expired' | 'cancelled';

interface ContractRow {
  id: string;
  organizationId: string;
  contractCode: string;
  status: ContractStatus;
  startDate: string;
  endDate?: string;
  billingModel: string;
  planCode?: string;
  contractValueInrPaise?: number;
  creditAllowance?: number;
  renewalTerms?: string;
  externalReference?: string;
  activatedAt?: string;
  expiredAt?: string;
  cancelledAt?: string;
  createdAt: string;
}

interface ManualPaymentRow {
  id: string;
  organizationId: string;
  method: string;
  amountPaise: number;
  currency: string;
  referenceNote?: string;
  paymentDate: string;
  source: string;
  contractId?: string;
  notes?: string;
  createdAt: string;
}

function contractStatusBadgeClass(status: ContractStatus): string {
  if (status === 'active') return 'badge-success';
  if (status === 'draft') return 'badge-neutral';
  if (status === 'expired') return 'badge-warning';
  return 'badge-danger';
}

/** The backend's `message` for a failed request, else `fallback`. */
function errorMessage(err: unknown, fallback: string): string {
  return (err as { response?: { data?: { message?: string } } } | null)?.response?.data?.message || fallback;
}

function authHeaders(token: string | null) {
  return { headers: { Authorization: `Bearer ${token}` } };
}

function statusBadgeClass(status: OrgStatus): string {
  if (status === 'active') return 'badge-success';
  if (status === 'suspended') return 'badge-warning';
  return 'badge-neutral';
}

const OrganizationsAdminPage: React.FC = () => {
  const navigate = useNavigate();
  const { token, isAdmin } = useAuth();

  useEffect(() => {
    if (!isAdmin) {
      navigate('/setup');
    }
  }, [isAdmin, navigate]);

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  const [organizations, setOrganizations] = useState<OrganizationRow[]>([]);
  const [page, setPage] = useState(1);
  const [total, setTotal] = useState(0);
  const [typeFilter, setTypeFilter] = useState('');
  const [statusFilter, setStatusFilter] = useState('');
  const [search, setSearch] = useState('');
  const [searchInput, setSearchInput] = useState('');

  const [showCreateForm, setShowCreateForm] = useState(false);
  const [creating, setCreating] = useState(false);
  const [createError, setCreateError] = useState('');
  const [createForm, setCreateForm] = useState({
    name: '',
    type: 'institute' as OrgType,
    ownerEmail: '',
    ownerName: '',
  });

  const [selectedOrgId, setSelectedOrgId] = useState<string | null>(null);
  const [selectedOrg, setSelectedOrg] = useState<OrganizationDetail | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [actionError, setActionError] = useState('');
  const [actionBusy, setActionBusy] = useState(false);
  const [changeOwnerEmail, setChangeOwnerEmail] = useState('');
  const [showChangeOwnerForm, setShowChangeOwnerForm] = useState(false);
  // QA-BL-297: audited Super Admin organization interview-credit adjustment dialog.
  const [creditDialogOpen, setCreditDialogOpen] = useState(false);

  // Enterprise contracts (PR-B2B-BILL-5) — organization-scoped, Super Admin only.
  const [contracts, setContracts] = useState<ContractRow[]>([]);
  const [contractsLoading, setContractsLoading] = useState(false);
  const [contractsError, setContractsError] = useState('');
  const [showCreateContractForm, setShowCreateContractForm] = useState(false);
  const [creatingContract, setCreatingContract] = useState(false);
  const [contractForm, setContractForm] = useState({
    startDate: '',
    endDate: '',
    billingModel: 'prepaid' as 'prepaid' | 'monthly' | 'annual' | 'custom',
    planCode: '',
    contractValueInrPaise: '',
    creditAllowance: '',
    renewalTerms: '',
    externalReference: '',
  });

  // Manual B2B payments — recorded against a contract or standalone.
  const [manualPayments, setManualPayments] = useState<ManualPaymentRow[]>([]);
  const [manualPaymentsLoading, setManualPaymentsLoading] = useState(false);
  const [manualPaymentsError, setManualPaymentsError] = useState('');
  const [showRecordPaymentForm, setShowRecordPaymentForm] = useState(false);
  const [recordingPayment, setRecordingPayment] = useState(false);
  const [paymentForm, setPaymentForm] = useState({
    method: 'bank_transfer' as 'bank_transfer' | 'invoice' | 'offline' | 'other',
    amountRupees: '',
    referenceNote: '',
    paymentDate: '',
    contractId: '',
    notes: '',
  });

  // QA-BL-158: the search box keeps its own text; the list request follows the settled text (debounced)
  // and resets to page 1 together with it, so typing sends one request instead of one per keystroke.
  const debouncedSearch = useDebouncedValue(searchInput);
  useEffect(() => {
    if (debouncedSearch === search) return;
    setSearch(debouncedSearch);
    setPage(1);
  }, [debouncedSearch, search]);

  // Only the newest list request may apply its result, error or loading state: an older, slower
  // response (an earlier query, page or filter) is dropped.
  const listRequestSeq = useRef(0);
  const fetchOrganizations = useCallback(async () => {
    const seq = ++listRequestSeq.current;
    const isCurrent = () => seq === listRequestSeq.current;
    setLoading(true);
    setError('');
    try {
      const params: Record<string, string | number> = { page, limit: 10 };
      if (typeFilter) params.type = typeFilter;
      if (statusFilter) params.status = statusFilter;
      if (search) params.search = search;

      const response = await axios.get(`${API_BASE_URL}/admin/organizations`, { ...authHeaders(token), params });
      if (!isCurrent()) return;
      setOrganizations(response.data.data.organizations);
      setTotal(response.data.data.pagination.total);
    } catch (err: unknown) {
      if (isCurrent()) setError(errorMessage(err, 'Failed to load organizations'));
    } finally {
      if (isCurrent()) setLoading(false);
    }
  }, [token, page, typeFilter, statusFilter, search]);

  // QA-BL-156: detail, contracts and payments responses are applied only while their organization is
  // still the selected one, so a late response for a previously selected organization is dropped.
  const selectedOrgIdRef = useRef<string | null>(null);
  selectedOrgIdRef.current = selectedOrgId;
  const isSelected = (organizationId: string) => selectedOrgIdRef.current === organizationId;

  useEffect(() => {
    fetchOrganizations();
  }, [fetchOrganizations]);

  const fetchDetail = useCallback(
    async (organizationId: string) => {
      setDetailLoading(true);
      setActionError('');
      try {
        const response = await axios.get(`${API_BASE_URL}/admin/organizations/${organizationId}`, authHeaders(token));
        if (isSelected(organizationId)) setSelectedOrg(response.data.data);
      } catch (err: unknown) {
        if (isSelected(organizationId)) setActionError(errorMessage(err, 'Failed to load organization detail'));
      } finally {
        if (isSelected(organizationId)) setDetailLoading(false);
      }
    },
    [token]
  );

  const fetchContracts = useCallback(
    async (organizationId: string) => {
      setContractsLoading(true);
      setContractsError('');
      try {
        const response = await axios.get(`${API_BASE_URL}/admin/organizations/${organizationId}/contracts`, {
          ...authHeaders(token),
          params: { limit: 50 },
        });
        if (isSelected(organizationId)) setContracts(response.data.data.contracts);
      } catch (err: unknown) {
        if (isSelected(organizationId)) setContractsError(errorMessage(err, 'Failed to load contracts'));
      } finally {
        if (isSelected(organizationId)) setContractsLoading(false);
      }
    },
    [token]
  );

  const fetchManualPayments = useCallback(
    async (organizationId: string) => {
      setManualPaymentsLoading(true);
      setManualPaymentsError('');
      try {
        const response = await axios.get(`${API_BASE_URL}/admin/organizations/${organizationId}/manual-payments`, {
          ...authHeaders(token),
          params: { limit: 50 },
        });
        if (isSelected(organizationId)) setManualPayments(response.data.data.payments);
      } catch (err: unknown) {
        if (isSelected(organizationId)) setManualPaymentsError(errorMessage(err, 'Failed to load manual payments'));
      } finally {
        if (isSelected(organizationId)) setManualPaymentsLoading(false);
      }
    },
    [token]
  );

  useEffect(() => {
    // A new selection starts from an empty panel: the previous organization's detail, contracts and
    // payments (and any error about them) never stay on screen for the newly selected id.
    setSelectedOrg(null);
    setContracts([]);
    setManualPayments([]);
    setActionError('');
    setContractsError('');
    setManualPaymentsError('');
    if (selectedOrgId) {
      fetchDetail(selectedOrgId);
      fetchContracts(selectedOrgId);
      fetchManualPayments(selectedOrgId);
      setShowChangeOwnerForm(false);
      setChangeOwnerEmail('');
      setShowCreateContractForm(false);
      setShowRecordPaymentForm(false);
    }
    setCreditDialogOpen(false);
  }, [selectedOrgId, fetchDetail, fetchContracts, fetchManualPayments]);

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    setCreateError('');

    if (!createForm.name.trim() || !createForm.ownerEmail.trim()) {
      setCreateError('Name and owner email are required.');
      return;
    }

    setCreating(true);
    try {
      const idempotencyKey =
        (globalThis.crypto && 'randomUUID' in globalThis.crypto && globalThis.crypto.randomUUID()) ||
        `${Date.now()}-${Math.random().toString(36).slice(2)}`;

      await axios.post(
        `${API_BASE_URL}/admin/organizations`,
        {
          name: createForm.name.trim(),
          type: createForm.type,
          ownerEmail: createForm.ownerEmail.trim(),
          ownerName: createForm.ownerName.trim() || undefined,
          idempotencyKey,
        },
        authHeaders(token)
      );

      setCreateForm({ name: '', type: 'institute', ownerEmail: '', ownerName: '' });
      setShowCreateForm(false);
      setPage(1);
      await fetchOrganizations();
    } catch (err: any) {
      setCreateError(err.response?.data?.message || 'Failed to create organization');
    } finally {
      setCreating(false);
    }
  };

  const runAction = async (action: () => Promise<void>) => {
    setActionError('');
    setActionBusy(true);
    try {
      await action();
      if (selectedOrgId) await fetchDetail(selectedOrgId);
      await fetchOrganizations();
    } catch (err: any) {
      setActionError(err.response?.data?.message || 'Action failed');
    } finally {
      setActionBusy(false);
    }
  };

  const handleResendInvite = () =>
    runAction(async () => {
      await axios.post(`${API_BASE_URL}/admin/organizations/${selectedOrgId}/owner-invitation/resend`, {}, authHeaders(token));
    });

  const handleRevokeInvite = () =>
    runAction(async () => {
      if (!confirm('Revoke the pending owner invitation? The current invite link will stop working.')) return;
      await axios.post(`${API_BASE_URL}/admin/organizations/${selectedOrgId}/owner-invitation/revoke`, {}, authHeaders(token));
    });

  const handleSuspend = () =>
    runAction(async () => {
      if (!confirm('Suspend this organization? Members will lose normal operational access until reactivated.')) return;
      await axios.post(`${API_BASE_URL}/admin/organizations/${selectedOrgId}/suspend`, {}, authHeaders(token));
    });

  const handleReactivate = () =>
    runAction(async () => {
      await axios.post(`${API_BASE_URL}/admin/organizations/${selectedOrgId}/reactivate`, {}, authHeaders(token));
    });

  const handleChangeOwner = (e: React.FormEvent) => {
    e.preventDefault();
    if (!changeOwnerEmail.trim()) return;
    if (!confirm(`Transfer ownership to ${changeOwnerEmail.trim()}? The previous owner keeps admin-level access.`)) return;
    runAction(async () => {
      await axios.post(
        `${API_BASE_URL}/admin/organizations/${selectedOrgId}/change-owner`,
        { email: changeOwnerEmail.trim() },
        authHeaders(token)
      );
      setShowChangeOwnerForm(false);
      setChangeOwnerEmail('');
    });
  };

  const handleCreateContract = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedOrgId) return;
    setContractsError('');
    if (!contractForm.startDate) {
      setContractsError('Start date is required.');
      return;
    }
    setCreatingContract(true);
    try {
      await axios.post(
        `${API_BASE_URL}/admin/organizations/${selectedOrgId}/contracts`,
        {
          startDate: contractForm.startDate,
          endDate: contractForm.endDate || undefined,
          billingModel: contractForm.billingModel,
          planCode: contractForm.planCode.trim() || undefined,
          contractValueInrPaise: contractForm.contractValueInrPaise ? Math.round(Number(contractForm.contractValueInrPaise) * 100) : undefined,
          creditAllowance: contractForm.creditAllowance ? Number(contractForm.creditAllowance) : undefined,
          renewalTerms: contractForm.renewalTerms.trim() || undefined,
          externalReference: contractForm.externalReference.trim() || undefined,
        },
        authHeaders(token)
      );
      setContractForm({
        startDate: '',
        endDate: '',
        billingModel: 'prepaid',
        planCode: '',
        contractValueInrPaise: '',
        creditAllowance: '',
        renewalTerms: '',
        externalReference: '',
      });
      setShowCreateContractForm(false);
      await fetchContracts(selectedOrgId);
    } catch (err: any) {
      setContractsError(err.response?.data?.message || 'Failed to create contract');
    } finally {
      setCreatingContract(false);
    }
  };

  const handleContractLifecycleAction = async (contractId: string, action: 'activate' | 'expire' | 'cancel', confirmMessage?: string) => {
    if (!selectedOrgId) return;
    if (confirmMessage && !confirm(confirmMessage)) return;
    setContractsError('');
    try {
      await axios.post(`${API_BASE_URL}/admin/organizations/${selectedOrgId}/contracts/${contractId}/${action}`, {}, authHeaders(token));
      await fetchContracts(selectedOrgId);
      await fetchDetail(selectedOrgId);
    } catch (err: any) {
      setContractsError(err.response?.data?.message || `Failed to ${action} contract`);
    }
  };

  const handleRecordPayment = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedOrgId) return;
    setManualPaymentsError('');
    const amountPaise = Math.round(Number(paymentForm.amountRupees) * 100);
    if (!amountPaise || amountPaise <= 0) {
      setManualPaymentsError('A positive payment amount is required.');
      return;
    }
    if (!paymentForm.paymentDate) {
      setManualPaymentsError('Payment date is required.');
      return;
    }
    setRecordingPayment(true);
    try {
      await axios.post(
        `${API_BASE_URL}/admin/organizations/${selectedOrgId}/manual-payments`,
        {
          method: paymentForm.method,
          amountPaise,
          referenceNote: paymentForm.referenceNote.trim() || undefined,
          paymentDate: paymentForm.paymentDate,
          contractId: paymentForm.contractId || undefined,
          notes: paymentForm.notes.trim() || undefined,
        },
        authHeaders(token)
      );
      setPaymentForm({ method: 'bank_transfer', amountRupees: '', referenceNote: '', paymentDate: '', contractId: '', notes: '' });
      setShowRecordPaymentForm(false);
      await fetchManualPayments(selectedOrgId);
    } catch (err: any) {
      setManualPaymentsError(err.response?.data?.message || 'Failed to record manual payment');
    } finally {
      setRecordingPayment(false);
    }
  };

  // The panel only renders detail and actions for the organization that is actually selected.
  const panelOrg = selectedOrg && selectedOrg.id === selectedOrgId ? selectedOrg : null;
  const selectedRow = organizations.find((org) => org.id === selectedOrgId);

  const totalPages = Math.max(1, Math.ceil(total / 10));
  const th = 'px-4 sm:px-6 py-3 text-left whitespace-nowrap';
  const td = 'px-4 sm:px-6 py-3 whitespace-nowrap text-sm';
  const subTh = 'px-4 py-2.5 text-left whitespace-nowrap';
  const subTd = 'px-4 py-2.5 whitespace-nowrap text-sm';
  const rowAction = 'btn px-3 py-1.5 text-xs';

  return (
    <AuthenticatedLayout>
      <main className="page-container py-8 space-y-6">
        <div className="page-header flex flex-col sm:flex-row sm:items-end sm:justify-between gap-4 mb-0">
          <div>
            <button onClick={() => navigate('/admin')} className="inline-flex items-center gap-1 text-sm text-mentor-text-secondary hover:text-mentor-text mb-2">
              <ArrowLeft size={14} />
              Admin Dashboard
            </button>
            <h1 className="page-title">Organizations</h1>
            <p className="page-subtitle">Provision institutes and employers, manage owners, contracts and manual payments.</p>
          </div>
          <button onClick={() => setShowCreateForm((v) => !v)} className={`btn ${showCreateForm ? 'btn-secondary' : 'btn-primary'} self-start sm:self-auto`}>
            {showCreateForm ? <X size={16} /> : <Plus size={16} />}
            {showCreateForm ? 'Cancel' : 'New Organization'}
          </button>
        </div>

        {showCreateForm && (
          <form onSubmit={handleCreate} className="card space-y-4">
            <h2 className="section-title">Create Institute or Employer Organization</h2>
            {createError && <ErrorAlert message={createError} />}
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div>
                <label htmlFor="org-name" className="label">Organization Name</label>
                <input
                  id="org-name"
                  type="text"
                  value={createForm.name}
                  onChange={(e) => setCreateForm((f) => ({ ...f, name: e.target.value }))}
                  className="input"
                  required
                />
              </div>
              <div>
                <label htmlFor="org-type" className="label">Type</label>
                <select
                  id="org-type"
                  value={createForm.type}
                  onChange={(e) => setCreateForm((f) => ({ ...f, type: e.target.value as OrgType }))}
                  className="input"
                >
                  <option value="institute">Institute</option>
                  <option value="company">Employer (Company)</option>
                </select>
              </div>
              <div>
                <label htmlFor="org-owner-email" className="label">Owner Email</label>
                <input
                  id="org-owner-email"
                  type="email"
                  value={createForm.ownerEmail}
                  onChange={(e) => setCreateForm((f) => ({ ...f, ownerEmail: e.target.value }))}
                  className="input"
                  required
                />
                <p className="helper-text mt-1">
                  If this email has no account yet, one is created and sent an activation link. If it already has an
                  account, that owner is linked and notified — their password is never touched.
                </p>
              </div>
              <div>
                <label htmlFor="org-owner-name" className="label">Owner Name (new accounts only)</label>
                <input
                  id="org-owner-name"
                  type="text"
                  value={createForm.ownerName}
                  onChange={(e) => setCreateForm((f) => ({ ...f, ownerName: e.target.value }))}
                  className="input"
                />
              </div>
            </div>
            <button type="submit" disabled={creating} className="btn btn-primary">
              {creating ? 'Creating...' : 'Create Organization'}
            </button>
          </form>
        )}

        <div className="flex flex-wrap gap-3 items-center">
          <div className="relative w-full sm:w-64">
            <Search size={16} className="absolute left-3 top-1/2 -translate-y-1/2 text-mentor-text-muted" aria-hidden />
            <input
              type="text"
              placeholder="Search by name..."
              aria-label="Search organizations by name"
              value={searchInput}
              onChange={(e) => setSearchInput(e.target.value)}
              className="input pl-9"
            />
          </div>
          <select
            value={typeFilter}
            aria-label="Filter by type"
            onChange={(e) => {
              setPage(1);
              setTypeFilter(e.target.value);
            }}
            className="input w-auto"
          >
            <option value="">All types</option>
            <option value="institute">Institute</option>
            <option value="company">Employer</option>
          </select>
          <select
            value={statusFilter}
            aria-label="Filter by status"
            onChange={(e) => {
              setPage(1);
              setStatusFilter(e.target.value);
            }}
            className="input w-auto"
          >
            <option value="">All statuses</option>
            <option value="active">Active</option>
            <option value="suspended">Suspended</option>
            <option value="archived">Archived</option>
          </select>
          <div className="text-sm text-mentor-text-muted sm:ml-auto">Total: {total}</div>
        </div>

        {error && <ErrorAlert message={error} />}

        {loading ? (
          <div className="card p-16 text-center">
            <Loader2 className="w-8 h-8 text-primary-600 animate-spin mx-auto mb-3" />
            <p className="text-mentor-text-muted text-sm">Loading organizations...</p>
          </div>
        ) : (
          <>
            <div className="card p-0 overflow-hidden">
              <div className="overflow-x-auto" tabIndex={0} role="region" aria-label="Organizations">
                <table className="min-w-full">
                  <thead>
                    <tr className="table-head border-b border-mentor-border dark:border-future-border">
                      <th className={th}>Name</th>
                      <th className={th}>Type</th>
                      <th className={th}>Status</th>
                      <th className={th}>Owner</th>
                      <th className={`${th} text-right`}>Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-mentor-border dark:divide-future-border">
                    {organizations.map((org) => (
                      <tr key={org.id} className={selectedOrgId === org.id ? 'bg-mentor-surface/70 dark:bg-future-elevated/60' : ''}>
                        <td className={`${td} font-medium text-mentor-text`}>{org.name}</td>
                        <td className={`${td} text-mentor-text-secondary`}>
                          <span className="inline-flex items-center gap-1.5">
                            {org.type === 'institute' ? <GraduationCap size={14} aria-hidden /> : <Briefcase size={14} aria-hidden />}
                            {org.type === 'institute' ? 'Institute' : 'Employer'}
                          </span>
                        </td>
                        <td className={td}>
                          <span className={`badge ${statusBadgeClass(org.status)} capitalize`}>{org.status}</span>
                        </td>
                        <td className={`${td} text-mentor-text-secondary`}>{org.owner.name || org.owner.email || org.owner.id}</td>
                        <td className={`${td} text-right`}>
                          <button onClick={() => setSelectedOrgId(org.id)} className={`${rowAction} btn-secondary`}>
                            <Settings2 size={14} />
                            Manage
                          </button>
                        </td>
                      </tr>
                    ))}
                    {organizations.length === 0 && (
                      <tr>
                        <td colSpan={5} className="px-6 py-10 text-center text-sm text-mentor-text-secondary">
                          No organizations found.
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>
            </div>

            <div className="flex justify-between items-center gap-3">
              <button onClick={() => setPage((p) => Math.max(1, p - 1))} disabled={page === 1} className="btn btn-secondary px-3 py-2">
                <ChevronLeft size={16} />
                Previous
              </button>
              <span className="text-sm text-mentor-text-muted">
                Page {page} of {totalPages}
              </span>
              <button onClick={() => setPage((p) => p + 1)} disabled={page >= totalPages} className="btn btn-secondary px-3 py-2">
                Next
                <ChevronRight size={16} />
              </button>
            </div>
          </>
        )}

        {/* Detail / management panel */}
        {selectedOrgId && (
          <section className="card space-y-5 border-primary-200 dark:border-future-violet/40" aria-label="Organization management">
            <div className="flex justify-between items-start gap-3">
              <h2 className="section-title text-lg">{panelOrg ? panelOrg.name : selectedRow?.name ?? 'Loading...'}</h2>
              <button onClick={() => setSelectedOrgId(null)} className="btn btn-secondary px-3 py-1.5 text-xs" aria-label="Close organization panel">
                <X size={14} />
                Close
              </button>
            </div>

            {actionError && <ErrorAlert message={actionError} />}

            {detailLoading ? (
              <div className="flex items-center gap-2 text-sm text-mentor-text-muted">
                <Loader2 size={16} className="animate-spin" />
                Loading details...
              </div>
            ) : !panelOrg ? null : (
              <div className="space-y-5">
                <dl className="grid grid-cols-1 md:grid-cols-2 gap-x-6 gap-y-3 text-sm">
                  <div>
                    <dt className="text-xs font-medium text-mentor-text-muted mb-0.5">Status</dt>
                    <dd>
                      <span className={`badge ${statusBadgeClass(panelOrg.status)} capitalize`}>{panelOrg.status}</span>
                    </dd>
                  </div>
                  <div>
                    <dt className="text-xs font-medium text-mentor-text-muted mb-0.5">Slug</dt>
                    <dd className="text-mentor-text font-mono text-xs break-all">{panelOrg.slug}</dd>
                  </div>
                  <div>
                    <dt className="text-xs font-medium text-mentor-text-muted mb-0.5">Owner</dt>
                    <dd className="text-mentor-text break-words">
                      {panelOrg.owner.name || '—'} ({panelOrg.owner.email || panelOrg.owner.id})
                    </dd>
                  </div>
                  <div>
                    <dt className="text-xs font-medium text-mentor-text-muted mb-0.5">Plan</dt>
                    <dd className="text-mentor-text">
                      {panelOrg.subscription
                        ? `${planDisplayName(panelOrg.subscription.planCode, { name: panelOrg.subscription.planName })} (${panelOrg.subscription.status})`
                        : 'None assigned'}
                    </dd>
                  </div>
                  <div className="md:col-span-2">
                    <dt className="text-xs font-medium text-mentor-text-muted mb-0.5">Owner invitation</dt>
                    <dd className="text-mentor-text">
                      {panelOrg.ownerInvitation
                        ? `${panelOrg.ownerInvitation.status} — expires ${new Date(panelOrg.ownerInvitation.expiresAt).toLocaleString()}`
                        : 'None'}
                    </dd>
                  </div>
                </dl>

                <div className="pt-4 border-t border-mentor-border dark:border-future-border space-y-3">
                  <h3 className="text-sm font-semibold text-mentor-text">Owner and access</h3>
                  <div className="flex flex-wrap gap-2">
                    <button onClick={handleResendInvite} disabled={actionBusy} className="btn btn-secondary px-3 py-2 text-sm">
                      <Send size={14} />
                      Resend Owner Invite
                    </button>
                    <button onClick={() => setShowChangeOwnerForm((v) => !v)} disabled={actionBusy} className="btn btn-secondary px-3 py-2 text-sm">
                      <UserCog size={14} />
                      Change Owner
                    </button>
                    {panelOrg.status === 'suspended' && (
                      <button onClick={handleReactivate} disabled={actionBusy} className="btn btn-secondary px-3 py-2 text-sm">
                        <PlayCircle size={14} />
                        Reactivate
                      </button>
                    )}
                  </div>

                  {showChangeOwnerForm && (
                    <form onSubmit={handleChangeOwner} className="flex flex-col sm:flex-row gap-2 sm:items-center">
                      <input
                        type="email"
                        placeholder="New owner email"
                        aria-label="New owner email"
                        value={changeOwnerEmail}
                        onChange={(e) => setChangeOwnerEmail(e.target.value)}
                        className="input flex-1"
                        required
                      />
                      <button type="submit" disabled={actionBusy} className="btn btn-primary">
                        Transfer
                      </button>
                    </form>
                  )}

                  <div className="rounded-xl border border-red-200 dark:border-future-error/30 p-3 sm:p-4">
                    <p className="text-xs font-semibold uppercase tracking-wide text-mentor-error mb-2">Restrictive actions</p>
                    <div className="flex flex-wrap gap-2">
                      <button onClick={handleRevokeInvite} disabled={actionBusy} className="btn btn-danger-outline px-3 py-2 text-sm">
                        <MailX size={14} />
                        Revoke Owner Invite
                      </button>
                      {panelOrg.status !== 'suspended' && (
                        <button
                          onClick={handleSuspend}
                          disabled={actionBusy || panelOrg.status === 'archived'}
                          className="btn btn-danger-outline px-3 py-2 text-sm"
                        >
                          <PauseCircle size={14} />
                          Suspend
                        </button>
                      )}
                    </div>
                  </div>
                </div>

                {/* Financial administration: Enterprise Contracts (PR-B2B-BILL-5) and Manual B2B Payments — organization-scoped, Super Admin only */}
                <div className="pt-4 border-t border-mentor-border dark:border-future-border space-y-5">
                  <p className="inline-flex items-center gap-2 text-xs font-semibold uppercase tracking-wide text-amber-800 dark:text-accent">
                    <Wallet size={14} aria-hidden />
                    Financial administration
                  </p>

                  {/* Interview credits (QA-BL-297): audited Super Admin adjustment through the existing admin endpoints. */}
                  <div className="space-y-2">
                    <div className="flex flex-wrap justify-between items-center gap-2">
                      <h3 className="text-sm font-semibold text-mentor-text">Interview Credits</h3>
                      {panelOrg.status !== 'archived' && (
                        <button
                          type="button"
                          onClick={() => setCreditDialogOpen(true)}
                          className="btn btn-financial px-3 py-1.5 text-xs"
                          aria-label={`Adjust credits for ${panelOrg.name}`}
                        >
                          <Coins size={14} aria-hidden />
                          Adjust credits
                        </button>
                      )}
                    </div>
                    <p className="helper-text">
                      {panelOrg.status === 'archived'
                        ? 'This organization is archived and read-only: its interview credits cannot be adjusted.'
                        : panelOrg.status === 'suspended'
                          ? 'This organization is suspended: it cannot use interview credits until it is reactivated. A Super Admin correction is still allowed, with a required reason, and is recorded in the ledger and the audit trail.'
                          : 'Add or remove organization interview credits with a required reason. Every adjustment is recorded in the ledger and the audit trail with your name.'}
                    </p>
                  </div>

                  {/* Enterprise Contracts */}
                  <div className="space-y-3">
                    <div className="flex flex-wrap justify-between items-center gap-2">
                      <h3 className="text-sm font-semibold text-mentor-text">Enterprise Contracts</h3>
                      <button onClick={() => setShowCreateContractForm((v) => !v)} className={`btn ${showCreateContractForm ? 'btn-secondary' : 'btn-financial'} px-3 py-1.5 text-xs`}>
                        {showCreateContractForm ? <X size={14} /> : <FileSignature size={14} />}
                        {showCreateContractForm ? 'Cancel' : 'New Contract'}
                      </button>
                    </div>

                    {contractsError && <ErrorAlert message={contractsError} />}

                    {showCreateContractForm && (
                      <form onSubmit={handleCreateContract} className="surface-muted p-4 space-y-3">
                        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                          <div>
                            <label htmlFor="contract-start" className="label">Start Date</label>
                            <input
                              id="contract-start"
                              type="date"
                              value={contractForm.startDate}
                              onChange={(e) => setContractForm((f) => ({ ...f, startDate: e.target.value }))}
                              className="input"
                              required
                            />
                          </div>
                          <div>
                            <label htmlFor="contract-end" className="label">End Date (optional)</label>
                            <input
                              id="contract-end"
                              type="date"
                              value={contractForm.endDate}
                              onChange={(e) => setContractForm((f) => ({ ...f, endDate: e.target.value }))}
                              className="input"
                            />
                          </div>
                          <div>
                            <label htmlFor="contract-billing" className="label">Billing Model</label>
                            <select
                              id="contract-billing"
                              value={contractForm.billingModel}
                              onChange={(e) => setContractForm((f) => ({ ...f, billingModel: e.target.value as any }))}
                              className="input"
                            >
                              <option value="prepaid">Prepaid</option>
                              <option value="monthly">Monthly</option>
                              <option value="annual">Annual</option>
                              <option value="custom">Custom</option>
                            </select>
                          </div>
                          <div>
                            <label htmlFor="contract-plan" className="label">Plan Code (optional)</label>
                            <input
                              id="contract-plan"
                              type="text"
                              value={contractForm.planCode}
                              onChange={(e) => setContractForm((f) => ({ ...f, planCode: e.target.value }))}
                              className="input"
                            />
                          </div>
                          <div>
                            <label htmlFor="contract-value" className="label">Contract Value (₹, optional)</label>
                            <input
                              id="contract-value"
                              type="number"
                              min="0"
                              step="0.01"
                              value={contractForm.contractValueInrPaise}
                              onChange={(e) => setContractForm((f) => ({ ...f, contractValueInrPaise: e.target.value }))}
                              className="input"
                            />
                          </div>
                          <div>
                            <label htmlFor="contract-credits" className="label">Credit Allowance (optional)</label>
                            <input
                              id="contract-credits"
                              type="number"
                              min="0"
                              value={contractForm.creditAllowance}
                              onChange={(e) => setContractForm((f) => ({ ...f, creditAllowance: e.target.value }))}
                              className="input"
                            />
                          </div>
                          <div className="md:col-span-2">
                            <label htmlFor="contract-renewal" className="label">Renewal Terms (optional)</label>
                            <input
                              id="contract-renewal"
                              type="text"
                              value={contractForm.renewalTerms}
                              onChange={(e) => setContractForm((f) => ({ ...f, renewalTerms: e.target.value }))}
                              className="input"
                            />
                          </div>
                          <div className="md:col-span-2">
                            <label htmlFor="contract-ref" className="label">External Reference (optional)</label>
                            <input
                              id="contract-ref"
                              type="text"
                              value={contractForm.externalReference}
                              onChange={(e) => setContractForm((f) => ({ ...f, externalReference: e.target.value }))}
                              className="input"
                            />
                          </div>
                        </div>
                        <button type="submit" disabled={creatingContract} className="btn btn-financial">
                          <FileSignature size={16} />
                          {creatingContract ? 'Creating...' : 'Create Contract (draft)'}
                        </button>
                      </form>
                    )}

                    {contractsLoading ? (
                      <div className="flex items-center gap-2 text-sm text-mentor-text-muted">
                        <Loader2 size={16} className="animate-spin" />
                        Loading contracts...
                      </div>
                    ) : contracts.length === 0 ? (
                      <p className="text-sm text-mentor-text-secondary">No contracts yet.</p>
                    ) : (
                      <div className="rounded-xl border border-mentor-border dark:border-future-border overflow-hidden">
                        <div className="overflow-x-auto" tabIndex={0} role="region" aria-label="Contracts">
                          <table className="min-w-full">
                            <thead>
                              <tr className="table-head border-b border-mentor-border dark:border-future-border">
                                <th className={subTh}>Code</th>
                                <th className={subTh}>Status</th>
                                <th className={subTh}>Billing</th>
                                <th className={subTh}>Value</th>
                                <th className={subTh}>Term</th>
                                <th className={`${subTh} text-right`}>Actions</th>
                              </tr>
                            </thead>
                            <tbody className="divide-y divide-mentor-border dark:divide-future-border">
                              {contracts.map((contract) => (
                                <tr key={contract.id}>
                                  <td className={`${subTd} text-mentor-text font-mono text-xs`}>{contract.contractCode}</td>
                                  <td className={subTd}>
                                    <span className={`badge ${contractStatusBadgeClass(contract.status)} capitalize`}>{contract.status}</span>
                                  </td>
                                  <td className={`${subTd} text-mentor-text-secondary capitalize`}>{contract.billingModel}</td>
                                  <td className={`${subTd} text-mentor-text tabular-nums`}>
                                    {contract.contractValueInrPaise ? `₹${(contract.contractValueInrPaise / 100).toFixed(2)}` : '—'}
                                  </td>
                                  <td className={`${subTd} text-mentor-text-secondary`}>
                                    {new Date(contract.startDate).toLocaleDateString()}
                                    {contract.endDate ? ` – ${new Date(contract.endDate).toLocaleDateString()}` : ''}
                                  </td>
                                  <td className={`${subTd} text-right`}>
                                    <div className="flex justify-end gap-2">
                                      {contract.status === 'draft' && (
                                        <button onClick={() => handleContractLifecycleAction(contract.id, 'activate')} className={`${rowAction} btn-financial`}>
                                          <CheckCircle2 size={14} />
                                          Activate
                                        </button>
                                      )}
                                      {contract.status === 'active' && (
                                        <>
                                          <button
                                            onClick={() => handleContractLifecycleAction(contract.id, 'expire', 'Mark this contract as expired?')}
                                            className={`${rowAction} btn-danger-outline`}
                                          >
                                            <CalendarX size={14} />
                                            Expire
                                          </button>
                                          <button
                                            onClick={() => handleContractLifecycleAction(contract.id, 'cancel', 'Cancel this contract?')}
                                            className={`${rowAction} btn-danger-outline`}
                                          >
                                            <XCircle size={14} />
                                            Cancel
                                          </button>
                                        </>
                                      )}
                                    </div>
                                  </td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        </div>
                      </div>
                    )}
                  </div>

                  {/* Manual B2B Payments — reuses the existing backend recordManualPayment/listManualPayments APIs; never fabricates a payment success client-side. */}
                  <div className="space-y-3">
                    <div className="flex flex-wrap justify-between items-center gap-2">
                      <h3 className="text-sm font-semibold text-mentor-text">Manual B2B Payments</h3>
                      <button onClick={() => setShowRecordPaymentForm((v) => !v)} className={`btn ${showRecordPaymentForm ? 'btn-secondary' : 'btn-financial'} px-3 py-1.5 text-xs`}>
                        {showRecordPaymentForm ? <X size={14} /> : <IndianRupee size={14} />}
                        {showRecordPaymentForm ? 'Cancel' : 'Record Payment'}
                      </button>
                    </div>

                    {manualPaymentsError && <ErrorAlert message={manualPaymentsError} />}

                    {showRecordPaymentForm && (
                      <form onSubmit={handleRecordPayment} className="surface-muted p-4 space-y-3">
                        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                          <div>
                            <label htmlFor="payment-method" className="label">Method</label>
                            <select
                              id="payment-method"
                              value={paymentForm.method}
                              onChange={(e) => setPaymentForm((f) => ({ ...f, method: e.target.value as any }))}
                              className="input"
                            >
                              <option value="bank_transfer">Bank Transfer</option>
                              <option value="invoice">Invoice</option>
                              <option value="offline">Offline</option>
                              <option value="other">Other</option>
                            </select>
                          </div>
                          <div>
                            <label htmlFor="payment-amount" className="label">Amount (₹)</label>
                            <input
                              id="payment-amount"
                              type="number"
                              min="0"
                              step="0.01"
                              value={paymentForm.amountRupees}
                              onChange={(e) => setPaymentForm((f) => ({ ...f, amountRupees: e.target.value }))}
                              className="input"
                              required
                            />
                          </div>
                          <div>
                            <label htmlFor="payment-date" className="label">Payment Date</label>
                            <input
                              id="payment-date"
                              type="date"
                              value={paymentForm.paymentDate}
                              onChange={(e) => setPaymentForm((f) => ({ ...f, paymentDate: e.target.value }))}
                              className="input"
                              required
                            />
                          </div>
                          <div>
                            <label htmlFor="payment-contract" className="label">Contract (optional)</label>
                            <select
                              id="payment-contract"
                              value={paymentForm.contractId}
                              onChange={(e) => setPaymentForm((f) => ({ ...f, contractId: e.target.value }))}
                              className="input"
                            >
                              <option value="">None</option>
                              {contracts.map((c) => (
                                <option key={c.id} value={c.id}>
                                  {c.contractCode}
                                </option>
                              ))}
                            </select>
                          </div>
                          <div className="md:col-span-2">
                            <label htmlFor="payment-reference" className="label">Reference Note (optional)</label>
                            <input
                              id="payment-reference"
                              type="text"
                              value={paymentForm.referenceNote}
                              onChange={(e) => setPaymentForm((f) => ({ ...f, referenceNote: e.target.value }))}
                              className="input"
                            />
                          </div>
                          <div className="md:col-span-2">
                            <label htmlFor="payment-notes" className="label">Notes (optional)</label>
                            <input
                              id="payment-notes"
                              type="text"
                              value={paymentForm.notes}
                              onChange={(e) => setPaymentForm((f) => ({ ...f, notes: e.target.value }))}
                              className="input"
                            />
                          </div>
                        </div>
                        <button type="submit" disabled={recordingPayment} className="btn btn-financial">
                          <IndianRupee size={16} />
                          {recordingPayment ? 'Recording...' : 'Record Payment'}
                        </button>
                      </form>
                    )}

                    {manualPaymentsLoading ? (
                      <div className="flex items-center gap-2 text-sm text-mentor-text-muted">
                        <Loader2 size={16} className="animate-spin" />
                        Loading payments...
                      </div>
                    ) : manualPayments.length === 0 ? (
                      <p className="text-sm text-mentor-text-secondary">No manual payments recorded yet.</p>
                    ) : (
                      <div className="rounded-xl border border-mentor-border dark:border-future-border overflow-hidden">
                        <div className="overflow-x-auto" tabIndex={0} role="region" aria-label="Manual payments">
                          <table className="min-w-full">
                            <thead>
                              <tr className="table-head border-b border-mentor-border dark:border-future-border">
                                <th className={subTh}>Method</th>
                                <th className={subTh}>Amount</th>
                                <th className={subTh}>Reference</th>
                                <th className={subTh}>Date</th>
                              </tr>
                            </thead>
                            <tbody className="divide-y divide-mentor-border dark:divide-future-border">
                              {manualPayments.map((payment) => (
                                <tr key={payment.id}>
                                  <td className={`${subTd} text-mentor-text capitalize`}>{payment.method.replace('_', ' ')}</td>
                                  <td className={`${subTd} text-mentor-text font-semibold tabular-nums`}>
                                    {(payment.amountPaise / 100).toFixed(2)} {payment.currency}
                                  </td>
                                  <td className={`${subTd} text-mentor-text-secondary`}>{payment.referenceNote || '—'}</td>
                                  <td className={`${subTd} text-mentor-text-secondary`}>{new Date(payment.paymentDate).toLocaleDateString()}</td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        </div>
                      </div>
                    )}
                  </div>
                </div>
              </div>
            )}
          </section>
        )}
        {creditDialogOpen && panelOrg && panelOrg.status !== 'archived' && (
          <AdminCreditAdjustmentDialog
            target={{ kind: 'organization', id: panelOrg.id, name: panelOrg.name, detail: `${panelOrg.slug}, ${panelOrg.type}`, status: panelOrg.status }}
            token={token}
            onClose={() => setCreditDialogOpen(false)}
          />
        )}
      </main>
    </AuthenticatedLayout>
  );
};

const ErrorAlert: React.FC<{ message: string }> = ({ message }) => (
  <div className="alert alert-danger" role="alert">
    <AlertCircle size={16} className="mt-0.5 shrink-0" />
    <p>{message}</p>
  </div>
);

export default OrganizationsAdminPage;
