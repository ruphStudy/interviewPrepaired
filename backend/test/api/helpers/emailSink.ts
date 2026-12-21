/**
 * Captures transactional email instead of delivering it (QA Phase 1).
 *
 * Under the QA guard the app selects its dev-console provider (no real
 * delivery). This spy replaces that provider's send with an in-memory record
 * so tests can read verification codes, reset links and invitation tokens.
 */
import { DevConsoleEmailProvider } from '../../../src/emails/DevConsoleEmailProvider';
import type { SendEmailParams } from '../../../src/emails/EmailProvider';

export interface EmailSink {
  messages: SendEmailParams[];
  to(email: string): SendEmailParams[];
  latestTo(email: string): SendEmailParams;
  clear(): void;
  restore(): void;
}

export function captureEmails(): EmailSink {
  const messages: SendEmailParams[] = [];
  let n = 0;
  const spy = jest.spyOn(DevConsoleEmailProvider.prototype, 'sendEmail').mockImplementation(async (params: SendEmailParams) => {
    messages.push(params);
    n += 1;
    return { provider: 'dev-console', providerMessageId: `qa-sink-${n}`, accepted: true, status: 'accepted' } as never;
  });
  const to = (email: string) => messages.filter((m) => m.to.toLowerCase() === email.toLowerCase());
  return {
    messages,
    to,
    latestTo(email: string) {
      const list = to(email);
      if (!list.length) throw new Error(`No email captured for ${email}. Captured: ${messages.map((m) => `${m.to} "${m.subject}"`).join('; ') || 'none'}`);
      return list[list.length - 1];
    },
    clear: () => {
      messages.length = 0;
    },
    restore: () => spy.mockRestore(),
  };
}

/** The 6-digit verification code in an email body. */
export function extractCode(message: SendEmailParams): string {
  const m = /\b(\d{6})\b/.exec(message.text) || /\b(\d{6})\b/.exec(message.html);
  if (!m) throw new Error(`No 6-digit code in email "${message.subject}"`);
  return m[1];
}

/** The token at the end of a link such as /reset-password/<token> or /accept-invite/<token>. */
export function extractLinkToken(message: SendEmailParams, pathSegment: string): string {
  const re = new RegExp(`/${pathSegment}/([A-Za-z0-9_-]{10,})`);
  const m = re.exec(message.text) || re.exec(message.html);
  if (!m) throw new Error(`No /${pathSegment}/<token> link in email "${message.subject}"`);
  return m[1];
}
