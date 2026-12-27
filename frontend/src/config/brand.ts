/**
 * Product branding (UI-2). The one place the visible product name lives.
 * The wordmark renders BRAND_WORDMARK.lead followed by BRAND_WORDMARK.accent
 * in the accent colour; together they always spell APP_NAME.
 *
 * index.html cannot import this module: its <title> carries the same name
 * typed directly, so keep the two in step when the name changes.
 */
export const BRAND_WORDMARK = { lead: 'Enter', accent: 'Skill' } as const;

export const APP_NAME = `${BRAND_WORDMARK.lead}${BRAND_WORDMARK.accent}` as const;
