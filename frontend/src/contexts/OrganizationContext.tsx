import React, { createContext, useContext, useState, useEffect, useCallback, useRef, ReactNode } from 'react';
import { useAuth } from './AuthContext';
import organizationApi, {
  OrganizationDetail,
  OrganizationMemberRole,
  OrganizationPermission,
  OrganizationType,
} from '../api/organizationApi';
import studentPortalApi from '../api/studentPortalApi';
import candidatePortalApi from '../api/candidatePortalApi';

const ACTIVE_ORG_STORAGE_KEY = 'activeOrganizationId';

/**
 * Lightweight view model for the switcher/nav — deliberately narrower than
 * OrganizationSummary/OrganizationDetail since that's all a list entry needs.
 */
export interface OrganizationOption {
  id: string;
  name: string;
  slug: string;
  type: OrganizationType;
}

interface OrganizationContextType {
  /** Every organization the caller can access — owned, or an ACTIVE member of — as returned by GET /organizations. */
  organizations: OrganizationOption[];
  activeOrganizationId: string | null;
  activeOrganization: OrganizationDetail | null;
  /** The caller's own OrganizationMember id in the active organization — e.g. needed to self-scope trainer-only lookups. */
  activeMembershipId: string | null;
  activeRole: OrganizationMemberRole | null;
  activePermissions: OrganizationPermission[];
  /**
   * PARTICIPANT-level signal (section 1's third access dimension, alongside
   * GLOBAL and ORGANIZATION) — independent of `activeOrganization`/`activeRole`:
   * a Student relationship is never an OrganizationMember row, so it can't
   * be derived from org RBAC. True only when the caller has at least one
   * ACTIVE linked InstituteStudent record anywhere — reuses the exact same
   * `StudentPortalService.getActiveLinkedStudents` check the Student Dashboard
   * page itself already relies on (never a second, parallel access check).
   */
  hasStudentContext: boolean;
  /**
   * PARTICIPANT-level signal, same family as `hasStudentContext` — true
   * only when the caller has at least one ACTIVE EmployerCandidate record
   * (matched by email) anywhere. Reuses the exact same check the Candidate
   * Portal page itself relies on, never a second, parallel access check.
   */
  hasCandidateContext: boolean;
  loading: boolean;
  error: string | null;
  /**
   * Pass null to switch to Personal/B2C mode. Resolves true when the
   * organization is now active, false when the caller cannot access it. On
   * failure the last valid active (or remembered) organization is kept; only
   * when that organization itself is the inaccessible one is it cleared
   * (Personal mode) with `error` saying why.
   */
  setActiveOrganization: (organizationId: string | null) => Promise<boolean>;
  /** Re-fetches the active organization's own detail/access (e.g. after an edit). */
  refreshActiveOrganization: () => Promise<void>;
  /** Re-fetches the accessible-organizations list (e.g. after creating one or accepting an invitation). */
  refreshOrganizations: () => Promise<void>;
  hasPermission: (permission: OrganizationPermission) => boolean;
}

const OrganizationContext = createContext<OrganizationContextType | undefined>(undefined);

export const useOrganization = () => {
  const context = useContext(OrganizationContext);
  if (!context) {
    throw new Error('useOrganization must be used within an OrganizationProvider');
  }
  return context;
};

interface OrganizationProviderProps {
  children: ReactNode;
}

/**
 * Multi-tenant organization context (UI-02) — tracks which organization
 * (if any) is "active" for the current session, and that organization's
 * ORG-LOCAL role/permissions. Deliberately never derives permissions from
 * the global `useAuth().user.role` — that field is the platform role
 * ('user'|'admin'), unrelated to organization RBAC. The backend remains
 * the sole authority regardless of what this context reports; it exists
 * only to drive UI affordances (nav visibility, disabled buttons).
 *
 * `organizations` comes ENTIRELY from `GET /organizations`, which now
 * returns every organization the caller can access (owned OR an ACTIVE
 * member of) — there is no client-side cache/workaround for organizations
 * joined via invitation; `refreshOrganizations()` after an accept is
 * sufficient since the backend itself reflects the new membership.
 */
