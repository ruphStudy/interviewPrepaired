/** QA-BL-042 — the raw invitation token is returned only under the explicit local-development opt-in. [TC-INV-018] */
import { env } from '../../config/environment';
import { canExposeInvitationTokens } from '../invitationTokenExposure';

describe('canExposeInvitationTokens', () => {
  const e = env as { devExposeInvitationTokens: boolean; nodeEnv: string; frontendUrl: string };
  const saved = { ...e };
  afterEach(() => Object.assign(e, { devExposeInvitationTokens: saved.devExposeInvitationTokens, nodeEnv: saved.nodeEnv, frontendUrl: saved.frontendUrl }));

  it.each([
    [false, 'development', 'http://localhost:3000', false],
    [false, 'production', 'http://localhost:3000', false],
    [true, 'development', 'http://localhost:3000', true],
    [true, 'test', 'http://127.0.0.1:5173', true],
    [true, 'development', 'http://[::1]:3000', true],
    [true, 'production', 'http://localhost:3000', false],
    [true, 'staging', 'http://localhost:3000', false],
    [true, '', 'http://localhost:3000', false],
    [true, 'development', 'https://app.enterskill.example', false],
    [true, 'development', 'http://localhost.attacker.example', false],
    [true, 'development', 'garbage', false],
  ])('[TC-INV-018] flag=%s NODE_ENV=%s FRONTEND_URL=%s -> %s', (flag, nodeEnv, frontendUrl, expected) => {
    Object.assign(e, { devExposeInvitationTokens: flag, nodeEnv, frontendUrl });
    expect(canExposeInvitationTokens()).toBe(expected);
  });

  it('is off by default: DEV_EXPOSE_INVITATION_TOKENS is not set in the test environment', () => {
    expect(saved.devExposeInvitationTokens).toBe(false);
  });
});
