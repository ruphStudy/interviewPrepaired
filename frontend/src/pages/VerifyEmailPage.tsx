import React, { useEffect, useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import axios from 'axios';
import { CheckCircle2, AlertCircle, Loader2 } from 'lucide-react';
import { API_BASE_URL } from '../config/api.config';
import { useAuth } from '../contexts/AuthContext';
import AuthLayout, { authSubmitClass } from '../components/AuthLayout';

type VerifyState = 'verifying' | 'verified' | 'already_verified' | 'expired' | 'invalid' | 'error';

const VerifyEmailPage: React.FC = () => {
  const { token } = useParams<{ token: string }>();
  const navigate = useNavigate();
  const { isAuthenticated, refreshUser } = useAuth();
  const [state, setState] = useState<VerifyState>('verifying');

  useEffect(() => {
    let cancelled = false;

    const verify = async () => {
      if (!token) {
        setState('invalid');
        return;
      }
      try {
        const response = await axios.get(`${API_BASE_URL}/auth/verify-email/${token}`);
        if (cancelled) return;
        const status = response.data?.data?.status;
        setState(status === 'already_verified' ? 'already_verified' : 'verified');
      } catch (err: any) {
        if (cancelled) return;
        const code = err.response?.data?.code;
        if (code === 'EMAIL_VERIFICATION_EXPIRED') setState('expired');
        else if (code === 'EMAIL_VERIFICATION_INVALID') setState('invalid');
        else setState('error');
      }
    };

    verify();
    return () => {
      cancelled = true;
    };
  }, [token]);

  // QA-BL-144: refresh the signed-in user once BOTH the verification has
  // succeeded and the session check has settled. Reading `isAuthenticated`
  // inside the verify effect captured its first-render value (false while
  // the session was still being checked), so the user was never refreshed
  // and the "verify your email" banner stayed until a full reload.
  const refreshedAfterVerifyRef = useRef(false);
  useEffect(() => {
    if (refreshedAfterVerifyRef.current) return;
    if ((state === 'verified' || state === 'already_verified') && isAuthenticated) {
      refreshedAfterVerifyRef.current = true;
      void refreshUser();
    }
  }, [state, isAuthenticated, refreshUser]);

  const content: Record<VerifyState, { icon: React.ReactNode; title: string; body: string }> = {
    verifying: {
      icon: <Loader2 className="w-12 h-12 text-primary-600 dark:text-future-violet animate-spin" />,
      title: 'Verifying your email...',
      body: 'Please wait a moment.',
    },
    verified: {
      icon: <CheckCircle2 className="w-12 h-12 text-mentor-success" />,
      title: 'Email verified!',
      body: 'Your email has been verified successfully.',
    },
    already_verified: {
      icon: <CheckCircle2 className="w-12 h-12 text-mentor-success" />,
      title: 'Already verified',
      body: 'This email address is already verified.',
    },
    expired: {
      icon: <AlertCircle className="w-12 h-12 text-mentor-warning" />,
      title: 'Link expired',
      body: 'This verification link has expired. Sign in and request a new one from your account.',
    },
    invalid: {
      icon: <AlertCircle className="w-12 h-12 text-mentor-error" />,
      title: 'Invalid link',
      body: 'This verification link is invalid or has already been used.',
    },
    error: {
      icon: <AlertCircle className="w-12 h-12 text-mentor-error" />,
      title: 'Something went wrong',
      body: "We couldn't verify your email right now. Please try again shortly.",
    },
  };

  const current = content[state];

  return (
    <AuthLayout icon={current.icon} title={current.title} subtitle={current.body}>
      <div aria-live="polite">
        {isAuthenticated ? (
          <button type="button" onClick={() => navigate('/dashboard')} className={authSubmitClass}>
            Go to Dashboard
          </button>
        ) : (
          <Link to="/login" className={authSubmitClass}>
            Sign In
          </Link>
        )}
      </div>
    </AuthLayout>
  );
};

export default VerifyEmailPage;
