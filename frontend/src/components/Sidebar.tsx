import React, { useEffect, useState } from 'react';
import { Link, useLocation } from 'react-router-dom';
import employerApi from '../api/employerApi';
import {
  LayoutDashboard,
  MessageSquare,
  History,
  ShieldCheck,
  X,
  UserRound,
  CreditCard,
  Wallet,
  Settings as SettingsIcon,
  Building2,
  Users,
  GraduationCap,
  MapPin,
  BookOpen,
  Code2,
  Plug,
  Layers,
  Contact2,
  ClipboardList,
  ListChecks,
  Gauge,
  Briefcase,
  AtSign,
  Bell,
  Network,
} from 'lucide-react';
import { useAuth } from '../contexts/AuthContext';
import { useOrganization } from '../contexts/OrganizationContext';
import OrganizationSwitcher from './OrganizationSwitcher';
import BrandMark from './BrandMark';

interface SidebarProps {
  /** Called after a nav link is clicked — lets the mobile drawer close itself. */
  onNavigate?: () => void;
  /** When provided, renders a close button in the brand row (mobile drawer only). */
  onClose?: () => void;
}

const MAIN_NAV_ITEMS = [
  { to: '/dashboard', label: 'Dashboard', icon: LayoutDashboard },
  { to: '/setup', label: 'New Interview', icon: MessageSquare },
  { to: '/history', label: 'History', icon: History },
];

// PR-NAV-1 fix: this was previously "always visible to any authenticated
// user" — a real gap (a B2C user, or an Employer Recruiter with no Student
// relationship anywhere, saw a Student Portal section they had no access
// to). A Student relationship is independent of OrganizationContext/
// OrganizationMember RBAC (never an org membership), so it still can't be
// derived from activeOrganization/hasPermission() — it's gated on
// `hasStudentContext` instead (see OrganizationContext, which resolves it
// via the same StudentPortalService check the Student Dashboard page
// itself already relies on).
const STUDENT_NAV_ITEMS = [
  { to: '/student', label: 'Student Dashboard', icon: GraduationCap },
  { to: '/student/assignments', label: 'My Assignments', icon: ListChecks },
  { to: '/student/history', label: 'My History', icon: History },
  { to: '/student/readiness', label: 'Readiness', icon: Gauge },
];

// Same rationale/pattern as STUDENT_NAV_ITEMS above: a Candidate relationship
// (an EmployerCandidate row matched by email) is independent of
// OrganizationContext/OrganizationMember RBAC — never shown to a B2C user,
// Student, Recruiter, or any other unrelated authenticated user — gated on
// `hasCandidateContext` (see OrganizationContext).
const CANDIDATE_NAV_ITEMS = [{ to: '/candidate-portal', label: 'Candidate Portal', icon: ClipboardList }];

const ACCOUNT_NAV_ITEMS = [
  { to: '/profile', label: 'Profile', icon: UserRound },
  { to: '/account', label: 'Billing', icon: Wallet },
  { to: '/pricing', label: 'Pricing', icon: CreditCard },
  { to: '/billing/history', label: 'Billing History', icon: History },
  { to: '/settings', label: 'Settings', icon: SettingsIcon },
];

const getInitials = (name: string) =>
  name
    .split(' ')
    .map((n) => n[0])
    .join('')
    .toUpperCase()
    .substring(0, 2);

/**
 * Calm Mentor sidebar content: brand, primary nav, bottom user card. Used
 * both as the permanent desktop column (via AppShell) and inside the mobile
 * drawer (via AuthenticatedLayout) — it doesn't know or care which.
 */
