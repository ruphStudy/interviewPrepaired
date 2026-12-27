import { SubscriptionPlan } from '../models/SubscriptionPlan.model';
import { CreditPack } from '../models/CreditPack.model';
import { getAllOrgBillingPlans } from '../constants/organizationBillingPlan';

/**
 * QA-BL-238: display names for the plan / credit-pack codes stored on payment orders and subscriptions, so users
 * see "Growth" or "Starter Pack" instead of an internal code such as COMPANY_GROWTH. Names come only from the
 * catalogs the app already has: the code-based organization plan catalog (company + institute) and the B2C
 * SubscriptionPlan / CreditPack documents. A code with no catalog entry gets no name (the caller shows a readable
 * fallback); nothing is invented. Read-only, best effort: a lookup failure never blocks the caller.
 */
export interface PlanDisplayNames {
  planNames: Map<string, string>;
  creditPackNames: Map<string, string>;
}

export async function resolvePlanDisplayNames(input: { planCodes?: Array<string | undefined>; creditPackCodes?: Array<string | undefined> }): Promise<PlanDisplayNames> {
  const planCodes = [...new Set((input.planCodes ?? []).filter((c): c is string => typeof c === 'string' && c.length > 0))];
  const packCodes = [...new Set((input.creditPackCodes ?? []).filter((c): c is string => typeof c === 'string' && c.length > 0))];
  const planNames = new Map<string, string>();
  const creditPackNames = new Map<string, string>();

  for (const plan of getAllOrgBillingPlans()) {
    if (planCodes.includes(plan.code)) planNames.set(plan.code, plan.name);
  }

  try {
    const remaining = planCodes.filter((code) => !planNames.has(code));
    const [plans, packs] = await Promise.all([
      remaining.length > 0 ? SubscriptionPlan.find({ code: { $in: remaining } }).select('code name').lean() : Promise.resolve([]),
      packCodes.length > 0 ? CreditPack.find({ code: { $in: packCodes } }).select('code name').lean() : Promise.resolve([]),
    ]);
    for (const plan of plans as Array<{ code: string; name?: string }>) if (plan.name) planNames.set(plan.code, plan.name);
    for (const pack of packs as Array<{ code: string; name?: string }>) if (pack.name) creditPackNames.set(pack.code, pack.name);
  } catch {
    // Best effort: the caller falls back to a readable label.
  }

  return { planNames, creditPackNames };
}
