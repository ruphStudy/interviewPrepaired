import React from 'react';
import { Navigate } from 'react-router-dom';
import { useAuth } from '../contexts/AuthContext';

/**
 * QA-BL-025: sign-in and registration are for signed-out visitors. A signed-in
 * user who opens /login or /register goes to the same place a fresh sign-in
 * lands (/dashboard, which routes each account type onward). While the initial
 * session check is still running the page renders normally, so a stale token
 * never blocks signing in.
 */
const GuestRoute: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const { isAuthenticated, loading } = useAuth();
  if (isAuthenticated && !loading) return <Navigate to="/dashboard" replace />;
  return <>{children}</>;
};

export default GuestRoute;
