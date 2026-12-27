import React, { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import axios from 'axios';
import { API_BASE_URL } from '../config/api.config';
import { getApiErrorMessage } from '../utils/apiErrorMessage';
import AuthLayout, { authInputClass, authLabelClass, authLinkClass, authSubmitClass } from '../components/AuthLayout';

const ResetPasswordPage: React.FC = () => {
  const { token } = useParams<{ token: string }>();
  const navigate = useNavigate();

  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const [success, setSuccess] = useState(false);
  const [wasFirstActivation, setWasFirstActivation] = useState(false);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');

    if (password.length < 8) {
      setError('Password must be at least 8 characters');
      return;
    }
    if (password !== confirmPassword) {
      setError('Passwords do not match');
      return;
    }
    if (!token) {
      setError('This reset link is invalid.');
      return;
    }

    setLoading(true);
    try {
      // Deliberately no auto-login here — the user completes a fresh,
      // explicit sign-in instead, whether this was a genuine password
      // reset or a brand-new account's first activation (same security
      // posture either way: every prior session is revoked server-side).
      const response = await axios.put(`${API_BASE_URL}/auth/reset-password/${token}`, { password });
      setWasFirstActivation(!!response.data?.data?.wasFirstActivation);
      setSuccess(true);
      setTimeout(() => navigate('/login'), 2500);
    } catch (err) {
      // QA-BL-143: a validation rejection (e.g. a password over 128 characters) shows its field reason.
      setError(getApiErrorMessage(err, 'This reset link is invalid or has expired. Please request a new one.'));
    } finally {
      setLoading(false);
    }
  };

  return (
    <AuthLayout
      title={success && wasFirstActivation ? 'Activate your account' : 'Reset your password'}
      subtitle={success && wasFirstActivation ? 'Set a password to finish setting up your account.' : 'Choose a new password for your account.'}
    >
      {success ? (
        <div className="alert alert-success" role="status">
          <p className="m-0 font-medium">
            {wasFirstActivation
              ? 'Your account is now active. Redirecting you to sign in...'
              : 'Your password has been reset successfully. Redirecting you to sign in...'}
          </p>
        </div>
      ) : (
        <form className="space-y-5" onSubmit={handleSubmit}>
            {error && (
              <div className="alert alert-danger" role="alert">
                <p className="m-0 font-medium">{error}</p>
              </div>
            )}

          <div>
            <label htmlFor="password" className={authLabelClass}>
              New Password
            </label>
            <input
              id="password"
              name="password"
              type="password"
              autoComplete="new-password"
              required
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              className={authInputClass}
              placeholder="At least 8 characters"
            />
          </div>

          <div>
            <label htmlFor="confirmPassword" className={authLabelClass}>
              Confirm New Password
            </label>
            <input
              id="confirmPassword"
              name="confirmPassword"
              type="password"
              autoComplete="new-password"
              required
              value={confirmPassword}
              onChange={(e) => setConfirmPassword(e.target.value)}
              className={authInputClass}
              placeholder="Re-enter your new password"
            />
          </div>

          <button type="submit" disabled={loading} className={authSubmitClass}>
            {loading ? 'Resetting...' : 'Reset Password'}
          </button>
        </form>
      )}

      <p className="mt-6 mb-0 text-center text-[15px]">
        <Link to="/login" className={authLinkClass}>
          Back to sign in
        </Link>
      </p>
    </AuthLayout>
  );
};

export default ResetPasswordPage;
