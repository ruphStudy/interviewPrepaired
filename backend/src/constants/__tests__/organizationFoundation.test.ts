/**
 * Foundation-architecture characterization tests — no mongoose connection
 * needed, these only inspect schema definitions and pure constants (same
 * "no real database" convention as models/__tests__/interview.model.
 * virtuals.test.ts). Categories: ORG TYPES [5-6], MEMBERSHIP [7-9],
 * LEGACY [27-28].
 */

import Organization from '../../models/Organization.model';
import OrganizationMember from '../../models/OrganizationMember.model';
import { OrganizationType } from '../organization';
import { OrganizationMemberRole } from '../organizationMember';
import {
  OrganizationPermission,
  ORGANIZATION_ROLE_PERMISSIONS,
  getOrganizationPermissionsForRole,
  hasOrganizationPermission,
} from '../organizationPermissions';

describe('OrganizationType [5]', () => {
  it('has exactly INSTITUTE and COMPANY — COMPANY IS the "Employer" concept, no separate EMPLOYER alias exists', () => {
    expect(Object.values(OrganizationType).sort()).toEqual(['company', 'institute']);
  });
});

describe('Organization.type field [6]', () => {
  it('is required with no schema default — every organization must choose a type intentionally at creation', () => {
    const path: any = Organization.schema.path('type');
    expect(path.isRequired).toBe(true);
    expect(path.defaultValue).toBeUndefined();
    expect(path.enumValues.sort()).toEqual(['company', 'institute']);
  });
});

describe('OrganizationMemberRole [7]', () => {
  it('has exactly the 5 existing roles — OWNER/ADMIN/TRAINER/RECRUITER/MEMBER — matching the master prompt\'s role list without adding a duplicate role system', () => {
    expect(Object.values(OrganizationMemberRole).sort()).toEqual(
      ['admin', 'member', 'owner', 'recruiter', 'trainer'].sort()
    );
  });
});

describe('OrganizationMember unique membership invariant [8]', () => {
  it('has a unique compound index on {organizationId, userId} — at most one membership row per user per org', () => {
    const indexes = OrganizationMember.schema.indexes();
    const membershipIndex = indexes.find(
      ([fields]: any) => fields.organizationId === 1 && fields.userId === 1
    );
    expect(membershipIndex).toBeDefined();
    expect(membershipIndex![1]).toMatchObject({ unique: true });
  });
});

describe('OrganizationMemberRole permission matrix [9]', () => {
  it('every role in the enum has an explicit matrix entry (no silently-unhandled role)', () => {
    for (const role of Object.values(OrganizationMemberRole)) {
      expect(ORGANIZATION_ROLE_PERMISSIONS[role]).toBeDefined();
    }
  });

  it('OWNER and ADMIN currently share every operational permission (owner protections live at the service layer, not this matrix)', () => {
    expect([...ORGANIZATION_ROLE_PERMISSIONS[OrganizationMemberRole.OWNER]].sort()).toEqual(
      [...ORGANIZATION_ROLE_PERMISSIONS[OrganizationMemberRole.ADMIN]].sort()
    );
  });

  it('TRAINER/RECRUITER/MEMBER are all strict subsets of the full permission set (least privilege)', () => {
    const all = Object.values(OrganizationPermission);
    for (const role of [OrganizationMemberRole.TRAINER, OrganizationMemberRole.RECRUITER, OrganizationMemberRole.MEMBER]) {
      const granted = ORGANIZATION_ROLE_PERMISSIONS[role];
      expect(granted.length).toBeLessThan(all.length);
      for (const permission of granted) {
        expect(all).toContain(permission);
      }
    }
  });

  it('MEMBER never has MEMBERS_MANAGE or ORGANIZATION_UPDATE (the generic lowest-privilege role cannot manage the org or its members)', () => {
    expect(hasOrganizationPermission(OrganizationMemberRole.MEMBER, OrganizationPermission.MEMBERS_MANAGE)).toBe(false);
    expect(hasOrganizationPermission(OrganizationMemberRole.MEMBER, OrganizationPermission.ORGANIZATION_UPDATE)).toBe(false);
  });
});

describe('Legacy/unrecognized role safety [27, 28]', () => {
  it('[27] getOrganizationPermissionsForRole returns [] (never throws) for a role value outside the enum — e.g. corrupted data written via a schema-bypassing insertOne', () => {
    const corrupted = 'legacy-staff-role' as OrganizationMemberRole;
    expect(() => getOrganizationPermissionsForRole(corrupted)).not.toThrow();
    expect(getOrganizationPermissionsForRole(corrupted)).toEqual([]);
  });

  it('[28] hasOrganizationPermission denies EVERY permission for an unrecognized role — fails closed, never grants', () => {
    const corrupted = 'some-future-removed-role' as OrganizationMemberRole;
    for (const permission of Object.values(OrganizationPermission)) {
      expect(hasOrganizationPermission(corrupted, permission)).toBe(false);
    }
  });

  it('[27] an empty-string or undefined-like role also denies cleanly rather than throwing', () => {
    expect(getOrganizationPermissionsForRole('' as OrganizationMemberRole)).toEqual([]);
    expect(getOrganizationPermissionsForRole(undefined as unknown as OrganizationMemberRole)).toEqual([]);
  });
});
