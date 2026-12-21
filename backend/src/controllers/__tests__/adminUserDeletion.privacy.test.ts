/**
 * Focused tests confirming BOTH the current admin UI's DELETE
 * /admin/users/:id (admin.controller.deleteUser) and the legacy
 * DELETE /users/:id (user.controller.deleteUser) route through the exact
 * SAME AccountDeletionService.requestDeletionByAdmin lifecycle — never a
 * raw User.findByIdAndDelete, never a second/weaker deletion
 * implementation that a support user could accidentally use to bypass
 * session revocation, PII anonymization, or financial-record retention.
 */

jest.mock('../../services/AccountDeletionService', () => ({
  __esModule: true,
  accountDeletionService: { requestDeletionByAdmin: jest.fn() },
}));

import { accountDeletionService } from '../../services/AccountDeletionService';
import { deleteUser as adminDeleteUser } from '../admin.controller';
import { deleteUser as legacyDeleteUser } from '../user.controller';

const mockRequestDeletionByAdmin = accountDeletionService.requestDeletionByAdmin as jest.Mock;

function flushMicrotasks() {
  return new Promise((resolve) => setImmediate(resolve));
}

function makeRes() {
  return { status: jest.fn().mockReturnThis(), json: jest.fn() } as any;
}

describe('admin.controller.deleteUser (DELETE /api/v1/admin/users/:id — current Admin UI)', () => {
  beforeEach(() => jest.clearAllMocks());

  it('delegates to accountDeletionService.requestDeletionByAdmin with the target id and the acting admin id, never touching User directly', async () => {
    mockRequestDeletionByAdmin.mockResolvedValue({ status: 'processing' });
    const req: any = { params: { id: 'target-user-id' }, user: { id: 'acting-admin-id' } };
    const res = makeRes();
    const next = jest.fn();

    adminDeleteUser(req, res, next);
    await flushMicrotasks();

    expect(mockRequestDeletionByAdmin).toHaveBeenCalledWith('target-user-id', 'acting-admin-id');
    expect(res.status).toHaveBeenCalledWith(202);
    expect(next).not.toHaveBeenCalled();
  });

  it('propagates a rejection (e.g. admin attempting to delete their own account) to next() rather than swallowing it', async () => {
    const selfDeleteError = Object.assign(new Error('Administrators cannot delete their own account'), { statusCode: 400 });
    mockRequestDeletionByAdmin.mockRejectedValue(selfDeleteError);
    const req: any = { params: { id: 'acting-admin-id' }, user: { id: 'acting-admin-id' } };
    const res = makeRes();
    const next = jest.fn();

    adminDeleteUser(req, res, next);
    await flushMicrotasks();

    expect(next).toHaveBeenCalledWith(selfDeleteError);
    expect(res.json).not.toHaveBeenCalled();
  });
});

describe('user.controller.deleteUser (legacy DELETE /api/v1/users/:id — admin-only)', () => {
  beforeEach(() => jest.clearAllMocks());

  it('is equally privacy-safe: delegates to the SAME accountDeletionService.requestDeletionByAdmin lifecycle, not a second/weaker implementation', async () => {
    mockRequestDeletionByAdmin.mockResolvedValue({ status: 'processing' });
    const req: any = { params: { id: 'target-user-id' }, user: { id: 'acting-admin-id' } };
    const res = makeRes();
    const next = jest.fn();

    legacyDeleteUser(req, res, next);
    await flushMicrotasks();

    expect(mockRequestDeletionByAdmin).toHaveBeenCalledWith('target-user-id', 'acting-admin-id');
    expect(res.status).toHaveBeenCalledWith(202);
    expect(next).not.toHaveBeenCalled();
  });
});
