/**
 * Escapes every regular-expression metacharacter so user-supplied search text is matched literally (QA-BL-078).
 * `new RegExp(escapeRegExp(text), 'i')` is a case-insensitive "contains" match that can neither throw a SyntaxError
 * ("C++", "(") nor be used to submit an arbitrary, potentially catastrophic pattern.
 */
export function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}
