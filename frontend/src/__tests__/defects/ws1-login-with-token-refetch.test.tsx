// QA-BL-148 — AuthContext.loginWithToken (used by owner-account activation
// on the invitation page) is documented to adopt the issued token "without a
// second network round trip — mirrors login/register exactly", but unlike
// login/register it does not mark the profile as known for that token, so the
// token effect immediately sends a redundant GET /auth/me (the BUG-001 pattern).
import { describe, expect, it } from 'vitest';
import { act } from '@testing-library/react';
import { http } from 'msw';
import { API, ok, server, USERS } from '../../test/fakeBackend';
import { renderAuth, settle } from '../ws1/helpers';

describe('QA-BL-148 loginWithToken', () => {
  it('[TC-FE-SESS-024] adopting an issued token sends no /auth/me request', async () => {
    let meCalls = 0;
    server.use(
      http.get(`${API}/auth/me`, () => {
        meCalls += 1;
        return ok(USERS.companyOwner);
      })
    );
    const { auth } = renderAuth();
    await settle();
    act(() => auth().loginWithToken('activation-token', USERS.companyOwner));
    await settle(80);
    expect(auth().isAuthenticated).toBe(true);
    expect(meCalls).toBe(0);
  });
});
