import { renderEmailLayout, renderPlainTextFooter } from './layout';
import { escapeHtml, singleLine } from './escapeHtml';
import { EMAIL_FROM_NAME } from './brand';
import { RenderedEmail } from './passwordReset';

export interface StudentLinkInvitationTemplateParams {
  instituteName: string;
  acceptUrl: string;
  expiresAt: Date;
}

/**
 * QA-6B student consent flow — asks the owner of an existing account to link it to an institute's student record.
 * Only the institute's display name; never the student record's other fields, internal IDs or other people's data.
 */
export function renderStudentLinkInvitationEmail(params: StudentLinkInvitationTemplateParams): RenderedEmail {
  const instituteName = escapeHtml(params.instituteName);
  const expiryDate = params.expiresAt.toLocaleDateString('en-US', { year: 'numeric', month: 'long', day: 'numeric' });

  const subject = `${singleLine(params.instituteName)} asks to link your ${EMAIL_FROM_NAME} account`;

  const bodyHtml = `
    <p style="margin:0 0 12px;"><strong>${instituteName}</strong> would like to link your ${EMAIL_FROM_NAME} account to your student record. Once linked, the institute can assign interviews to you and see the results of the interviews it assigns.</p>
    <p style="margin:0 0 12px;">Nothing is linked unless you accept. Sign in with this email address to accept or decline.</p>
    <p style="margin:0;">This invitation expires on <strong>${expiryDate}</strong>.</p>
  `;

  const html = renderEmailLayout({
    brandName: EMAIL_FROM_NAME,
    preheader: `${params.instituteName} asks to link your ${EMAIL_FROM_NAME} account`,
    heading: 'Link your account to your institute',
    bodyHtml,
    ctaLabel: 'Review Invitation',
    ctaUrl: params.acceptUrl,
  });

  const text =
    `${params.instituteName} asks to link your ${EMAIL_FROM_NAME} account\n\n` +
    `${params.instituteName} would like to link your ${EMAIL_FROM_NAME} account to your student record. Once linked, the institute can assign interviews to you and see the results of the interviews it assigns.\n` +
    `Nothing is linked unless you accept. Sign in with this email address to accept or decline.\n` +
    `This invitation expires on ${expiryDate}.\n\n` +
    `${params.acceptUrl}` +
    renderPlainTextFooter(EMAIL_FROM_NAME);

  return { subject, html, text };
}
