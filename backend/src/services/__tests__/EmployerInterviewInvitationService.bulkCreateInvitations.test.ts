/**
 * PR-PEOPLE-2 §16 — bulkCreateInvitations loops the exact same, already-
 * tested `createInvitation` (spied here rather than re-mocked at the DB
 * layer, so this test proves the LOOP/aggregation logic in isolation from
 * createInvitation's own already-covered precondition checks). Category:
 * ASSESSMENT [38-42].
 */

import { employerInterviewInvitationService } from '../EmployerInterviewInvitationService';
import { ApiError } from '../../utils/ApiError';

describe('EmployerInterviewInvitationService.bulkCreateInvitations', () => {
  afterEach(() => jest.restoreAllMocks());

  it('[39] invites every application independently, reporting partial success when one fails', async () => {
    const spy = jest
      .spyOn(employerInterviewInvitationService, 'createInvitation')
      .mockResolvedValueOnce({ invitation: { id: 'inv1' }, token: 'tok1' })
      .mockRejectedValueOnce(new ApiError(409, 'Shortlist this candidate before creating an interview invitation'))
      .mockResolvedValueOnce({ invitation: { id: 'inv3' }, token: 'tok3' });

    const result = await employerInterviewInvitationService.bulkCreateInvitations(
      'org1',
      'owner' as any,
      'membership1',
      ['app1', 'app2', 'app3'],
      {}
    );

    expect(result.total).toBe(3);
    expect(result.invited).toBe(2);
    expect(result.failed).toBe(1);
    expect(result.results).toEqual([
      { applicationId: 'app1', status: 'invited', invitationId: 'inv1' },
      { applicationId: 'app2', status: 'failed', error: 'Shortlist this candidate before creating an interview invitation' },
      { applicationId: 'app3', status: 'invited', invitationId: 'inv3' },
    ]);
    expect(spy).toHaveBeenCalledTimes(3);
    expect(spy).toHaveBeenNthCalledWith(1, 'org1', 'owner', 'membership1', 'app1', {}, undefined);
  });

  it('[40] duplicate applicationIds in the request are deduped — processed and reported once', async () => {
    const spy = jest.spyOn(employerInterviewInvitationService, 'createInvitation').mockResolvedValue({ invitation: { id: 'inv1' }, token: 't' });

    const result = await employerInterviewInvitationService.bulkCreateInvitations('org1', 'owner' as any, 'membership1', ['app1', 'app1'], {});

    expect(result.total).toBe(1);
    expect(spy).toHaveBeenCalledTimes(1);
  });

  it('rejects an empty applicationIds array', async () => {
    await expect(
      employerInterviewInvitationService.bulkCreateInvitations('org1', 'owner' as any, 'membership1', [], {})
    ).rejects.toThrow('applicationIds must be a non-empty array');
  });

  it('enforces a max-row limit (200), mirroring InstituteStudentInterviewAssignmentService.assignInterview', async () => {
    const spy = jest.spyOn(employerInterviewInvitationService, 'createInvitation');
    const ids = Array.from({ length: 201 }, (_, i) => `app${i}`);

    await expect(employerInterviewInvitationService.bulkCreateInvitations('org1', 'owner' as any, 'membership1', ids, {})).rejects.toThrow(
      'cannot exceed 200'
    );
    expect(spy).not.toHaveBeenCalled();
  });

  it('[41] a cross-tenant applicationId (belonging to a different org) fails that row exactly like the single-create path — never a special bulk bypass', async () => {
    // createInvitation itself already tenant-scopes applicationId lookup
    // ({_id: applicationId, organizationId}); simulating its real 404 here
    // proves the bulk loop surfaces that per-row failure rather than
    // throwing for the whole batch or silently succeeding.
    jest.spyOn(employerInterviewInvitationService, 'createInvitation').mockRejectedValue(new ApiError(404, 'Application not found'));

    const result = await employerInterviewInvitationService.bulkCreateInvitations('org1', 'owner' as any, 'membership1', ['otherOrgApp'], {});

    expect(result.failed).toBe(1);
    expect(result.results[0].error).toBe('Application not found');
  });
});
