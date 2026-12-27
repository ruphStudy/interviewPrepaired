/**
 * HTML-escaping for untrusted strings interpolated into email templates (text content and quoted
 * attribute values). null/undefined render as an empty string.
 */
export function escapeHtml(value: unknown): string {
  if (value === null || value === undefined) return '';
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * A single line of plain text for an email header such as the subject: CR, LF and other control
 * characters from untrusted values (an organization name, a job title) are collapsed to one space so
 * they can never start a new header or a fake second line.
 */
export function singleLine(value: unknown): string {
  if (value === null || value === undefined) return '';
  // eslint-disable-next-line no-control-regex
  return String(value).replace(/[\u0000-\u001F\u007F\u2028\u2029]+/g, ' ').trim();
}

/** A link target for an email button: only absolute http(s) URLs are accepted, returned attribute-escaped. */
export function safeLinkUrl(value: string): string {
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    throw new Error('Email link URL must be an absolute http(s) URL');
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new Error('Email link URL must be an absolute http(s) URL');
  }
  return escapeHtml(value);
}
