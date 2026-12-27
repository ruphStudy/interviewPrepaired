import { useEffect, useRef, useState } from 'react';
import { useOrganization } from '../contexts/OrganizationContext';

export interface RouteOrganizationState {
  /**
   * The active organization is not (yet) the one named in the URL. Data
   * effects must not fetch while this is true. Same meaning as the
   * `!organizationId || activeOrganizationId !== organizationId` check the
   * pages used before.
   */
  isSyncing: boolean;
  /**
   * Show the "Loading organization..." state: the organization context is
   * loading, or the switch to the URL organization has not finished yet.
   */
  isLoading: boolean;
  /**
   * The URL organization cannot be activated for this user (not a member,
   * removed, deleted, or no id in the URL). Pages show their
   * "Couldn't load organization" state; whatever organization happens to be
   * active must not be rendered under this URL.
   */
  isUnavailable: boolean;
}

/**
 * QA-BL-167: shared "make the URL organization the active one" logic for
 * organization-scoped pages (/organizations/:organizationId/...).
 *
 * Asks OrganizationContext to activate the URL organization whenever it is not
 * the active one. The context validates access with the backend
 * (GET /organizations/:id and /access), so this never bypasses permission
 * checks; it only remembers that the switch to THIS id failed, so the page can
 * leave the spinner and show its error state instead of waiting forever for an
 * activeOrganizationId that can never match.
 */
export function useRouteOrganization(organizationId: string | undefined): RouteOrganizationState {
  const { activeOrganizationId, loading: contextLoading, setActiveOrganization } = useOrganization();
  const [failedOrganizationId, setFailedOrganizationId] = useState<string | null>(null);
  const inFlightRef = useRef<string | null>(null);
  const mountedRef = useRef(true);

  const isSyncing = !organizationId || activeOrganizationId !== organizationId;
  const switchFailed = !!organizationId && failedOrganizationId === organizationId;

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    if (!organizationId || organizationId === activeOrganizationId) return;
    // A switch to this id is already running, or the backend already refused it.
    if (inFlightRef.current === organizationId || failedOrganizationId === organizationId) return;
    inFlightRef.current = organizationId;
    setActiveOrganization(organizationId).then((activated) => {
      if (inFlightRef.current === organizationId) inFlightRef.current = null;
      if (!mountedRef.current) return;
      setFailedOrganizationId((prev) => (activated ? (prev === organizationId ? null : prev) : organizationId));
    });
  }, [organizationId, activeOrganizationId, failedOrganizationId, setActiveOrganization]);

  const isUnavailable = !organizationId || (isSyncing && switchFailed);
  const isLoading = !!organizationId && (contextLoading || (isSyncing && !switchFailed));

  return { isSyncing, isLoading, isUnavailable };
}

export default useRouteOrganization;
