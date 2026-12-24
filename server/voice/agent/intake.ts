import { z } from 'zod';
import { ALLERGENS, FOOD_CATEGORIES, PACKAGING_TYPES, QUANTITY_UNITS, STORAGE_METHODS } from '../../../shared/domain';
import { badRequest } from '../../domain/errors';
import { localDateParts, resolveLocalTime, speakLocalTime } from '../../domain/localTime';

/**
 * The donation a restaurant describes over the phone. It is built up with `update_donation_draft`, read back to the
 * caller from a summary the SERVER writes (so what is read is exactly what is stored), and only then registered.
 * The model works in local clock time ("21:30"); this module turns that into exact instants.
 */
export const LocalTime = z.object({
  time: z.string().describe('Local 24-hour time as HH:MM, for example "21:30" for 9:30 pm.'),
  date: z.string().optional().describe('YYYY-MM-DD. Only when the caller named a different day. Leave out for "tonight" or "today".'),
});

export const DraftItem = z.object({
  name: z.string().trim().min(1).max(120).describe('What the food is, for example "roasted chicken with rice".'),
  category: z.enum(FOOD_CATEGORIES).describe('Closest food category.'),
  quantity: z.number().positive().describe('How much, as a number.'),
  unit: z.enum(QUANTITY_UNITS).describe('The unit the quantity is in.'),
  servings: z.number().int().positive().optional().describe('Number of servings, if the caller gave one and the unit is not already meals, servings or portions.'),
  packaging: z.enum(PACKAGING_TYPES).default('unknown'),
  storageMethod: z.enum(STORAGE_METHODS).default('unknown').describe('How it has been stored. Use "unknown" if the caller does not know. Never guess.'),
  preparedAt: LocalTime.optional().describe('When it was made or cooked, only if the caller said. Leave out if unknown.'),
  allergenStatus: z.enum(['listed', 'none', 'unknown']).default('unknown').describe('"listed" only if the caller named allergens, "none" only if they said there are none. Otherwise "unknown".'),
  allergens: z.array(z.enum(ALLERGENS)).default([]),
});
export type DraftItemInput = z.infer<typeof DraftItem>;

const letters = (v: string) => /\p{L}/u.test(v);
export const DraftPatch = z.object({
  items: z.array(DraftItem).max(20).optional().describe('The COMPLETE list of food items so far. It replaces the previous list, so always include every item.'),
  earliestPickup: LocalTime.nullable().optional().describe('When collection can start. Use null when it is ready right now. Do not pass the current time.'),
  deadline: LocalTime.optional().describe('The latest time organizations can collect. Required.'),
  contactName: z.string().trim().min(1).max(100).refine(letters, 'must be a name').optional().describe("Who organizations should ask for, if different from the registered contact."),
  pickupAddress: z.string().trim().min(3).max(200).optional().describe('Only if different from the registered address.'),
  specialHandling: z.string().trim().max(500).optional(),
  pickupInstructions: z.string().trim().max(500).optional().describe('For example "use the back door".'),
  notes: z.string().trim().max(1000).optional(),
});
export type DraftPatchInput = z.infer<typeof DraftPatch>;

type StoredItem = Omit<DraftItemInput, 'preparedAt'> & { preparedAtIso: string | null };
export interface IntakeDefaults { contactName: string; pickupAddress: string }

/** True when a local time is within ten minutes of now, which a caller means as "right away". */
function nearNow(t: { time: string; date?: string }, now: Date, tz: string): boolean {
  if (t.date) return false;
  const m = /^(\d{1,2}):(\d{2})$/.exec(t.time.trim());
  if (!m) return false;
  const n = localDateParts(now, tz);
  const diff = Math.abs((Number(m[1]) * 60 + Number(m[2])) - (n.hour * 60 + n.minute));
  return Math.min(diff, 1440 - diff) <= 10;
}
function sameLocalDay(iso: string, now: Date, tz: string): boolean {
  const a = localDateParts(new Date(iso), tz), b = localDateParts(now, tz);
  return a.year === b.year && a.month === b.month && a.day === b.day;
}

const UNIT_WORDS: Record<string, string> = { meals: 'meals', servings: 'servings', portions: 'portions', lbs: 'pounds', kg: 'kilograms', trays: 'trays', boxes: 'boxes', items: 'items' };
const STORAGE_WORDS: Record<string, string> = { hot_held: 'kept hot', refrigerated: 'refrigerated', frozen: 'frozen', room_temperature: 'at room temperature', unknown: 'storage not known' };

export class IntakeDraft {
  items: StoredItem[] = [];
  earliestIso: string | null = null;
  deadlineIso: string | null = null;
  contactName: string;
  pickupAddress: string;
  specialHandling: string | null = null;
  pickupInstructions: string | null = null;
  notes: string | null = null;
  /** Bumped on every change. A read-back is only valid for the version it was made for. */
  version = 0;
  readBackVersion = -1;

  constructor(private defaults: IntakeDefaults) {
    this.contactName = defaults.contactName;
    this.pickupAddress = defaults.pickupAddress;
  }

