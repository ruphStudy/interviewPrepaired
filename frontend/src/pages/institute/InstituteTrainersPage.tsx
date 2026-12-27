import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useParams, useNavigate } from 'react-router-dom';
import AuthenticatedLayout from '../../components/AuthenticatedLayout';
import Modal from '../../components/Modal';
import { useOrganization } from '../../contexts/OrganizationContext';
import { useRouteOrganization } from '../../hooks/useRouteOrganization';
import instituteApi, { Trainer, InstituteEntityStatus, TrainerInvitation } from '../../api/instituteApi';
import organizationApi from '../../api/organizationApi';
import { AlertCircle, Loader2, Search, ChevronLeft, ChevronRight, UserPlus, X, RotateCw, Ban } from 'lucide-react';
import { isOrganizationReadOnly } from '../../utils/organizationReadOnly';
import OrganizationReadOnlyNotice from '../../components/OrganizationReadOnlyNotice';

const PAGE_LIMIT = 20;

interface InviteTrainerModalProps {
  organizationId: string;
  onClose: () => void;
  onInvited: () => void;
}

const InviteTrainerModal: React.FC<InviteTrainerModalProps> = ({ organizationId, onClose, onInvited }) => {
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitting(true);
    setError(null);
    try {
      await instituteApi.inviteTrainer(organizationId, { name: name.trim() || undefined, email: email.trim() });
      onInvited();
      onClose();
    } catch (err: any) {
      setError(err.message || 'Failed to invite trainer');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Modal labelledBy="invite-trainer-title" onClose={onClose} dismissible={!submitting} className="card max-w-md w-full">
      <div className="flex items-center justify-between mb-4">
        <h2 id="invite-trainer-title" className="section-title text-lg">Invite Trainer</h2>
        <button onClick={onClose} className="text-mentor-text-muted hover:text-mentor-text" aria-label="Close">
          <X size={18} />
        </button>
      </div>
      <p className="text-sm text-mentor-text-secondary mb-4">
        We'll email an invitation. They join as a trainer once they accept it; if the email has no EnterSkill account yet, the
        invitation also lets them set a password.
      </p>
      <form onSubmit={handleSubmit} className="space-y-3">
        <div>
          <label htmlFor="f-institute-trainers-name" className="block text-xs font-medium text-mentor-text-muted mb-1">Name (optional)</label>
          <input id="f-institute-trainers-name" type="text" value={name} onChange={(e) => setName(e.target.value)} className="input w-full" maxLength={50} />
        </div>
        <div>
          <label htmlFor="f-institute-trainers-email" className="block text-xs font-medium text-mentor-text-muted mb-1">Email</label>
          <input
            id="f-institute-trainers-email"
            type="email"
            required
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            className="input w-full"
            maxLength={254}
          />
        </div>
        {error && <p className="text-sm text-mentor-error">{error}</p>}
        <div className="flex justify-end gap-2 pt-2">
          <button type="button" onClick={onClose} className="btn btn-secondary">
            Cancel
          </button>
          <button type="submit" disabled={submitting || !email.trim()} className="btn btn-primary">
            {submitting ? 'Sending...' : 'Send Invite'}
          </button>
        </div>
      </form>
    </Modal>
  );
};

