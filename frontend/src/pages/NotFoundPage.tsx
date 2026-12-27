import React from 'react';
import { Link } from 'react-router-dom';
import { ArrowLeft, Compass } from 'lucide-react';
import BrandMark from '../components/BrandMark';
import { useAuth } from '../contexts/AuthContext';

/** QA-BL-010: unknown URLs get a branded not-found page with a way back instead of a blank screen. */
const NotFoundPage: React.FC = () => {
  const { isAuthenticated } = useAuth();
  return (
    <div className="min-h-screen bg-mentor-bg dark:bg-future-bg flex flex-col items-center justify-center px-4 py-10">
      <Link to={isAuthenticated ? '/dashboard' : '/login'} className="mb-8 rounded-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-600 dark:focus-visible:ring-future-violet">
        <BrandMark size="lg" />
      </Link>
      <main className="card max-w-md w-full text-center" aria-labelledby="not-found-title">
        <span className="mx-auto mb-4 flex h-14 w-14 items-center justify-center rounded-full bg-primary-50 text-primary-600 dark:bg-future-cyan-soft dark:text-future-violet" aria-hidden="true">
          <Compass className="h-7 w-7" />
        </span>
        <p className="text-sm font-semibold text-mentor-text-muted dark:text-future-muted">Error 404</p>
        <h1 id="not-found-title" className="page-title mt-1">Page not found</h1>
        <p className="mt-2 text-sm text-mentor-text-secondary dark:text-future-secondary">
          The address may be mistyped, or the page may have moved.
        </p>
        <Link to={isAuthenticated ? '/dashboard' : '/login'} className="btn btn-primary mt-6 min-h-[44px] w-full sm:w-auto">
          <ArrowLeft className="h-4 w-4" aria-hidden="true" />
          {isAuthenticated ? 'Back to dashboard' : 'Go to sign in'}
        </Link>
      </main>
    </div>
  );
};

export default NotFoundPage;
