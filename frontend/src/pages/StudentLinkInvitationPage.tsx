import React, { useCallback, useEffect, useState } from 'react';
import { useParams, Link } from 'react-router-dom';
import { useAuth } from '../contexts/AuthContext';
import instituteApi, { StudentLinkInvitationPreview } from '../api/instituteApi';
import { Link2, AlertCircle, Loader2, CheckCircle2 } from 'lucide-react';

/**
 * QA-6B consent flow: public page for an institute's student link invitation. The preview is public (institute
 * name, masked email, expiry only); accept and decline require a signed-in, verified account whose email equals
 * the invited email. The server is the only gate; this page just shows its messages and a recovery hint.
 */
const StudentLinkInvitationPage: React.FC = () => {
  const { token } = useParams<{ token: string }>();
  const { isAuthenticated, user, logout } = useAuth();

  const [preview, setPreview] = useState<StudentLinkInvitationPreview | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [outcome, setOutcome] = useState<'accepted' | 'declined' | null>(null);

  const fetchPreview = useCallback(async () => {
    if (!token) return;
    setLoading(true);
    setError(null);
    try {
      const response = await instituteApi.getStudentLinkInvitationPreview(token);
      setPreview(response.data);
    } catch (err) {
      setError((err as Error).message || 'This link invitation is invalid or no longer available');
    } finally {
      setLoading(false);
    }
  }, [token]);

  useEffect(() => {
    fetchPreview();
  }, [fetchPreview]);

  const respond = async (response: 'accept' | 'decline') => {
    if (!token) return;
    if (response === 'decline' && !window.confirm('Decline this invitation? Your account will not be linked.')) return;
    setBusy(true);
    setActionError(null);
    try {
      await instituteApi.respondToStudentLinkInvitation(token, response);
      setOutcome(response === 'accept' ? 'accepted' : 'declined');
    } catch (err) {
      setActionError((err as Error).message || `Failed to ${response} the invitation`);
    } finally {
      setBusy(false);
    }
  };

  const isWrongAccountError = !!actionError && /different email address/i.test(actionError);
  const isUnverifiedError = !!actionError && /verify your email/i.test(actionError);

  return (
    <div className="min-h-screen flex items-center justify-center bg-mentor-bg dark:bg-future-bg p-4">
      <div className="card max-w-md w-full text-center">
        {loading ? (
          <>
            <Loader2 className="w-9 h-9 text-primary-600 animate-spin mx-auto mb-4" />
            <p className="text-mentor-text-secondary text-sm font-medium">Loading invitation...</p>
          </>
        ) : outcome === 'accepted' ? (
          <>
            <CheckCircle2 className="w-12 h-12 text-mentor-success mx-auto mb-4" />
            <h2 className="section-title text-lg mb-2">Account linked</h2>
            <p className="text-sm text-mentor-text-secondary mb-6">
              Your account is now linked to {preview?.institute.name || 'your institute'}.
            </p>
            <Link to="/student" className="btn btn-primary">
              Go to Student Portal
            </Link>
          </>
        ) : outcome === 'declined' ? (
          <>
            <CheckCircle2 className="w-12 h-12 text-mentor-text-muted mx-auto mb-4" />
            <h2 className="section-title text-lg mb-2">Invitation declined</h2>
            <p className="text-sm text-mentor-text-secondary mb-6">Your account was not linked.</p>
            <Link to="/dashboard" className="btn btn-secondary">
              Go to Dashboard
            </Link>
          </>
        ) : error || !preview ? (
          <>
            <AlertCircle className="w-12 h-12 text-mentor-error mx-auto mb-4" />
            <h2 className="section-title text-lg mb-2">Invitation unavailable</h2>
            <p className="text-sm text-mentor-text-secondary mb-6" role="alert">
              {error || 'Invitation not found'}
            </p>
            <Link to="/dashboard" className="btn btn-primary">
              Go to Dashboard
            </Link>
          </>
        ) : (
          <>
            <div className="w-12 h-12 rounded-full bg-mentor-aqua flex items-center justify-center mx-auto mb-4">
              <Link2 size={22} className="text-primary-600" />
            </div>
            <h2 className="section-title text-lg mb-2">Link your account</h2>
            <p className="text-sm text-mentor-text-secondary mb-1">
              <strong className="text-mentor-text">{preview.institute.name}</strong> asks to link your EnterSkill account to
              your student record.
            </p>
            <p className="text-xs text-mentor-text-muted mb-6">
              Invited email: {preview.email} &middot; Expires {new Date(preview.expiresAt).toLocaleDateString()}
            </p>

            {actionError && (
              <div className="flex items-start gap-2 bg-red-50 dark:bg-future-error/10 border border-red-200 dark:border-future-error/20 rounded-lg p-3 mb-4 text-left" role="alert">
                <AlertCircle size={16} className="text-mentor-error mt-0.5 shrink-0" />
                <div>
                  <p className="text-sm text-mentor-error">{actionError}</p>
                  {isUnverifiedError && (
                    <p className="text-xs text-mentor-text-muted mt-1">
                      Verify your email address first, then come back to this link.
                    </p>
                  )}
                  {isWrongAccountError && (
                    <p className="text-xs text-mentor-text-muted mt-1">
                      {user?.email ? `You're signed in as ${user.email}. ` : ''}
                      <button type="button" onClick={() => logout()} className="text-primary-600 hover:underline">
                        Log out and switch account
                      </button>
                    </p>
                  )}
                </div>
              </div>
            )}

            {isAuthenticated ? (
              <div className="flex flex-col gap-2">
                <button onClick={() => respond('accept')} disabled={busy} className="btn btn-primary w-full justify-center">
                  {busy ? 'Working...' : 'Accept and Link Account'}
                </button>
                <button onClick={() => respond('decline')} disabled={busy} className="btn btn-secondary w-full justify-center">
                  Decline
                </button>
              </div>
            ) : (
              <p className="text-sm text-mentor-text-secondary">
                <Link to="/login" className="text-primary-600 underline underline-offset-2 hover:text-primary-700">
                  Log in
                </Link>{' '}
                with the invited email address, then return to this link to accept or decline.
              </p>
            )}
          </>
        )}
      </div>
    </div>
  );
};

export default StudentLinkInvitationPage;