const InstituteTrainersPage: React.FC = () => {
  const { organizationId } = useParams<{ organizationId: string }>();
  const navigate = useNavigate();
  const {
    activeOrganization,
    error: contextError,
    hasPermission,
  } = useOrganization();

  const [trainers, setTrainers] = useState<Trainer[]>([]);
  const [page, setPage] = useState(1);
  const [total, setTotal] = useState(0);
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<InstituteEntityStatus | ''>('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [showInviteModal, setShowInviteModal] = useState(false);
  const [pendingInvitations, setPendingInvitations] = useState<TrainerInvitation[]>([]);
  const [invitationsLoading, setInvitationsLoading] = useState(true);
  // Invitation Resend/Revoke failures are shown next to the invitations, not
  // through the list-load `error`, which would replace the trainer table (QA-BL-173).
  const [invitationActionError, setInvitationActionError] = useState<string | null>(null);
  // QA-BL-291/294: an archived or suspended institute is read-only (the backend refuses invite/resend/revoke with 409), so its
  // invitation actions are not offered. The invitation list itself needs members:manage (QA-BL-038), which the
  // backend also refuses with 409 for a read-only institute, so it is not requested either; trainers stay listed.
  const isReadOnly = isOrganizationReadOnly(activeOrganization?.status);
  const canManage = hasPermission('members:manage') && !isReadOnly;

  const fetchPendingInvitations = useCallback(async () => {
    if (!organizationId) return;
    setInvitationsLoading(true);
    try {
      // No status filter — PENDING and EXPIRED both need to be shown here
      // (Expired: Resend; Pending: Resend/Revoke); ACCEPTED/REVOKED are
      // filtered out client-side since neither has any applicable action.
      const response = await instituteApi.listTrainerInvitations(organizationId, { page: 1, limit: 50 });
      setPendingInvitations(response.data.invitations.filter((inv) => inv.status === 'pending' || inv.status === 'expired'));
    } catch {
      // Non-fatal — the main trainer list is the primary surface.
    } finally {
      setInvitationsLoading(false);
    }
  }, [organizationId]);

  const handleRevokeInvitation = async (invitationId: string) => {
    if (!organizationId) return;
    setInvitationActionError(null);
    try {
      await organizationApi.revokeInvitation(organizationId, invitationId);
      fetchPendingInvitations();
    } catch (err: any) {
      setInvitationActionError(err.message || 'Failed to revoke invitation');
    }
  };

  const handleResendInvitation = async (email: string) => {
    if (!organizationId) return;
    setInvitationActionError(null);
    try {
      await instituteApi.resendTrainerInvitation(organizationId, email);
      fetchPendingInvitations();
    } catch (err: unknown) {
      setInvitationActionError((err instanceof Error && err.message) || 'Failed to resend invitation');
    }
  };

  // QA-BL-167: one shared rule for "is the URL organization active, loading or unavailable".
  const { isSyncing, isLoading: isOrganizationLoading, isUnavailable: isOrganizationUnavailable } = useRouteOrganization(organizationId);
  const canView = hasPermission('members:view');
  const totalPages = Math.max(1, Math.ceil(total / PAGE_LIMIT));

  // Search runs per keystroke; only the latest request may update the list (QA-BL-174).
  const trainersRequestId = useRef(0);

  const fetchTrainers = useCallback(async () => {
    if (!organizationId) return;
    const requestId = ++trainersRequestId.current;
    const isLatest = () => requestId === trainersRequestId.current;
    setLoading(true);
    setError(null);
    try {
      const response = await instituteApi.listTrainers(organizationId, {
        page,
        limit: PAGE_LIMIT,
        status: statusFilter || undefined,
        search: search || undefined,
      });
      if (!isLatest()) return;
      setTrainers(response.data.trainers);
      setTotal(response.data.pagination.total);
    } catch (err: any) {
      if (!isLatest()) return;
      setError(err.message || 'Failed to load trainers');
    } finally {
      if (isLatest()) setLoading(false);
    }
  }, [organizationId, page, statusFilter, search]);

  useEffect(() => {
    if (!isSyncing && activeOrganization?.type === 'institute') fetchTrainers();
  }, [isSyncing, activeOrganization, fetchTrainers]);

  useEffect(() => {
    if (!isSyncing && activeOrganization?.type === 'institute' && canManage) fetchPendingInvitations();
  }, [isSyncing, activeOrganization, canManage, fetchPendingInvitations]);

  const handleInvited = () => {
    fetchPendingInvitations();
    fetchTrainers();
  };

  const handleSearchSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    setPage(1);
    fetchTrainers();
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

  if (activeOrganization.type !== 'institute') {
    return (
      <AuthenticatedLayout>
        <main className="page-container py-8">
          <div className="card max-w-md mx-auto text-center">
            <AlertCircle className="w-12 h-12 text-mentor-warning mx-auto mb-4" />
            <h2 className="section-title text-lg mb-2">Not available</h2>
            <p className="text-sm text-mentor-text-secondary">Trainers are only available for institute organizations.</p>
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
            <p className="text-sm text-mentor-text-secondary">You don't have permission to view trainers.</p>
          </div>
        </main>
      </AuthenticatedLayout>
    );
  }

  return (
    <AuthenticatedLayout>
      <main className="page-container py-8">
        <div className="page-header flex items-start justify-between gap-4">
          <div>
            <h1 className="page-title">Trainers</h1>
            <p className="page-subtitle">
              Institute trainers for {activeOrganization.name}. Trainers join through an email invitation, whether or not they
              already have an EnterSkill account.
            </p>
          </div>
          {canManage && (
            <button onClick={() => setShowInviteModal(true)} className="btn btn-primary shrink-0">
              <UserPlus size={16} />
              Invite Trainer
            </button>
          )}
        </div>

        {/* QA-BL-362 (QA-5B): say why the write controls are missing (policy D6). */}
        <OrganizationReadOnlyNotice status={activeOrganization.status} detail="Trainers remain viewable, but inviting or managing trainers is disabled." />

        {canManage && !invitationsLoading && pendingInvitations.length > 0 && (
          <div className="card mb-4">
            <h2 className="text-sm font-semibold text-mentor-text mb-3">Invitations ({pendingInvitations.length})</h2>
            {invitationActionError && (
              <div className="alert alert-danger mb-3" role="alert">
                <AlertCircle size={16} className="mt-0.5 shrink-0" />
                <p>{invitationActionError}</p>
              </div>
            )}
            <div className="divide-y divide-mentor-border">
              {pendingInvitations.map((invitation) => (
                <div key={invitation.id} className="flex flex-wrap items-center justify-between gap-2 py-2.5">
                  <div className="min-w-0">
                    <div className="text-sm font-medium text-mentor-text flex flex-wrap items-center gap-2 break-all">
                      {invitation.email}
                      <span className={`badge ${invitation.status === 'expired' ? 'badge-neutral' : 'badge-warning'} capitalize`}>
                        {invitation.status}
                      </span>
                    </div>
                    <div className="text-xs text-mentor-text-muted">
                      {invitation.status === 'expired' ? 'Expired' : 'Expires'} {new Date(invitation.expiresAt).toLocaleDateString()}
                    </div>
                  </div>
                  <div className="flex items-center gap-2">
                    <button
                      onClick={() => handleResendInvitation(invitation.email)}
                      className="btn btn-secondary px-3 py-1.5 text-xs"
                      title="Resend"
                    >
                      <RotateCw size={13} />
                      Resend
                    </button>
                    {invitation.status === 'pending' && (
                      <button
                        onClick={() => handleRevokeInvitation(invitation.id)}
                        className="btn btn-secondary px-3 py-1.5 text-xs text-mentor-error"
                        title="Revoke"
                      >
                        <Ban size={13} />
                        Revoke
                      </button>
                    )}
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}

        {showInviteModal && organizationId && (
          <InviteTrainerModal organizationId={organizationId} onClose={() => setShowInviteModal(false)} onInvited={handleInvited} />
        )}

        <form onSubmit={handleSearchSubmit} className="flex flex-wrap items-center gap-3 mb-4">
          <div className="relative">
            <Search size={16} className="absolute left-3 top-1/2 -translate-y-1/2 text-mentor-text-muted" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search name or email"
              className="input pl-9 w-64"
            />
          </div>
          <select aria-label="Filter by status"
            value={statusFilter}
            onChange={(e) => {
              setStatusFilter(e.target.value as InstituteEntityStatus | '');
              setPage(1);
            }}
            className="input w-auto"
          >
            <option value="">All statuses</option>
            <option value="active">Active</option>
            <option value="inactive">Inactive</option>
          </select>
          <button type="submit" className="btn btn-secondary">
            Search
          </button>
        </form>

        <div className="card p-0 overflow-hidden">
          {loading ? (
            <div className="p-16 text-center">
              <Loader2 className="w-8 h-8 text-primary-600 animate-spin mx-auto mb-3" />
              <p className="text-mentor-text-muted text-sm">Loading trainers...</p>
            </div>
          ) : error ? (
            <div className="p-16 text-center">
              <AlertCircle className="w-12 h-12 text-mentor-error mx-auto mb-4" />
              <h3 className="section-title mb-1.5">Couldn't load trainers</h3>
              <p className="text-sm text-mentor-text-secondary mb-5">{error}</p>
              <button onClick={fetchTrainers} className="btn btn-primary">
                Try Again
              </button>
            </div>
          ) : trainers.length === 0 ? (
            <div className="p-16 text-center">
              <p className="text-sm text-mentor-text-secondary">No trainers match these filters.</p>
            </div>
          ) : (
            <div className="overflow-x-auto" tabIndex={0} role="region" aria-label="Trainers">
              <table className="min-w-full">
                <thead>
                  <tr className="table-head border-b border-mentor-border dark:border-future-border">
                    <th className="px-6 py-3 text-left text-xs font-semibold uppercase tracking-wide text-mentor-text-muted">
                      Trainer
                    </th>
                    <th className="px-6 py-3 text-left text-xs font-semibold uppercase tracking-wide text-mentor-text-muted">
                      Employee Code
                    </th>
                    <th className="px-6 py-3 text-left text-xs font-semibold uppercase tracking-wide text-mentor-text-muted">
                      Designation
                    </th>
                    <th className="px-6 py-3 text-left text-xs font-semibold uppercase tracking-wide text-mentor-text-muted">
                      Department
                    </th>
                    <th className="px-6 py-3 text-left text-xs font-semibold uppercase tracking-wide text-mentor-text-muted">
                      Specialization
                    </th>
                    <th className="px-6 py-3 text-left text-xs font-semibold uppercase tracking-wide text-mentor-text-muted">
                      Status
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-mentor-border">
                  {trainers.map((trainer) => (
                    <tr
                      key={trainer.membershipId}
                      className="cursor-pointer hover:bg-mentor-surface dark:hover:bg-future-elevated"
                      onClick={() => navigate(`/organizations/${organizationId}/institute/trainers/${trainer.membershipId}`)}
                    >
                      <td className="px-6 py-3">
                        <div className="text-sm font-medium text-mentor-text">{trainer.user?.name || 'Unknown user'}</div>
                        <div className="text-xs text-mentor-text-muted">{trainer.user?.email || '—'}</div>
                      </td>
                      <td className="px-6 py-3 text-sm text-mentor-text-secondary">{trainer.profile?.employeeCode || '—'}</td>
                      <td className="px-6 py-3 text-sm text-mentor-text-secondary">{trainer.profile?.designation || '—'}</td>
                      <td className="px-6 py-3 text-sm text-mentor-text-secondary">{trainer.profile?.department || '—'}</td>
                      <td className="px-6 py-3 text-sm text-mentor-text-secondary">
                        {trainer.profile?.specialization?.join(', ') || '—'}
                      </td>
                      <td className="px-6 py-3">
                        <span className={`badge ${trainer.status === 'active' ? 'badge-success' : 'badge-neutral'} capitalize`}>
                          {trainer.status}
                        </span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          {!loading && !error && total > 0 && (
            <div className="px-4 sm:px-6 py-4 border-t border-mentor-border flex items-center justify-between gap-4">
              <p className="text-xs text-mentor-text-muted">
                Page {page} of {totalPages} &middot; {total} total
              </p>
              <div className="flex items-center gap-2">
                <button
                  onClick={() => setPage((p) => Math.max(1, p - 1))}
                  disabled={page <= 1}
                  className="btn btn-secondary px-3 py-2"
                  aria-label="Previous page"
                >
                  <ChevronLeft size={16} />
                </button>
                <button
                  onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                  disabled={page >= totalPages}
                  className="btn btn-secondary px-3 py-2"
                  aria-label="Next page"
                >
                  <ChevronRight size={16} />
                </button>
              </div>
            </div>
          )}
        </div>
      </main>
    </AuthenticatedLayout>
  );
};

export default InstituteTrainersPage;
