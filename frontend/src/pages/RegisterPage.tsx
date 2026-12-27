import React, { useEffect, useState } from 'react';
import { useNavigate, Link } from 'react-router-dom';
import axios from 'axios';
import { useAuth } from '../contexts/AuthContext';
import { API_BASE_URL } from '../config/api.config';
import AuthLayout, { authCheckboxClass, authInputClass, authLabelClass, authLinkClass, authSubmitClass } from '../components/AuthLayout';

const RegisterPage: React.FC = () => {
  const navigate = useNavigate();
  const { register } = useAuth();

  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);

  // PR-PRIVACY-4 — both required, unchecked by default; submit stays
  // disabled until both are checked. Links render only when a real
  // Terms/Privacy Policy URL is actually configured — never a broken/
  // placeholder link.
  const [acceptedTerms, setAcceptedTerms] = useState(false);
  const [acceptedPrivacyPolicy, setAcceptedPrivacyPolicy] = useState(false);
  const [policyConfig, setPolicyConfig] = useState<{ termsUrl: string | null; privacyPolicyUrl: string | null }>({
    termsUrl: null,
    privacyPolicyUrl: null,
  });

  useEffect(() => {
    axios
      .get(`${API_BASE_URL}/privacy/policy-config`)
      .then((response) => {
        const data = response.data?.data;
        if (data) setPolicyConfig({ termsUrl: data.termsUrl, privacyPolicyUrl: data.privacyPolicyUrl });
      })
      .catch(() => {
        // Non-fatal — the checkboxes still work with plain text if the config lookup fails.
      });
  }, []);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');

    // Validation
    if (password !== confirmPassword) {
      setError('Passwords do not match');
      return;
    }

    if (password.length < 8) {
      setError('Password must be at least 8 characters');
      return;
    }

    if (!acceptedTerms || !acceptedPrivacyPolicy) {
      setError('You must accept the Terms of Service and Privacy Policy to register');
      return;
    }

    setLoading(true);

    try {
      await register(name, email, password, acceptedTerms, acceptedPrivacyPolicy);
      navigate('/dashboard');
    } catch (err: any) {
      setError(err.message || 'Registration failed. Please try again.');
    } finally {
      setLoading(false);
    }
  };

  return (
    <AuthLayout title="Create your account" subtitle="Start practising for your next interview.">
      <form className="space-y-5" onSubmit={handleSubmit}>
        {error && (
          <div className="alert alert-danger" role="alert">
            <p className="m-0 font-medium">{error}</p>
          </div>
        )}

        <div>
          <label htmlFor="name" className={authLabelClass}>
            Full Name
          </label>
          <input
            id="name"
            name="name"
            type="text"
            required
            value={name}
            onChange={(e) => setName(e.target.value)}
            className={authInputClass}
            placeholder="Enter your full name"
          />
        </div>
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
        <div>
          <label htmlFor="password" className={authLabelClass}>
            Password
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
            placeholder="Create a password (min 8 characters)"
          />
        </div>
        <div>
          <label htmlFor="confirmPassword" className={authLabelClass}>
            Confirm Password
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
            placeholder="Confirm your password"
          />
        </div>

        <div className="space-y-3">
          <label className="flex items-start gap-2.5 text-sm text-mentor-text-secondary dark:text-future-secondary">
            <input
              type="checkbox"
              checked={acceptedTerms}
              onChange={(e) => setAcceptedTerms(e.target.checked)}
              className={authCheckboxClass}
            />
            <span>
              I agree to the{' '}
              {policyConfig.termsUrl ? (
                <a href={policyConfig.termsUrl} target="_blank" rel="noopener noreferrer" className={authLinkClass}>
                  Terms of Service
                </a>
              ) : (
                <span className="font-semibold text-mentor-text dark:text-future-text">Terms of Service</span>
              )}
            </span>
          </label>
          <label className="flex items-start gap-2.5 text-sm text-mentor-text-secondary dark:text-future-secondary">
            <input
              type="checkbox"
              checked={acceptedPrivacyPolicy}
              onChange={(e) => setAcceptedPrivacyPolicy(e.target.checked)}
              className={authCheckboxClass}
            />
            <span>
              I agree to the{' '}
              {policyConfig.privacyPolicyUrl ? (
                <a href={policyConfig.privacyPolicyUrl} target="_blank" rel="noopener noreferrer" className={authLinkClass}>
                  Privacy Policy
                </a>
              ) : (
                <span className="font-semibold text-mentor-text dark:text-future-text">Privacy Policy</span>
              )}
            </span>
          </label>
        </div>

        <button
          type="submit"
          disabled={loading || !acceptedTerms || !acceptedPrivacyPolicy}
          className={authSubmitClass}
        >
          {loading ? 'Creating account...' : 'Create account'}
        </button>

        <p className="m-0 text-center text-[15px] text-mentor-text-secondary dark:text-future-secondary">
          Already have an account?{' '}
          <Link to="/login" className={authLinkClass}>
            Sign in
          </Link>
        </p>
      </form>
    </AuthLayout>
  );
};

export default RegisterPage;