const Sidebar: React.FC<SidebarProps> = ({ onNavigate, onClose }) => {
  const location = useLocation();
  const { user, isAdmin } = useAuth();
  const { activeOrganization, activeOrganizationId, activeRole, hasPermission, hasStudentContext, hasCandidateContext } = useOrganization();

  // Employer notification bell badge (24C) — in-app only, no delivery. A
  // lightweight unread-count fetch (limit=1) whenever a company org is
  // active; never blocks nav rendering if it fails.
  const [unreadNotificationCount, setUnreadNotificationCount] = useState(0);
  useEffect(() => {
    if (activeOrganization?.type !== 'company' || !activeOrganizationId || !hasPermission('organization:view')) {
      setUnreadNotificationCount(0);
      return;
    }
    let cancelled = false;
    employerApi
      .getEmployerCollaborationNotifications(activeOrganizationId, 1, 1, true)
      .then((response) => {
        if (!cancelled) setUnreadNotificationCount(response.data.unreadCount);
      })
      .catch(() => {
        if (!cancelled) setUnreadNotificationCount(0);
      });
    return () => {
      cancelled = true;
    };
  }, [activeOrganization?.type, activeOrganizationId, hasPermission]);

  // Exact match for '/student' only — it's a path PREFIX of every other
  // Student Portal route (assignments/history/readiness), so a plain
  // startsWith() would keep it highlighted on every one of those pages too.
  const isActive = (path: string) => (path === '/student' ? location.pathname === '/student' : location.pathname.startsWith(path));

  const orgNavItems = activeOrganization
    ? [
        { to: `/organizations/${activeOrganizationId}/dashboard`, label: 'Dashboard', icon: LayoutDashboard },
        { to: `/organizations/${activeOrganizationId}/profile`, label: 'Organization Profile', icon: Building2 },
        ...(hasPermission('members:view')
          ? [{ to: `/organizations/${activeOrganizationId}/members`, label: 'Members', icon: Users }]
          : []),
        { to: `/organizations/${activeOrganizationId}/settings`, label: 'Settings', icon: SettingsIcon },
      ]
    : [];

  const instituteNavItems =
    activeOrganization?.type === 'institute'
      ? [
          { to: `/organizations/${activeOrganizationId}/institute/profile`, label: 'Institute Profile', icon: GraduationCap },
          { to: `/organizations/${activeOrganizationId}/institute/branches`, label: 'Branches', icon: MapPin },
          { to: `/organizations/${activeOrganizationId}/institute/courses`, label: 'Courses', icon: BookOpen },
          { to: `/organizations/${activeOrganizationId}/institute/batches`, label: 'Batches', icon: Layers },
          // QA-BL-434: student records are for owner, admin and trainers (candidates:view) — not a plain member.
          ...(hasPermission('candidates:view')
            ? [{ to: `/organizations/${activeOrganizationId}/institute/students`, label: 'Students', icon: Users }]
            : []),
          ...(hasPermission('members:view')
            ? [{ to: `/organizations/${activeOrganizationId}/institute/trainers`, label: 'Trainers', icon: Contact2 }]
            : []),
          ...(hasPermission('question-sets:view')
            ? [
                {
                  to: `/organizations/${activeOrganizationId}/institute/templates`,
                  label: 'Interview Templates',
                  icon: ClipboardList,
                },
              ]
            : []),
          ...(hasPermission('interviews:view') && hasPermission('candidates:view')
            ? [
                {
                  to: `/organizations/${activeOrganizationId}/institute/interview-assignments`,
                  label: 'Interview Assignments',
                  icon: ListChecks,
                },
              ]
            : []),
          ...(hasPermission('analytics:view')
            ? [{ to: `/organizations/${activeOrganizationId}/institute/readiness`, label: 'Placement Readiness', icon: Gauge }]
            : []),
          ...(hasPermission('organization:view')
            ? [{ to: `/organizations/${activeOrganizationId}/institute/billing`, label: 'Billing & Credits', icon: Wallet }]
            : []),
        ]
      : [];

  // Only for an actual TRAINER membership in an institute — never for
  // owner/admin/recruiter/member, even if they hold interviews:view. This
  // mirrors the backend's own identity check (not just a permission check)
  // on every trainer-* endpoint.
  // Company-only — mirrors instituteNavItems but for the employer domain.
  const employerNavItems =
    activeOrganization?.type === 'company'
      ? [
          { to: `/organizations/${activeOrganizationId}/employer/profile`, label: 'Employer Profile', icon: Building2 },
          ...(hasPermission('organization:view')
            ? [
                { to: `/organizations/${activeOrganizationId}/employer/jobs`, label: 'Jobs', icon: Briefcase },
                // QA-BL-006: candidate screens need candidates:view — organization membership alone is not enough.
                ...(hasPermission('candidates:view')
                  ? [{ to: `/organizations/${activeOrganizationId}/employer/candidates`, label: 'Candidates', icon: Users }]
                  : []),
                ...(hasPermission('members:view')
                  ? [{ to: `/organizations/${activeOrganizationId}/employer/recruiters`, label: 'Recruiters', icon: Contact2 }]
                  : []),
                ...(hasPermission('candidates:view')
                  ? [{ to: `/organizations/${activeOrganizationId}/employer/talent-skills`, label: 'Talent Skills', icon: Network }]
                  : []),
                ...(hasPermission('analytics:view')
                  ? [
                      {
                        to: `/organizations/${activeOrganizationId}/employer/talent-intelligence`,
                        label: 'Talent Intelligence',
                        icon: LayoutDashboard,
                      },
                    ]
                  : []),
                // QA-BL-021: the knowledge-base list requires question-sets:view (a plain member gets 403).
                ...(hasPermission('question-sets:view')
                  ? [{ to: `/organizations/${activeOrganizationId}/employer/knowledge-base`, label: 'Knowledge Base', icon: BookOpen }]
                  : []),
                { to: `/organizations/${activeOrganizationId}/employer/coding-questions`, label: 'Coding Assessments', icon: Code2 },
                { to: `/organizations/${activeOrganizationId}/employer/integrations`, label: 'Integrations', icon: Plug },
                { to: `/organizations/${activeOrganizationId}/employer/mentions`, label: 'Mentions', icon: AtSign },
                {
                  to: `/organizations/${activeOrganizationId}/employer/notifications`,
                  label: 'Notifications',
                  icon: Bell,
                  badge: unreadNotificationCount,
                },
                { to: `/organizations/${activeOrganizationId}/employer/billing`, label: 'Billing & Subscription', icon: Wallet },
              ]
            : []),
        ]
      : [];

  const trainerNavItems =
    activeOrganization?.type === 'institute' && activeRole === 'trainer'
      ? [{ to: `/organizations/${activeOrganizationId}/trainer`, label: 'Trainer Dashboard', icon: Contact2 }]
      : [];

  const renderNavLink = ({ to, label, icon: Icon, badge }: (typeof MAIN_NAV_ITEMS)[number] & { badge?: number }) => {
    const active = isActive(to);
    return (
      <Link
        key={to}
        to={to}
        onClick={onNavigate}
        className={`flex items-center gap-3 h-11 px-3 rounded-lg text-sm transition-colors ${
          active
            ? 'bg-mentor-soft text-primary-600 font-semibold dark:bg-future-violet/10 dark:text-future-violet dark:border dark:border-future-violet/20'
            : 'text-mentor-text-secondary hover:bg-mentor-surface hover:text-primary-700 dark:text-slate-400 dark:hover:bg-future-elevated dark:hover:text-future-cyan'
        }`}
      >
        <Icon size={19} className={active ? 'dark:text-future-violet' : ''} />
        <span className="flex-1">{label}</span>
        {!!badge && badge > 0 && (
          <span className="badge badge-info text-[10px] px-1.5 py-0 leading-4 min-w-[18px] text-center">
            {badge > 99 ? '99+' : badge}
          </span>
        )}
      </Link>
    );
  };

  return (
    <div className="h-full flex flex-col bg-white dark:bg-future-sidebar">
      {/* Brand */}
      <div className="flex items-center gap-3 h-[72px] px-5 shrink-0 border-b border-mentor-border dark:border-future-border">
        <Link to="/dashboard" onClick={onNavigate} className="flex items-center gap-3 min-w-0 flex-1">
          <BrandMark size="md" />
        </Link>
        {onClose && (
          <button
            type="button"
            onClick={onClose}
            aria-label="Close menu"
            className="shrink-0 p-1.5 rounded-lg text-mentor-text-secondary hover:bg-mentor-surface hover:text-mentor-text dark:text-future-muted dark:hover:bg-future-elevated dark:hover:text-future-text"
          >
            <X size={20} />
          </button>
        )}
      </div>

      <OrganizationSwitcher onNavigate={onNavigate} />

      {/* Navigation */}
      <nav className="flex-1 min-h-0 overflow-y-auto px-3 py-3 space-y-1">
        {MAIN_NAV_ITEMS.map(renderNavLink)}

        {hasStudentContext && (
          <>
            <p className="px-3 pt-4 pb-1.5 text-[11px] font-semibold uppercase tracking-wide text-mentor-text-muted dark:text-future-muted">
              Student Portal
            </p>
            {STUDENT_NAV_ITEMS.map(renderNavLink)}
          </>
        )}

        {hasCandidateContext && (
          <>
            <p className="px-3 pt-4 pb-1.5 text-[11px] font-semibold uppercase tracking-wide text-mentor-text-muted dark:text-future-muted">
              Candidate Portal
            </p>
            {CANDIDATE_NAV_ITEMS.map(renderNavLink)}
          </>
        )}

        {orgNavItems.length > 0 && (
          <>
            <p className="px-3 pt-4 pb-1.5 text-[11px] font-semibold uppercase tracking-wide text-mentor-text-muted dark:text-future-muted">
              {activeOrganization!.name}
            </p>
            {orgNavItems.map(renderNavLink)}
          </>
        )}

        {instituteNavItems.length > 0 && (
          <>
            <p className="px-3 pt-4 pb-1.5 text-[11px] font-semibold uppercase tracking-wide text-mentor-text-muted dark:text-future-muted">
              Institute
            </p>
            {instituteNavItems.map(renderNavLink)}
          </>
        )}

        {employerNavItems.length > 0 && (
          <>
            <p className="px-3 pt-4 pb-1.5 text-[11px] font-semibold uppercase tracking-wide text-mentor-text-muted dark:text-future-muted">
              Employer
            </p>
            {employerNavItems.map(renderNavLink)}
          </>
        )}

        {trainerNavItems.length > 0 && (
          <>
            <p className="px-3 pt-4 pb-1.5 text-[11px] font-semibold uppercase tracking-wide text-mentor-text-muted dark:text-future-muted">
              Trainer Portal
            </p>
            {trainerNavItems.map(renderNavLink)}
          </>
        )}

        <p className="px-3 pt-4 pb-1.5 text-[11px] font-semibold uppercase tracking-wide text-mentor-text-muted dark:text-future-muted">
          Account
        </p>
        {ACCOUNT_NAV_ITEMS.map(renderNavLink)}

        {isAdmin && renderNavLink({ to: '/admin', label: 'Admin', icon: ShieldCheck })}
      </nav>

      {/* User card */}
      <div className="shrink-0 border-t border-mentor-border dark:border-future-border px-4 py-4">
        <div className="flex items-center gap-3">
          <div className="w-9 h-9 rounded-full bg-primary-600 dark:bg-gradient-to-br dark:from-future-violet dark:to-future-cyan text-white dark:text-future-bg flex items-center justify-center text-sm font-semibold shrink-0">
            {user ? getInitials(user.name) : 'U'}
          </div>
          <div className="min-w-0 leading-tight">
            <div className="text-sm font-medium text-mentor-text dark:text-future-text truncate">{user?.name}</div>
            <div className="text-xs text-mentor-text-muted dark:text-future-muted truncate">{isAdmin ? 'Admin' : 'User'}</div>
          </div>
        </div>
      </div>
    </div>
  );
};

export default Sidebar;
