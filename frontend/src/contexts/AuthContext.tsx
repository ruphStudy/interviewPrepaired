import React, { createContext, useContext, useState, useEffect, ReactNode, useCallback, useRef } from 'react';
import axios from 'axios';
import { API_BASE_URL } from '../config/api.config';
import { getRateLimitMessage } from '../utils/rateLimit';
import { getApiErrorMessage } from '../utils/apiErrorMessage';
import { rememberSessionRejection } from '../utils/authExpiry';

interface User {
  id: string;
  name: string;
  email: string;
  role: 'user' | 'admin';
  avatar?: string;
  isVerified?: boolean;
  preferences?: {
    defaultInterviewType?: string;
    defaultDifficulty?: string;
    notifications?: boolean;
    theme?: 'light' | 'dark' | 'auto';
  };
  stats?: {
    totalInterviews: number;
    completedInterviews: number;
    averageScore: number;
  };
}

interface AuthContextType {
  user: User | null;
  token: string | null;
  loading: boolean;
  authError: string | null;
  login: (email: string, password: string) => Promise<void>;
  register: (name: string, email: string, password: string, acceptedTerms: boolean, acceptedPrivacyPolicy: boolean) => Promise<void>;
  /** Adopts an already-issued token+user (e.g. from owner-account activation, which returns its own login token) without a second network round trip — mirrors login/register's own state-setting exactly. */
  loginWithToken: (newToken: string, userData: User) => void;
  logout: () => Promise<void>;
  logoutAll: () => Promise<void>;
  refreshUser: () => Promise<void>;
  retryAuth: () => Promise<void>;
  isAuthenticated: boolean;
  isAdmin: boolean;
}

const AuthContext = createContext<AuthContextType | undefined>(undefined);

export const useAuth = () => {
  const context = useContext(AuthContext);
  if (!context) {
    throw new Error('useAuth must be used within an AuthProvider');
  }
  return context;
};

interface AuthProviderProps {
  children: ReactNode;
}