export const OrganizationProvider: React.FC<OrganizationProviderProps> = ({ children }) => {
  const { isAuthenticated, loading: authLoading } = useAuth();
  const [organizations, setOrganizations] = useState<OrganizationOption[]>([]);
  const [activeOrganizationId, setActiveOrganizationId] = useState<string | null>(null);
  const [activeOrganization, setActiveOrganizationDetail] = useState<OrganizationDetail | null>(null);
  const [activeMembershipId, setActiveMembershipId] = useState<string | null>(null);
  const [activeRole, setActiveRole] = useState<OrganizationMemberRole | null>(null);
  const [activePermissions, setActivePermissions] = useState<OrganizationPermission[]>([]);
  const [hasStudentContext, setHasStudentContext] = useState(false);
  const [hasCandidateContext, setHasCandidateContext] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Mirrors activeOrganizationId synchronously, so a failed switch can tell whether it would replace a valid selection.
  const activeIdRef = useRef<string | null>(null);

  const clearActive = useCallback(() => {
    activeIdRef.current = null;
    setActiveOrganizationId(null);
    setActiveOrganizationDetail(null);
    setActiveMembershipId(null);
    setActiveRole(null);
    setActivePermissions([]);
    localStorage.removeItem(ACTIVE_ORG_STORAGE_KEY);
  }, []);

  const loadActiveOrganization = useCallback(async (organizationId: string): Promise<boolean> => {
    try {
      const [orgResponse, access] = await Promise.all([
        organizationApi.getOrganization(organizationId),
        organizationApi.getOrganizationAccess(organizationId),
      ]);
      setActiveOrganizationDetail(orgResponse.data.organization);
      setActiveMembershipId(access.membershipId);
      setActiveRole(access.role);
      setActivePermissions(access.permissions);
      activeIdRef.current = organizationId;
      setActiveOrganizationId(organizationId);
      localStorage.setItem(ACTIVE_ORG_STORAGE_KEY, organizationId);
      setError(null);
      return true;
    } catch (err: any) {
      // QA-5 (approved): a request for an organization the user cannot access (an unauthorized or stale
      // /organizations/:id URL, or a switcher entry that became inaccessible) must not replace the last
      // valid active organization. When another organization is active, or remembered and still being
      // restored at start-up, keep it (and its stored id) untouched: the route page shows its own
      // "Couldn't load organization" state for the inaccessible URL, and nothing of that organization is
      // ever loaded. The context-wide error is left alone so the kept organization's pages still render.
      const rememberedId = localStorage.getItem(ACTIVE_ORG_STORAGE_KEY);
      const keepsOtherOrganization =
        (activeIdRef.current !== null && activeIdRef.current !== organizationId) ||
        (rememberedId !== null && rememberedId !== organizationId);
      if (keepsOtherOrganization) return false;
      // The active/remembered organization itself is no longer accessible (removed, archived-and-restricted,
      // etc.) — fall back to Personal mode cleanly rather than leaving stale data.
      clearActive();
      setError(err.message || 'Failed to load organization');
      return false;
    }
  }, [clearActive]);

  const fetchAccessibleOrganizations = useCallback(async (): Promise<OrganizationOption[]> => {
    const response = await organizationApi.listMyOrganizations({ limit: 100 });
    return response.data.organizations.map((org) => ({ id: org.id, name: org.name, slug: org.slug, type: org.type }));
  }, []);

  /** Never throws — a non-student (or a transient failure) both correctly/safely resolve to no Student nav, never an error state that blocks the rest of the app shell from loading. */
  const refreshStudentContext = useCallback(async () => {
    try {
      const response = await studentPortalApi.getDashboard();
      setHasStudentContext(response.data.dashboards.length > 0);
    } catch {
      setHasStudentContext(false);
    }
  }, []);

  /** Same never-throws contract as refreshStudentContext — a non-candidate (or a transient failure) resolves to no Candidate nav, never a blocking error. */
  const refreshCandidateContext = useCallback(async () => {
    try {
      const response = await candidatePortalApi.getDashboard();
      setHasCandidateContext(response.data.dashboards.length > 0);
    } catch {
      setHasCandidateContext(false);
    }
  }, []);

  const initialize = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [accessible] = await Promise.all([
        fetchAccessibleOrganizations(),
        refreshStudentContext(),
        refreshCandidateContext(),
      ]);
      setOrganizations(accessible);

      const storedId = localStorage.getItem(ACTIVE_ORG_STORAGE_KEY);
      const accessibleIds = new Set(accessible.map((o) => o.id));

      if (storedId && accessibleIds.has(storedId)) {
        await loadActiveOrganization(storedId);
      } else if (accessible.length > 0) {
        await loadActiveOrganization(accessible[0].id);
      } else {
        clearActive();
      }
    } catch (err: any) {
      setError(err.message || 'Failed to load organizations');
    } finally {
      setLoading(false);
    }
  }, [fetchAccessibleOrganizations, loadActiveOrganization, clearActive, refreshStudentContext, refreshCandidateContext]);

  useEffect(() => {
    if (isAuthenticated) {
      initialize();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isAuthenticated]);

  useEffect(() => {
    // QA-BL-145: while the auth bootstrap is still verifying a stored token,
    // isAuthenticated is false but nobody has signed out — clearing here would
    // delete the remembered activeOrganizationId before initialize() reads it.
    // The stored id is still validated against GET /organizations there.
    if (isAuthenticated || authLoading) return;
    // Logged out (or never logged in) — reset everything and never call
    // organization endpoints while unauthenticated.
    setOrganizations([]);
    clearActive();
    setHasStudentContext(false);
    setHasCandidateContext(false);
    setLoading(false);
    setError(null);
  }, [isAuthenticated, authLoading, clearActive]);

  const setActiveOrganization = useCallback(
    async (organizationId: string | null) => {
      if (organizationId === null) {
        clearActive();
        return true;
      }
      setLoading(true);
      const activated = await loadActiveOrganization(organizationId);
      setLoading(false);
      return activated;
    },
    [clearActive, loadActiveOrganization]
  );

  const refreshActiveOrganization = useCallback(async () => {
    if (!activeOrganizationId) return;
    await loadActiveOrganization(activeOrganizationId);
  }, [activeOrganizationId, loadActiveOrganization]);

  const refreshOrganizations = useCallback(async () => {
    try {
      const accessible = await fetchAccessibleOrganizations();
      setOrganizations(accessible);
    } catch (err: any) {
      setError(err.message || 'Failed to load organizations');
    }
  }, [fetchAccessibleOrganizations]);

  const hasPermission = useCallback(
    (permission: OrganizationPermission) => activePermissions.includes(permission),
    [activePermissions]
  );

  const value: OrganizationContextType = {
    organizations,
    activeOrganizationId,
    activeOrganization,
    activeMembershipId,
    activeRole,
    activePermissions,
    hasStudentContext,
    hasCandidateContext,
    loading,
    error,
    setActiveOrganization,
    refreshActiveOrganization,
    refreshOrganizations,
    hasPermission,
  };

  return <OrganizationContext.Provider value={value}>{children}</OrganizationContext.Provider>;
};
