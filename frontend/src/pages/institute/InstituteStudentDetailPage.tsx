import React, { useCallback, useEffect, useState } from 'react';
import { useParams, useNavigate } from 'react-router-dom';
import AuthenticatedLayout from '../../components/AuthenticatedLayout';
import { useOrganization } from '../../contexts/OrganizationContext';
import { useRouteOrganization } from '../../hooks/useRouteOrganization';
import instituteApi, {
  InstituteStudent,
  InstituteCourse,
  InstituteBranch,
  InstituteBatch,
  StudentPayload,
  StudentLinkInvitation,
} from '../../api/instituteApi';
import { AlertCircle, Loader2, ArrowLeft, CheckCircle2, Link2, Unlink, Trash2, Mail } from 'lucide-react';
import { isOrganizationReadOnly } from '../../utils/organizationReadOnly';
import OrganizationReadOnlyNotice from '../../components/OrganizationReadOnlyNotice';

const InstituteStudentDetailPage: React.FC = () => {
  const { organizationId, studentId } = useParams<{ organizationId: string; studentId: string }>();
  const navigate = useNavigate();
  const {
    activeOrganization,
    error: contextError,
    hasPermission,
  } = useOrganization();

  const [student, setStudent] = useState<InstituteStudent | null>(null);
  const [courses, setCourses] = useState<InstituteCourse[]>([]);
  const [branches, setBranches] = useState<InstituteBranch[]>([]);
  const [batches, setBatches] = useState<InstituteBatch[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [form, setForm] = useState<StudentPayload>({});
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);

  const [linkUserId, setLinkUserId] = useState('');
  const [linkSubmitting, setLinkSubmitting] = useState(false);
  const [linkError, setLinkError] = useState<string | null>(null);

  // QA-6B consent flow: the latest link invitation for this record (null = never sent).
  const [linkInvitation, setLinkInvitation] = useState<StudentLinkInvitation | null>(null);
  const [invitationBusy, setInvitationBusy] = useState(false);
  const [invitationError, setInvitationError] = useState<string | null>(null);
  const [invitationNotice, setInvitationNotice] = useState<string | null>(null);

  // QA-BL-167: one shared rule for "is the URL organization active, loading or unavailable".
  const { isSyncing, isLoading: isOrganizationLoading, isUnavailable: isOrganizationUnavailable } = useRouteOrganization(organizationId);
  const canEdit = hasPermission('organization:update') && !isOrganizationReadOnly(activeOrganization?.status);
  // QA-BL-434: student records are for owner, admin and trainers (candidates:view) — a plain member gets 403.
  const canView = hasPermission('candidates:view');
  const selectedBatch = batches.find((b) => b.id === form.batchId);

  const applyStudent = (s: InstituteStudent) => {
    setStudent(s);
    setForm({
      firstName: s.firstName,
      lastName: s.lastName || '',
      email: s.email || '',
      phone: s.phone || '',
      enrollmentNumber: s.enrollmentNumber || '',
      graduationYear: s.graduationYear ?? null,
      batchId: s.batchId || '',
      courseId: s.courseId || '',
      branchId: s.branchId || '',
    });
  };

  const fetchAll = useCallback(async () => {
    if (!organizationId || !studentId) return;
    setLoading(true);
    setLoadError(null);
    try {
      const [studentResponse, coursesResponse, branchesResponse, batchesResponse] = await Promise.all([
        instituteApi.getStudent(organizationId, studentId),
        instituteApi.listCourses(organizationId, { limit: 100 }),
        instituteApi.listBranches(organizationId, { limit: 100 }),
        instituteApi.listBatches(organizationId, { limit: 100 }),
      ]);
      applyStudent(studentResponse.data.student);
      setCourses(coursesResponse.data.courses);
      setBranches(branchesResponse.data.branches);
      setBatches(batchesResponse.data.batches);
    } catch (err: any) {
      setLoadError(err.message || 'Failed to load student');
    } finally {
      setLoading(false);
    }
  }, [organizationId, studentId]);

  useEffect(() => {
    if (!isSyncing && activeOrganization?.type === 'institute' && canView) fetchAll();
  }, [isSyncing, activeOrganization, canView, fetchAll]);

  const handleBatchChange = (batchId: string) => {
    const batch = batches.find((b) => b.id === batchId);
    setForm((f) => ({
      ...f,
      batchId,
      courseId: batch ? batch.courseId : f.courseId,
      branchId: batch ? batch.branchId || f.branchId : f.branchId,
    }));
  };

  const handleSave = async () => {
    if (!organizationId || !studentId) return;
    if (!form.firstName?.trim()) {
      setSaveError('First name is required');
      return;
    }
    setSaving(true);
    setSaveError(null);
    setSaved(false);
    try {
      const response = await instituteApi.updateStudent(organizationId, studentId, {
        ...form,
        lastName: form.lastName || null,
        email: form.email || null,
        phone: form.phone || null,
        enrollmentNumber: form.enrollmentNumber || null,
        graduationYear: form.graduationYear || null,
        batchId: form.batchId || null,
        courseId: form.courseId || null,
        branchId: form.branchId || null,
      });
      applyStudent(response.data.student);
      setSaved(true);
      setTimeout(() => setSaved(false), 3000);
    } catch (err: any) {
      setSaveError(err.message || 'Failed to update student');
    } finally {
      setSaving(false);
    }
  };

  const handleDeactivate = async () => {
    if (!organizationId || !studentId || !student) return;
    if (!window.confirm(`Deactivate ${student.firstName} ${student.lastName || ''}`.trim() + '?')) return;
    setSaveError(null);
    try {
      await instituteApi.deactivateStudent(organizationId, studentId);
      fetchAll();
    } catch (err: any) {
      setSaveError(err.message || 'Failed to deactivate student');
    }
  };

  const handleLink = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!organizationId || !studentId) return;
    setLinkSubmitting(true);
    setLinkError(null);
    try {
      const response = await instituteApi.linkStudentUser(organizationId, studentId, linkUserId.trim() || undefined);
      applyStudent(response.data.student);
      setLinkUserId('');
    } catch (err: any) {
      setLinkError(err.message || 'Failed to link user account');
    } finally {
      setLinkSubmitting(false);
    }
  };

  const fetchLinkInvitation = useCallback(async () => {
    if (!organizationId || !studentId) return;
    try {
      const response = await instituteApi.getStudentLinkInvitation(organizationId, studentId);
      setLinkInvitation(response.data.invitation);
    } catch {
      // Best-effort: the card still offers sending; the server reports any real problem on the action.
      setLinkInvitation(null);
    }
  }, [organizationId, studentId]);

  useEffect(() => {
    if (student && !student.accountLinked) fetchLinkInvitation();
  }, [student, fetchLinkInvitation]);

  const handleInvitationAction = async (action: 'send' | 'resend' | 'revoke') => {
    if (!organizationId || !studentId) return;
    if (action === 'revoke' && !window.confirm('Revoke this link invitation? The emailed link will stop working.')) return;
    setInvitationBusy(true);
    setInvitationError(null);
    setInvitationNotice(null);
    try {
      const response = await instituteApi.sendStudentLinkInvitation(organizationId, studentId, action);
      setLinkInvitation(response.data.invitation);
      setInvitationNotice(response.message || null);
    } catch (err) {
      setInvitationError((err as Error).message || 'Failed to update the link invitation');
    } finally {
      setInvitationBusy(false);
    }
  };

  const handleUnlink = async () => {
    if (!organizationId || !studentId) return;
    if (!window.confirm('Unlink this student from their user account?')) return;
    setLinkError(null);
    try {
      const response = await instituteApi.unlinkStudentUser(organizationId, studentId);
      applyStudent(response.data.student);
    } catch (err: any) {
      setLinkError(err.message || 'Failed to unlink user account');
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

  // Detail data is only fetched for institutes; without this branch a company
  // organization would show the loading state forever (QA-BL-172).
  if (activeOrganization.type !== 'institute') {
    return (
      <AuthenticatedLayout>
        <main className="page-container py-8">
          <div className="card max-w-md mx-auto text-center">
            <AlertCircle className="w-12 h-12 text-mentor-warning mx-auto mb-4" />
            <h2 className="section-title text-lg mb-2">Not available</h2>
            <p className="text-sm text-mentor-text-secondary">Students are only available for institute organizations.</p>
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
            <p className="text-sm text-mentor-text-secondary">You don't have permission to view student records.</p>
          </div>
        </main>
      </AuthenticatedLayout>
    );
  }

  return (
    <AuthenticatedLayout>
      <main className="page-container py-8 max-w-3xl">
        <button
          onClick={() => navigate(`/organizations/${organizationId}/institute/students`)}
          className="inline-flex items-center gap-1.5 text-sm text-mentor-text-secondary hover:text-mentor-text mb-4"
        >
          <ArrowLeft size={16} />
          Back to Students
        </button>

        {loading ? (
          <div className="card p-10 text-center">
            <Loader2 className="w-8 h-8 text-primary-600 animate-spin mx-auto mb-3" />
            <p className="text-mentor-text-muted text-sm">Loading student...</p>
          </div>
        ) : loadError || !student ? (
          <div className="card p-10 text-center">
            <AlertCircle className="w-12 h-12 text-mentor-error mx-auto mb-4" />
            <h3 className="section-title mb-1.5">Couldn't load student</h3>
            <p className="text-sm text-mentor-text-secondary mb-5">{loadError || 'Student not found'}</p>
            <button onClick={fetchAll} className="btn btn-primary">
              Try Again
            </button>
          </div>
        ) : (
          <>
            <div className="page-header flex items-center justify-between gap-4">
              <div>
                <h1 className="page-title">
                  {student.firstName} {student.lastName}
                </h1>
                <p className="page-subtitle">Student details for {activeOrganization.name}.</p>
              </div>
              <span className={`badge ${student.status === 'active' ? 'badge-success' : 'badge-neutral'} capitalize`}>
                {student.status}
              </span>
            </div>

            {/* QA-BL-362 (QA-5B): say why the write controls are missing (policy D6). */}
            <OrganizationReadOnlyNotice status={activeOrganization.status} detail="Student details remain viewable, but editing is disabled." />

            <div className="card mb-6">
              {saveError && (
                <div className="alert alert-danger mb-5" role="alert">
                  <AlertCircle size={16} className="mt-0.5 shrink-0" />
                  <p>{saveError}</p>
                </div>
              )}
              {saved && (
                <div className="flex items-start gap-2 bg-mentor-mint dark:bg-future-success/10 border border-emerald-200 dark:border-future-success/20 rounded-lg p-3 mb-5">
                  <CheckCircle2 size={16} className="text-mentor-success mt-0.5 shrink-0" />
                  <p className="text-sm text-mentor-success">Student saved.</p>
                </div>
              )}

              <div className="space-y-5">
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div>
                    <label htmlFor="f-institute-student-detail-first-name" className="label">First Name</label>
                    <input
                      id="f-institute-student-detail-first-name"
                      type="text"
                      value={form.firstName || ''}
                      onChange={(e) => setForm((f) => ({ ...f, firstName: e.target.value }))}
                      disabled={!canEdit}
                      className="input"
                      maxLength={100}
                    />
                  </div>
                  <div>
                    <label htmlFor="f-institute-student-detail-last-name" className="label">Last Name</label>
                    <input
                      id="f-institute-student-detail-last-name"
                      type="text"
                      value={form.lastName || ''}
                      onChange={(e) => setForm((f) => ({ ...f, lastName: e.target.value }))}
                      disabled={!canEdit}
                      className="input"
                      maxLength={100}
                    />
                  </div>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div>
                    <label htmlFor="f-institute-student-detail-email" className="label">Email</label>
                    <input
                      id="f-institute-student-detail-email"
                      type="email"
                      value={form.email || ''}
                      onChange={(e) => setForm((f) => ({ ...f, email: e.target.value }))}
                      disabled={!canEdit}
                      className="input"
                      maxLength={254}
                    />
                  </div>
                  <div>
                    <label htmlFor="f-institute-student-detail-phone" className="label">Phone</label>
                    <input
                      id="f-institute-student-detail-phone"
                      type="text"
                      value={form.phone || ''}
                      onChange={(e) => setForm((f) => ({ ...f, phone: e.target.value }))}
                      disabled={!canEdit}
                      className="input"
                      maxLength={30}
                    />
                  </div>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div>
                    <label htmlFor="f-institute-student-detail-enrollment-number" className="label">Enrollment Number</label>
                    <input
                      id="f-institute-student-detail-enrollment-number"
                      type="text"
                      value={form.enrollmentNumber || ''}
                      onChange={(e) => setForm((f) => ({ ...f, enrollmentNumber: e.target.value }))}
                      disabled={!canEdit}
                      className="input"
                      maxLength={100}
                    />
                  </div>
                  <div>
                    <label htmlFor="f-institute-student-detail-graduation-year" className="label">Graduation Year</label>
                    <input
                      id="f-institute-student-detail-graduation-year"
                      type="number"
                      value={form.graduationYear ?? ''}
                      onChange={(e) =>
                        setForm((f) => ({ ...f, graduationYear: e.target.value === '' ? null : Number(e.target.value) }))
                      }
                      disabled={!canEdit}
                      className="input"
                    />
                  </div>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                  <div>
                    <label htmlFor="f-institute-student-detail-batch" className="label">Batch</label>
                    <select
                      id="f-institute-student-detail-batch"
                      value={form.batchId || ''}
                      onChange={(e) => handleBatchChange(e.target.value)}
                      disabled={!canEdit}
                      className="input"
                    >
                      <option value="">No batch</option>
                      {batches.map((b) => (
                        <option key={b.id} value={b.id}>
                          {b.name}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label htmlFor="f-institute-student-detail-course" className="label">Course {selectedBatch ? '(set by batch)' : ''}</label>
                    <select
                      id="f-institute-student-detail-course"
                      value={form.courseId || ''}
                      onChange={(e) => setForm((f) => ({ ...f, courseId: e.target.value }))}
                      disabled={!canEdit || !!selectedBatch}
                      className="input"
                    >
                      <option value="">No course</option>
                      {courses.map((c) => (
                        <option key={c.id} value={c.id}>
                          {c.name}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label htmlFor="f-institute-student-detail-branch" className="label">Branch {selectedBatch?.branchId ? '(set by batch)' : ''}</label>
                    <select
                      id="f-institute-student-detail-branch"
                      value={form.branchId || ''}
                      onChange={(e) => setForm((f) => ({ ...f, branchId: e.target.value }))}
                      disabled={!canEdit || !!selectedBatch?.branchId}
                      className="input"
                    >
                      <option value="">No branch</option>
                      {branches.map((b) => (
                        <option key={b.id} value={b.id}>
                          {b.name}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>

                {canEdit && (
                  <div className="flex items-center gap-3 pt-2">
                    <button onClick={handleSave} disabled={saving} className="btn btn-primary">
                      {saving ? 'Saving...' : 'Save Changes'}
                    </button>
                    {student.status === 'active' && (
                      <button onClick={handleDeactivate} className="btn btn-secondary">
                        <Trash2 size={16} />
                        Deactivate Student
                      </button>
                    )}
                  </div>
                )}
              </div>
            </div>

            {/* Account linking */}
            <div className="card">
              <h2 className="section-title mb-4">User Account</h2>

              {linkError && (
                <div className="alert alert-danger mb-4" role="alert">
                  <AlertCircle size={16} className="mt-0.5 shrink-0" />
                  <p>{linkError}</p>
                </div>
              )}

              {student.accountLinked ? (
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="flex flex-wrap items-center gap-2 min-w-0">
                    <span className="badge badge-info">
                      <Link2 size={11} />
                      Linked
                    </span>
                    <span className="text-sm text-mentor-text-secondary">User ID: {student.userId}</span>
                  </div>
                  {canEdit && (
                    <button onClick={handleUnlink} className="btn btn-secondary">
                      <Unlink size={16} />
                      Unlink Account
                    </button>
                  )}
                </div>
              ) : canEdit ? (
                <form onSubmit={handleLink} className="space-y-3">
                  <p className="helper-text">
                    Link this student to an active account this institute created for them. Provide the account's User ID,
                    or leave blank to match by the student's email on file{student.email ? ` (${student.email})` : ''}. A
                    person's own EnterSkill account cannot be linked without their consent.
                  </p>
                  <div className="flex items-center gap-3">
                    <input
                      type="text"
                      value={linkUserId}
                      onChange={(e) => setLinkUserId(e.target.value)}
                      placeholder="User ID (optional if email matches)"
                      className="input flex-1"
                    />
                    <button type="submit" disabled={linkSubmitting} className="btn btn-primary shrink-0">
                      {linkSubmitting ? 'Linking...' : 'Link Account'}
                    </button>
                  </div>
                </form>
              ) : (
                <p className="text-sm text-mentor-text-secondary">Not linked to a user account.</p>
              )}

              {!student.accountLinked && (
                <div className="mt-5 pt-4 border-t border-mentor-border dark:border-future-border" data-testid="student-link-invitation">
                  <h3 className="text-sm font-semibold text-mentor-text mb-2 flex items-center gap-2">
                    <Mail size={14} />
                    Link invitation
                  </h3>
                  <p className="helper-text mb-3">
                    If this student already has their own EnterSkill account, send them a link invitation. It is emailed to
                    the student's address on file and links the account only after they sign in with that address and accept.
                  </p>

                  {invitationError && (
                    <div className="alert alert-danger mb-3" role="alert">
                      <AlertCircle size={16} className="mt-0.5 shrink-0" />
                      <p>{invitationError}</p>
                    </div>
                  )}
                  {invitationNotice && (
                    <div className="alert alert-success mb-3" role="status">
                      <CheckCircle2 size={16} className="mt-0.5 shrink-0" />
                      <p>{invitationNotice}</p>
                    </div>
                  )}

                  {linkInvitation ? (
                    <div className="flex flex-wrap items-center gap-2 mb-3 text-sm text-mentor-text-secondary">
                      <span
                        className={`badge ${
                          linkInvitation.status === 'pending'
                            ? 'badge-warning'
                            : linkInvitation.status === 'accepted'
                              ? 'badge-success'
                              : 'badge-neutral'
                        } capitalize`}
                      >
                        {linkInvitation.status}
                      </span>
                      <span>Sent to {linkInvitation.email}</span>
                      {linkInvitation.lastSentAt && <span>&middot; last sent {new Date(linkInvitation.lastSentAt).toLocaleDateString()}</span>}
                      {linkInvitation.status === 'pending' && (
                        <span>&middot; expires {new Date(linkInvitation.expiresAt).toLocaleDateString()}</span>
                      )}
                    </div>
                  ) : (
                    <p className="text-sm text-mentor-text-secondary mb-3">No link invitation has been sent.</p>
                  )}

                  {canEdit && (
                    <div className="flex flex-wrap gap-2">
                      {linkInvitation?.status === 'pending' ? (
                        <>
                          <button type="button" onClick={() => handleInvitationAction('resend')} disabled={invitationBusy} className="btn btn-secondary">
                            Resend Invitation
                          </button>
                          <button type="button" onClick={() => handleInvitationAction('revoke')} disabled={invitationBusy} className="btn btn-secondary">
                            Revoke Invitation
                          </button>
                        </>
                      ) : (
                        <button
                          type="button"
                          onClick={() => handleInvitationAction('send')}
                          disabled={invitationBusy || !student.email}
                          className="btn btn-primary"
                        >
                          {invitationBusy ? 'Sending...' : 'Send Link Invitation'}
                        </button>
                      )}
                    </div>
                  )}
                </div>
              )}
            </div>
          </>
        )}
      </main>
    </AuthenticatedLayout>
  );
};

export default InstituteStudentDetailPage;
