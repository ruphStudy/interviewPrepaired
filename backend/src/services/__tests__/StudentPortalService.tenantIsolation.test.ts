/**
 * PARTICIPANT SAFETY [12-13] and MULTI-CONTEXT [19] for the ONE existing
 * student self-service surface (studentPortal.routes.ts -> protect only,
 * StudentPortalController -> StudentPortalService). This is NOT an unguarded
 * gap: StudentPortalService.getActiveLinkedStudents resolves the caller's
 * authorized {organizationId, studentId} pairs from `req.user._id` alone,
 * then every lookup matches by exact pair — proven here rather than merely
 * asserted, since the master prompt explicitly asked to verify this before
 * concluding no `requireStudentAssignment` middleware gap exists. (No
 * equivalent surface exists for EmployerCandidate — see
 * models/__tests__/participantSafety.structural.test.ts [11].)
 */

jest.mock('../../models/InstituteStudent.model', () => ({
  __esModule: true,
  default: { find: jest.fn(), findOne: jest.fn() },
}));
jest.mock('../../models/InstituteStudentInterviewAssignment.model', () => ({
  __esModule: true,
  default: { find: jest.fn(), findOne: jest.fn() },
}));
jest.mock('../../models/InstituteInterviewTemplate.model', () => ({
  __esModule: true,
  default: { find: jest.fn().mockResolvedValue([]) },
}));
jest.mock('../../models/interview.model', () => ({
  __esModule: true,
  default: { findById: jest.fn() },
}));
jest.mock('../../models/Organization.model', () => ({
  __esModule: true,
  default: { find: jest.fn().mockResolvedValue([]), findById: jest.fn() },
}));
jest.mock('../InstituteStudentInterviewAssignmentService', () => ({
  __esModule: true,
  instituteStudentInterviewAssignmentService: { startAssignmentForStudent: jest.fn() },
}));
jest.mock('../InterviewService', () => ({
  __esModule: true,
  InterviewService: jest.fn().mockImplementation(() => ({
    getInterviewSession: jest.fn(),
    getInterviewReport: jest.fn(),
  })),
}));
jest.mock('../PlacementReadinessService', () => ({
  __esModule: true,
  placementReadinessService: { calculateStudentReadiness: jest.fn() },
}));

import InstituteStudent from '../../models/InstituteStudent.model';
import InstituteStudentInterviewAssignment from '../../models/InstituteStudentInterviewAssignment.model';
import { studentPortalService } from '../StudentPortalService';

const mockStudentFind = InstituteStudent.find as jest.Mock;
const mockAssignmentFindOne = InstituteStudentInterviewAssignment.findOne as jest.Mock;

function lean<T>(value: T) {
  return { lean: jest.fn().mockResolvedValue(value) };
}

const STUDENT_USER = '507f1f77bcf86cd799439011';
const OTHER_USER = '507f1f77bcf86cd799439022';
const ORG_A = '507f1f77bcf86cd799439033';
const ASSIGNMENT_ID = '507f1f77bcf86cd799439044';

describe('StudentPortalService.getAssignmentDetail — cross-tenant/cross-student safety', () => {
  beforeEach(() => jest.clearAllMocks());

  it('[12] 404s (never leaks) an assignment that belongs to a DIFFERENT student than any the caller is linked to', async () => {
    // Caller has one linked ACTIVE student in org A.
    mockStudentFind.mockReturnValue(
      lean([{ _id: 'studentA', organizationId: ORG_A, status: 'active' }])
    );
    // The assignment query (exact {organizationId, studentId} pair filter)
    // finds nothing, because the assignment actually belongs to a different
    // student — exactly what a real Mongo query would also return.
    mockAssignmentFindOne.mockReturnValue(lean(null));

    await expect(
      studentPortalService.getAssignmentDetail(STUDENT_USER, ASSIGNMENT_ID)
    ).rejects.toMatchObject({ statusCode: 404, message: 'Assignment not found' });

    // The pair filter passed to the query is derived ONLY from the
    // caller's own linked students — never from a client-supplied org/student id.
    expect(mockAssignmentFindOne).toHaveBeenCalledWith(
      expect.objectContaining({
        _id: ASSIGNMENT_ID,
        $or: [{ organizationId: ORG_A, studentId: 'studentA' }],
      })
    );
  });

  it('[13] 404s immediately (no query at all) when the caller has zero linked ACTIVE students — a pure B2C user with no institute context', async () => {
    mockStudentFind.mockReturnValue(lean([]));

    await expect(
      studentPortalService.getAssignmentDetail(OTHER_USER, ASSIGNMENT_ID)
    ).rejects.toMatchObject({ statusCode: 404, message: 'Assignment not found' });

    expect(mockAssignmentFindOne).not.toHaveBeenCalled();
  });

  it('[19] MULTI-CONTEXT: a B2C-only user (no InstituteStudent link anywhere) gets an empty dashboard, never an error — org-scoped machinery is simply inert for them', async () => {
    mockStudentFind.mockReturnValue(lean([]));

    const result = await studentPortalService.getDashboard(OTHER_USER);

    expect(result).toEqual({ dashboards: [] });
  });
});
