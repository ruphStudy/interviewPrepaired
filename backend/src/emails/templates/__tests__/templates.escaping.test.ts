/**
 * QA-BL-052 — every transactional email template escapes untrusted values in its HTML (including the
 * layout's hidden preheader, heading, button label and link) and keeps its subject on one line, while
 * legitimate formatting and links are preserved.
 */
import {
  renderAccountSetupEmail,
  renderEmailVerificationEmail,
  renderEmployerInterviewInvitationEmail,
  renderOrganizationInvitationEmail,
  renderPasswordResetEmail,
} from '..';
import { renderEmailLayout } from '../layout';
import { escapeHtml, singleLine } from '../escapeHtml';

const EVIL = 'Evil <a href="https://phish.example">Click</a> <img src=x onerror=alert(1)> Co';
const EVIL_ESCAPED = 'Evil &lt;a href=&quot;https://phish.example&quot;&gt;Click&lt;/a&gt; &lt;img src=x onerror=alert(1)&gt; Co';
const HEADER_INJECTION = 'Acme\r\nBcc: victim@example.com\nX-Evil: 1';
const URL = 'https://app.example.com/accept-invite/abcDEF1234567890';
const expiresAt = new Date('2027-01-15T10:00:00Z');

/** Markup that must never come from a template value. */
function expectNoInjectedMarkup(html: string): void {
  expect(html).not.toContain('<a href="https://phish.example">');
  expect(html).not.toContain('<img src=x');
  expect(html).not.toMatch(/onerror=alert\(1\)>/);
}

describe('Transactional email templates escape untrusted values (QA-BL-052)', () => {
  it('[TC-MAIL-030] organization invitation: name escaped in body, preheader and title; subject single-line; link intact', () => {
    const email = renderOrganizationInvitationEmail({ organizationName: EVIL, role: 'org_admin', inviterName: EVIL, acceptUrl: URL, expiresAt });
    expectNoInjectedMarkup(email.html);
    const preheader = /<div style="display:none;[^"]*">([^]*?)<\/div>/.exec(email.html)?.[1] ?? '';
    expect(preheader).toContain(EVIL_ESCAPED);
    expect(email.html).toContain(`<strong>${EVIL_ESCAPED}</strong>`);
    expect(email.html).toContain(`href="${URL}"`);
    expect(email.html).toContain('<strong>Org Admin</strong>');
    expect(email.text).toContain(URL);

    const subject = renderOrganizationInvitationEmail({ organizationName: HEADER_INJECTION, role: 'member', acceptUrl: URL, expiresAt }).subject;
    expect(subject).not.toMatch(/[\r\n]/);
    expect(subject).toContain("You're invited to join Acme Bcc: victim@example.com X-Evil: 1 on ");
  });

  it('[TC-MAIL-031] employer interview invitation: organization, candidate, job title and message escaped everywhere; subject single-line', () => {
    const email = renderEmployerInterviewInvitationEmail({
      candidateFirstName: EVIL,
      organizationName: EVIL,
      jobTitle: EVIL,
      invitationMessage: EVIL,
      interviewUrl: 'https://app.example.com/interview/start/tok_abcdefghijkl',
      expiresAt,
    });
    expectNoInjectedMarkup(email.html);
    expect(email.html.split(EVIL_ESCAPED).length - 1).toBeGreaterThanOrEqual(5); // greeting, org, role, message, preheader
    expect(renderEmployerInterviewInvitationEmail({ organizationName: HEADER_INJECTION, interviewUrl: URL, expiresAt }).subject).not.toMatch(/[\r\n]/);
  });

  it('[TC-MAIL-032] account setup: organization name escaped in the HTML body and kept on one line in the text', () => {
    const email = renderAccountSetupEmail({ setupUrl: 'https://app.example.com/reset-password/tok_abcdefghijkl', expiryMinutes: 60, organizationName: EVIL });
    expectNoInjectedMarkup(email.html);
    expect(email.html).toContain(`created for you at ${EVIL_ESCAPED}.`);
    expect(email.html).toContain('<strong>60 minutes</strong>');
    expect(renderAccountSetupEmail({ setupUrl: URL, expiryMinutes: 60, organizationName: HEADER_INJECTION }).text).toContain(
      'created for you at Acme Bcc: victim@example.com X-Evil: 1.'
    );
  });

  it('[TC-MAIL-033] email verification and password reset keep their formatting and links, with the user name escaped', () => {
    const verify = renderEmailVerificationEmail({ name: EVIL, verifyUrl: 'https://app.example.com/verify-email/tok_abcdefghijkl', expiryHours: 24, code: '123456', codeExpiryMinutes: 10 });
    expectNoInjectedMarkup(verify.html);
    expect(verify.html).toContain(`Hi ${EVIL_ESCAPED},`);
    expect(verify.html).toContain('>123456</p>');
    const reset = renderPasswordResetEmail({ resetUrl: 'https://app.example.com/reset-password/tok_abcdefghijkl', expiryMinutes: 30 });
    expect(reset.html).toContain('href="https://app.example.com/reset-password/tok_abcdefghijkl"');
    expect(reset.html).toContain('<strong>30 minutes</strong>');
  });

  it('[TC-MAIL-034] the layout escapes every plain-text field and attribute-escapes the link', () => {
    const html = renderEmailLayout({
      brandName: EVIL,
      preheader: EVIL,
      heading: EVIL,
      bodyHtml: '<p>trusted body markup</p>',
      ctaLabel: EVIL,
      ctaUrl: 'https://app.example.com/x?a=1&b="2"',
      footerNote: EVIL,
    });
    expectNoInjectedMarkup(html);
    expect(html).toContain(`<title>${EVIL_ESCAPED}</title>`);
    expect(html).toContain('<p>trusted body markup</p>');
    expect(html).toContain('href="https://app.example.com/x?a=1&amp;b=&quot;2&quot;"');
    expect(html).not.toContain('b="2"');
  });

  it('[TC-MAIL-035] the layout refuses a non-http(s) button link', () => {
    for (const ctaUrl of ['javascript:alert(1)', 'data:text/html,<script>alert(1)</script>', '/relative/path', 'not a url']) {
      expect(() => renderEmailLayout({ brandName: 'B', heading: 'H', bodyHtml: '', ctaLabel: 'Go', ctaUrl })).toThrow(/http\(s\)/);
    }
  });

  it('[TC-MAIL-036] escapeHtml and singleLine handle every special character and missing values', () => {
    expect(escapeHtml(`&<>"'`)).toBe('&amp;&lt;&gt;&quot;&#39;');
    expect(escapeHtml(undefined)).toBe('');
    expect(escapeHtml(null)).toBe('');
    expect(escapeHtml(42)).toBe('42');
    expect(singleLine('a\r\nb\tc\u2028d\u0000e')).toBe('a b c d e');
    expect(singleLine(undefined)).toBe('');
  });
});