export const AuthProvider: React.FC<AuthProviderProps> = ({ children }) => {
  const [user, setUser] = useState<User | null>(null);
  const [token, setToken] = useState<string | null>(localStorage.getItem('authToken'));
  const [loading, setLoading] = useState(true);
  const [authError, setAuthError] = useState<string | null>(null);
  // BUG-001: a token whose user profile we ALREADY hold from the server's
  // own login/register response — re-fetching /auth/me for it is redundant
  // and toggling `loading` remounted every protected page right after login.
  const profileKnownForTokenRef = useRef<string | null>(null);
  // BUG-001: the in-flight bootstrap /auth/me request, so React StrictMode's
  // double-invoked mount effect reuses it instead of sending a second one.
  const profileRequestRef = useRef<{ token: string; promise: Promise<void> } | null>(null);
  // The session token as of RIGHT NOW, updated synchronously on every
  // login/register/logout/clear — unlike `token` state, which a pending
  // async callback only sees as it was when that callback was created. An
  // /auth/me response is applied only if it was for this token, so a stale
  // response (e.g. a 401 for a token that was replaced by a new login, or
  // the user of a previous account) can never clear or overwrite the newer
  // session.
  const currentTokenRef = useRef<string | null>(token);

  const applySessionToken = useCallback((next: string | null) => {
    currentTokenRef.current = next;
    setToken(next);
  }, []);

  const clearAuth = useCallback(() => {
    profileKnownForTokenRef.current = null;
    localStorage.removeItem('authToken');
    applySessionToken(null);
    setUser(null);
    setAuthError(null);
  }, [applySessionToken]);

  const fetchUserProfile = useCallback(async (activeToken: string) => {
    const isCurrentSession = () => currentTokenRef.current === activeToken;
    setAuthError(null);
    try {
      const response = await axios.get(`${API_BASE_URL}/auth/me`, {
        headers: {
          Authorization: `Bearer ${activeToken}`,
        },
      });

      // The session changed while this request was in flight — the
      // response describes a token we no longer hold, so ignore it.
      if (!isCurrentSession()) return;

      if (response.data.success) {
        setUser(response.data.data);
      } else {
        // A syntactically successful response that explicitly says auth is
        // invalid is safe to treat as an invalid session.
        clearAuth();
      }
    } catch (error: any) {
      if (!isCurrentSession()) return;
      const status = error?.response?.status;
      if (status === 401) {
        // Only a real authentication rejection should destroy the local
        // session. Network outages/5xx responses must not log users out.
        rememberSessionRejection(error);
        clearAuth();
      } else if (status === 429) {
        // QA-BL-020: rate limited — the connection is fine, so don't say it isn't.
        setAuthError(getRateLimitMessage(error) || 'Too many requests right now. Please wait a moment and try again.');
      } else {
        console.error('Error fetching user profile:', error);
        setAuthError('We could not verify your session right now. Check your connection and try again.');
      }
    } finally {
      // A newer session owns `loading` (login/register already settled it,
      // logout/clear resets it via the token effect).
      if (isCurrentSession()) setLoading(false);
    }
  }, [clearAuth]);

  // Fetch user profile on mount if token exists
  useEffect(() => {
    if (!token) {
      setLoading(false);
      return;
    }
    // Just issued by login/register: the server already authenticated it
    // and returned the same User document /auth/me would. Every later
    // request is still validated server-side (401 → session-expiry flow).
    if (profileKnownForTokenRef.current === token) {
      setLoading(false);
      return;
    }
    // Same token already being verified (StrictMode re-running this effect).
    if (profileRequestRef.current?.token === token) {
      return;
    }
    setLoading(true);
    const promise: Promise<void> = fetchUserProfile(token).finally(() => {
      if (profileRequestRef.current?.promise === promise) {
        profileRequestRef.current = null;
      }
    });
    profileRequestRef.current = { token, promise };
  }, [token, fetchUserProfile]);

  /**
   * Re-fetches the current user — used after email verification so the unverified banner disappears without a full reload.
   * Reads the session token as of NOW (QA-BL-144): a caller holding an older render's `refreshUser` still refreshes the live session.
   */
  const refreshUser = async () => {
    const activeToken = currentTokenRef.current;
    if (!activeToken) return;
    await fetchUserProfile(activeToken);
  };

  /** Explicit retry used by ProtectedRoute after a transient auth/bootstrap failure. */
  const retryAuth = async () => {
    if (!token) return;
    setLoading(true);
    await fetchUserProfile(token);
  };

  const login = async (email: string, password: string) => {
    try {
      const response = await axios.post(`${API_BASE_URL}/auth/login`, {
        email,
        password,
      });

      if (response.data.success) {
        const { token: newToken, user: userData } = response.data.data;
        profileKnownForTokenRef.current = newToken;
        applySessionToken(newToken);
        setUser(userData);
        setAuthError(null);
        localStorage.setItem('authToken', newToken);
      } else {
        throw new Error(response.data.message || 'Login failed');
      }
    } catch (error: any) {
      // QA-BL-143: a backend validation rejection shows its field reason, not the bare "Validation Error".
      const message = getApiErrorMessage(error, error.message || 'Login failed');
      const code = error.response?.data?.code;
      const wrapped = new Error(message) as Error & { code?: string };
      if (code) wrapped.code = code;
      throw wrapped;
    }
  };

  const register = async (
    name: string,
    email: string,
    password: string,
    acceptedTerms: boolean,
    acceptedPrivacyPolicy: boolean
  ) => {
    try {
      const response = await axios.post(`${API_BASE_URL}/auth/register`, {
        name,
        email,
        password,
        acceptedTerms,
        acceptedPrivacyPolicy,
      });

      if (response.data.success) {
        const { token: newToken, user: userData } = response.data.data;
        profileKnownForTokenRef.current = newToken;
        applySessionToken(newToken);
        setUser(userData);
        setAuthError(null);
        localStorage.setItem('authToken', newToken);
      } else {
        throw new Error(response.data.message || 'Registration failed');
      }
    } catch (error: any) {
      // QA-BL-143: a backend validation rejection shows its field reason, not the bare "Validation Error".
      const message = getApiErrorMessage(error, error.message || 'Registration failed');
      throw new Error(message);
    }
  };

  const loginWithToken = (newToken: string, userData: User) => {
    // QA-BL-148: the issuer already returned this token's user — like login/register, skip the redundant /auth/me.
    profileKnownForTokenRef.current = newToken;
    applySessionToken(newToken);
    setUser(userData);
    setAuthError(null);
    localStorage.setItem('authToken', newToken);
  };

  /** Revokes the session server-side FIRST (best-effort) — frontend local state is always cleared regardless of the API call's outcome. */
  const logout = async () => {
    const activeToken = token;
    profileKnownForTokenRef.current = null;
    setUser(null);
    applySessionToken(null);
    setAuthError(null);
    localStorage.removeItem('authToken');
    if (activeToken) {
      try {
        await axios.post(
          `${API_BASE_URL}/auth/logout`,
          {},
          { headers: { Authorization: `Bearer ${activeToken}` } }
        );
      } catch {
        // Local state is already cleared — a failed revoke call here is not user-visible.
      }
    }
  };

  /**
   * "Sign out of all devices" is a security action, so unlike ordinary
   * logout it must not pretend success if the server-side revocation failed.
   * Keep this device signed in and let the caller show the error so the user
   * can retry.
   */
  const logoutAll = async () => {
    const activeToken = token;
    if (!activeToken) {
      clearAuth();
      return;
    }

    await axios.post(
      `${API_BASE_URL}/auth/logout-all`,
      {},
      { headers: { Authorization: `Bearer ${activeToken}` } }
    );

    clearAuth();
  };

  const value: AuthContextType = {
    user,
    token,
    loading,
    authError,
    login,
    register,
    loginWithToken,
    logout,
    logoutAll,
    refreshUser,
    retryAuth,
    isAuthenticated: !!user && !!token,
    isAdmin: user?.role === 'admin',
  };

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
};