  /** Things the caller should be asked to confirm, produced by the last `apply`. */
  warnings: string[] = [];

  apply(p: DraftPatchInput, now: Date, tz: string): void {
    this.warnings = [];
    const time = (t: { time: string; date?: string }, dir: 'next' | 'previous', what: string): string => {
      const iso = resolveLocalTime(t.time, t.date, now, tz, dir);
      if (!iso) throw badRequest('INVALID_TIME', `"${t.time}"${t.date ? ` on "${t.date}"` : ''} is not a valid ${what}. Use 24-hour HH:MM and, only if needed, YYYY-MM-DD.`);
      return iso;
    };
    const next = {
      items: p.items ? p.items.map(({ preparedAt, ...rest }) => ({ ...rest, preparedAtIso: preparedAt ? time(preparedAt, 'previous', 'preparation time') : null })) : this.items,
      earliestIso: p.earliestPickup === undefined ? this.earliestIso : p.earliestPickup === null || nearNow(p.earliestPickup, now, tz) ? null : time(p.earliestPickup, 'next', 'start time'),
      deadlineIso: p.deadline ? time(p.deadline, 'next', 'deadline') : this.deadlineIso,
    };
    if (p.deadline && !p.deadline.date && next.deadlineIso && sameLocalDay(next.deadlineIso, now, tz) === false) {
      this.warnings.push(`That time has already passed today, so the deadline was set for ${speakLocalTime(next.deadlineIso, tz)} tomorrow. Check with the caller that tomorrow is what they mean.`);
    }
    if (next.earliestIso && next.deadlineIso && new Date(next.earliestIso) >= new Date(next.deadlineIso)) {
      throw badRequest('INVALID_WINDOW', 'The earliest collection time must be before the deadline. Ask the caller to confirm both times.');
    }
    this.items = next.items;
    this.earliestIso = next.earliestIso;
    this.deadlineIso = next.deadlineIso;
    if (p.contactName) this.contactName = p.contactName;
    if (p.pickupAddress) this.pickupAddress = p.pickupAddress;
    if (p.specialHandling) this.specialHandling = p.specialHandling;
    if (p.pickupInstructions) this.pickupInstructions = p.pickupInstructions;
    if (p.notes) this.notes = p.notes;
    this.version++;
  }

  /** What is still needed before the donation can be read back. Everything else may be unknown. */
  missing(): string[] {
    const m: string[] = [];
    if (!this.items.length) m.push('what food there is and how much');
    if (!this.deadlineIso) m.push('the latest time organizations can collect it');
    return m;
  }

  private dayWord(iso: string, now: Date, tz: string): string {
    const a = localDateParts(new Date(iso), tz), b = localDateParts(now, tz);
    const days = Math.round((Date.UTC(a.year, a.month - 1, a.day) - Date.UTC(b.year, b.month - 1, b.day)) / 86_400_000);
    if (days === 0) return '';
    if (days === 1) return ' tomorrow';
    return ` on ${new Intl.DateTimeFormat('en-US', { timeZone: tz, weekday: 'long' }).format(new Date(iso))}`;
  }

  /** The text read back to the caller. Written here, not by the model, so it matches what will be stored. */
  summary(now: Date, tz: string): string {
    const parts = this.items.map((i) => {
      const bits = [`${i.quantity} ${UNIT_WORDS[i.unit] ?? i.unit} of ${i.name}`, STORAGE_WORDS[i.storageMethod]];
      if (i.preparedAtIso) bits.push(`made around ${speakLocalTime(i.preparedAtIso, tz)}`);
      bits.push(i.allergenStatus === 'listed' ? `contains ${i.allergens.join(' and ').replace(/_/g, ' ')}` : i.allergenStatus === 'none' ? 'no allergens' : 'allergens not known');
      return bits.join(', ');
    });
    const from = this.earliestIso ? `from ${speakLocalTime(this.earliestIso, tz)}${this.dayWord(this.earliestIso, now, tz)} ` : 'starting right away ';
    const until = this.deadlineIso ? `until ${speakLocalTime(this.deadlineIso, tz)}${this.dayWord(this.deadlineIso, now, tz)}` : '';
    return `${parts.join('. Also, ')}. Collection ${from}${until}, at ${this.pickupAddress}. Ask for ${this.contactName}.`;
  }

  readBack(now: Date, tz: string): string {
    this.readBackVersion = this.version;
    return this.summary(now, tz);
  }

  /** The donation in the shape the API validates. Contact phone is the caller's own number. */
  toDonationInput(restaurantId: number, contactPhone: string) {
    return {
      restaurantId, contactName: this.contactName, contactPhone, pickupAddress: this.pickupAddress,
      pickupWindowStart: this.earliestIso, pickupDeadline: this.deadlineIso,
      specialHandling: this.specialHandling, pickupInstructions: this.pickupInstructions, notes: this.notes,
      items: this.items.map(({ preparedAtIso, ...i }) => ({ ...i, preparedAt: preparedAtIso, allergens: i.allergenStatus === 'listed' ? i.allergens : [] })),
    };
  }

  reset(): IntakeDraft { return new IntakeDraft(this.defaults); }
}
