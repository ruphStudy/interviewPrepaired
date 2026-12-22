import { env } from '../config/environment';

const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]', '::1']);

/**
 * QA-BL-042 — whether a raw invitation token may be included in an API response.
 *
 * A raw invitation token is a credential: it activates an account (marking its email verified) or opens a candidate
 * assessment. It must reach only the invitee's inbox. Previously it was returned whenever NODE_ENV was not exactly
 * 'production' — which is the default when NODE_ENV is unset, and typical for shared/staging servers — so an
 * organization admin could obtain a verified account for someone else's address.
 *
 * Now it is returned only when ALL of the following hold:
 *   1. DEV_EXPOSE_INVITATION_TOKENS=true is set explicitly (off by default everywhere);
 *   2. NODE_ENV is exactly 'development' or 'test' (an unset NODE_ENV defaults to 'development' in config, so the
 *      explicit flag above is what makes this an opt-in);
 *   3. FRONTEND_URL points at a loopback host, i.e. the server is someone's local machine, not a shared deployment.
 * Production additionally refuses to start with the flag set (getProductionConfigProblems).
 */
export function canExposeInvitationTokens(): boolean {
  if (!env.devExposeInvitationTokens) return false;
  if (env.nodeEnv !== 'development' && env.nodeEnv !== 'test') return false;
  try {
    return LOOPBACK_HOSTS.has(new URL(env.frontendUrl).hostname);
  } catch {
    return false;
  }
}
