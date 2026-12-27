import React, { useState } from 'react';
import { Link } from 'react-router-dom';
import axios from 'axios';
import { API_BASE_URL } from '../config/api.config';
import { getApiErrorMessage } from '../utils/apiErrorMessage';
import AuthLayout, { authInputClass, authLabelClass, authLinkClass, authSubmitClass } from '../components/AuthLayout';

const GENERIC_MESSAGE = 'If an account exists for this email, password reset instructions have been sent.';

const ForgotPasswordPage: React.FC = () => {
  const [email, setEmail] = useState('');
  const [submitted, setSubmitted] = useState(false);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setLoading(true);
    try {
      await axios.post(`${API_BASE_URL}/auth/forgot-password`, { email });
      // Always show the same generic success — never reveal account existence.
      setSubmitted(true);
    } catch (err) {
      // Only a genuine request-level failure (network/validation) surfaces
      // an error; the backend itself never returns a 404 for "no account".
      // QA-BL-143: a validation rejection shows its field reason.
      setError(getApiErrorMessage(err, 'Something went wrong. Please try again.'));
    } finally {
      setLoading(false);
    }
  };

  return (
    <AuthLayout title="Forgot your password?" subtitle="Enter your email and we'll send you instructions to reset it.">
      {submitted ? (
        <div className="alert alert-success" role="status">
          <p className="m-0 font-medium">{GENERIC_MESSAGE}</p>
        </div>
      ) : (
        <form className="space-y-5" onSubmit={handleSubmit}>
            {error && (
              <div className="alert alert-danger" role="alert">
                <p className="m-0 font-medium">{error}</p>
              </div>
            )}

          <div>
            <label htmlFor="email" className={authLabelClass}>
              Email Address
            </label>
            <input
              id="email"
              name="email"
              type="email"
              autoComplete="email"
              required
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              className={authInputClass}
              placeholder="Enter your email"
            />
          </div>

          <button type="submit" disabled={loading} className={authSubmitClass}>
            {loading ? 'Sending...' : 'Send Reset Instructions'}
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

export default ForgotPasswordPage;
