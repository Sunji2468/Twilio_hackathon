import { PORTION_UNITS } from '../../shared/domain';

/**
 * Donor-side rules layer. These rules only detect MISSING information and route it to human review.
 * They deliberately contain no invented food-safety thresholds (no time/temperature limits).
 * Approved local policies can be added later with `registerDonorRule`.
 */
export interface ItemFacts {
  name: string; unit: string; servings: number | null; storage_method: string;
  allergen_status: string; prepared_at: string | null; handling_history: string | null;
}
export interface DonorFacts { items: ItemFacts[]; pickupDeadline: Date; now: Date }
export interface RuleFinding { code: string; severity: 'review' | 'warn'; message: string }
export type DonorRule = (facts: DonorFacts) => RuleFinding[];

const perItem = (fn: (i: ItemFacts) => RuleFinding | null): DonorRule => (f) =>
  f.items.map(fn).filter((x): x is RuleFinding => x !== null);

const rules: DonorRule[] = [
  perItem((i) => i.storage_method === 'unknown'
    ? { code: 'UNKNOWN_STORAGE', severity: 'review', message: `Storage method unknown for "${i.name}". An operator must review before recipients are contacted.` } : null),
  perItem((i) => i.servings == null && !PORTION_UNITS.includes(i.unit as never)
    ? { code: 'UNKNOWN_SERVINGS', severity: 'review', message: `Servings unknown for "${i.name}" (${i.unit}). Capacity cannot be checked reliably.` } : null),
  perItem((i) => i.allergen_status === 'unknown'
    ? { code: 'UNKNOWN_ALLERGENS', severity: 'warn', message: `Allergen information not provided for "${i.name}".` } : null),
  perItem((i) => !i.prepared_at
    ? { code: 'UNKNOWN_PREP_TIME', severity: 'warn', message: `Preparation time unknown for "${i.name}".` } : null),
  perItem((i) => !i.handling_history
    ? { code: 'UNKNOWN_HANDLING_HISTORY', severity: 'warn', message: `Storage and handling history unknown for "${i.name}".` } : null),
];

export function registerDonorRule(rule: DonorRule): void { rules.push(rule); }
export function evaluateDonorRules(facts: DonorFacts): RuleFinding[] { return rules.flatMap((r) => r(facts)); }
