/**
 * PARTICIPANT SAFETY [10-11] and MULTI-CONTEXT [17-18] — pure schema
 * introspection, no mongoose connection needed (same convention as
 * models/__tests__/interview.model.virtuals.test.ts). Proves, rather than
 * assumes, that InstituteStudent/EmployerCandidate are structurally
 * incapable of granting staff permissions, and that a single user can hold
 * independent contexts across different organizations without conflict.
 */

import InstituteStudent from '../InstituteStudent.model';
import EmployerCandidate from '../EmployerCandidate.model';

describe('InstituteStudent — participant safety [10]', () => {
  it('has no `role` field — a student record can never be read as an organization-scoped role anywhere', () => {
    expect(InstituteStudent.schema.path('role')).toBeUndefined();
  });

  it('[17-18] userId is NOT globally unique — only a PARTIAL unique index scoped to {organizationId, userId} exists, so the same user can be linked to student records in two different organizations simultaneously', () => {
    const indexes = InstituteStudent.schema.indexes();
    const userLinkIndex = indexes.find(([fields]: any) => fields.organizationId === 1 && fields.userId === 1);
    expect(userLinkIndex).toBeDefined();
    const [, options] = userLinkIndex!;
    expect(options).toMatchObject({ unique: true });
    // Partial — only documents that actually HAVE a userId are constrained;
    // there is no bare `{ userId: 1 }` global-unique index anywhere.
    expect(options.partialFilterExpression).toEqual({ userId: { $exists: true } });
    const bareUserIdUniqueIndex = indexes.find(
      ([fields, opts]: any) => Object.keys(fields).length === 1 && fields.userId === 1 && opts?.unique
    );
    expect(bareUserIdUniqueIndex).toBeUndefined();
  });
});

describe('EmployerCandidate — participant safety [11]', () => {
  it('has no `role` field', () => {
    expect(EmployerCandidate.schema.path('role')).toBeUndefined();
  });

  it('has no `userId` field at all — candidates cannot currently log in as themselves anywhere in this codebase (a future capability, not part of this foundation)', () => {
    expect(EmployerCandidate.schema.path('userId')).toBeUndefined();
  });
});
