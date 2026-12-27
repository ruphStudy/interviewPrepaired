/**
 * QA-BL-238: what users see for a subscription plan or credit pack. Prefer the display name the app already has
 * (the plan list loaded on the page, or a `planName` / `creditPackName` returned by the backend). When no name is
 * known, fall back to a readable version of the code ("COMPANY_GROWTH" -> "Company Growth"): never a raw internal
 * code, and never an invented price or policy.
 */
export function readablePlanCode(code: string): string {
  return code
    .split(/[_\s-]+/)
    .filter(Boolean)
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1).toLowerCase())
    .join(' ');
}

export function planDisplayName(
  code: string | null | undefined,
  options: { plans?: ReadonlyArray<{ code: string; name: string }>; name?: string | null } = {}
): string {
  if (options.name) return options.name;
  if (!code) return '';
  const fromList = options.plans?.find((plan) => plan.code === code)?.name;
  return fromList || readablePlanCode(code);
}
