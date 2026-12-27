import React, { useEffect, useState } from 'react';
import { useNavigate, Link } from 'react-router-dom';
import { useAuth } from '../contexts/AuthContext';
import { consumeSessionExpiredMessage } from '../utils/authExpiry';
import AuthLayout, { authInputClass, authLabelClass, authLinkClass, authSubmitClass } from '../components/AuthLayout';

const LoginPage: React.FC = () => {
  const navigate = useNavigate();
  const { login } = useAuth();

  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    const message = consumeSessionExpiredMessage();
    if (message) setNotice(message);
  }, []);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setNotice('');
    setLoading(true);

    try {
      await login(email, password);
      navigate('/dashboard');
    } catch (err: any) {
      // The backend always returns a single generic "Invalid credentials"
      // message for unknown email, wrong password, and a temporarily
      // locked account alike — displayed exactly as received, never
      // embellished with account-specific detail.
      setError(err.message || 'Login failed. Please try again.');
    } finally {
      setLoading(false);
    }
  };

  return (
    <AuthLayout title="Welcome back" subtitle="Sign in to continue your practice.">
      <form className="space-y-5" onSubmit={handleSubmit}>
        {notice && (
          <div className="alert alert-warning" role="status">
            <p className="m-0 font-medium">{notice}</p>
          </div>
        )}
        {error && (
          <div className="alert alert-danger" role="alert">
            <p className="m-0 font-medium">{error}</p>
          </div>
        )}

        {/* Email */}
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

        {/* Password */}
        <div>
          <div className="flex items-center justify-between gap-3 mb-2">
            <label htmlFor="password" className={`${authLabelClass} mb-0`}>
              Password
            </label>
            <Link to="/forgot-password" className={`text-sm ${authLinkClass}`}>
              Forgot password?
            </Link>
          </div>
          <input
            id="password"
            name="password"
            type="password"
            autoComplete="current-password"
            required
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            className={authInputClass}
            placeholder="Enter your password"
          />
        </div>

        <button type="submit" disabled={loading} className={authSubmitClass}>
          {loading ? 'Signing in...' : 'Sign in'}
        </button>

        <p className="m-0 text-center text-[15px] text-mentor-text-secondary dark:text-future-secondary">
          Don't have an account?{' '}
          <Link to="/register" className={authLinkClass}>
            Sign up
          </Link>
        </p>
      </form>
    </AuthLayout>
  );
};

export default LoginPage;
