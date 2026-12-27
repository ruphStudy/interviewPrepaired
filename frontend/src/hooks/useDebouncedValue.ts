import { useEffect, useState } from 'react';

/** Default delay for free-text list filters: one request after the user pauses typing, not one per keystroke. */
export const SEARCH_DEBOUNCE_MS = 300;

/**
 * Returns `value` once it has stopped changing for `delayMs`. Used by free-text
 * search/filter inputs so the input itself stays a controlled, always-mounted
 * field while the request only follows the settled text.
 */
export function useDebouncedValue<T>(value: T, delayMs: number = SEARCH_DEBOUNCE_MS): T {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setDebounced(value), delayMs);
    return () => clearTimeout(timer);
  }, [value, delayMs]);
  return debounced;
}
