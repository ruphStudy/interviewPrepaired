/**
 * Test-only probes (QA-3 WS1): expose the real Auth and Organization context
 * values so tests can drive actions (login, logout, switch organization) and
 * read the resulting state from the screen.
 */
import { useAuth } from '../../contexts/AuthContext';
import { useOrganization } from '../../contexts/OrganizationContext';

export function AuthProbe({ onAuth }: { onAuth?: (value: ReturnType<typeof useAuth>) => void }) {
  const auth = useAuth();
  onAuth?.(auth);
  return (
    <div>
      <span data-testid="auth-user">{auth.user?.email ?? 'none'}</span>
      <span data-testid="auth-token">{auth.token ?? 'none'}</span>
      <span data-testid="auth-loading">{String(auth.loading)}</span>
      <span data-testid="auth-error">{auth.authError ?? 'none'}</span>
      <span data-testid="auth-state">{auth.isAuthenticated ? 'signed-in' : 'signed-out'}</span>
      <span data-testid="auth-admin">{String(auth.isAdmin)}</span>
    </div>
  );
}

export function OrgProbe({ onOrg }: { onOrg?: (value: ReturnType<typeof useOrganization>) => void }) {
  const org = useOrganization();
  onOrg?.(org);
  return (
    <div>
      <span data-testid="org-active">{org.activeOrganizationId ?? 'personal'}</span>
      <span data-testid="org-role">{org.activeRole ?? 'none'}</span>
      <span data-testid="org-count">{String(org.organizations.length)}</span>
      <span data-testid="org-error">{org.error ?? 'none'}</span>
      <span data-testid="org-loading">{String(org.loading)}</span>
      <span data-testid="org-student">{String(org.hasStudentContext)}</span>
      <span data-testid="org-candidate">{String(org.hasCandidateContext)}</span>
      <span data-testid="org-permissions">{org.activePermissions.join(',')}</span>
    </div>
  );
}
