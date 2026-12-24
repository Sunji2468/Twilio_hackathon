import { z } from 'zod';
import { config } from '../../config';
import { DECLINE_REASONS } from '../../../shared/domain';
import { AppError, badRequest } from '../../domain/errors';
import { resolveLocalTime, speakLocalTime } from '../../domain/localTime';
import { holdForClaim, listOpenOffers, pickupDetails, releaseClaimHold, type Offer } from '../../services/claimService';
import { now } from '../../services/clock';
import { recordOrganizationResponse, updateCallStatus } from '../../services/voiceOps';
import { getDb, tx } from '../../db/connection';
import { vlog } from '../log';
import type { ToolContext, ToolSpec } from './flows';
import { LocalTime } from './intake';
import { speakMiles, speakWindow } from './speech';

const UNIT_WORDS: Record<string, string> = { meals: 'meals', servings: 'servings', portions: 'portions', lbs: 'pounds', kg: 'kilograms', trays: 'trays', boxes: 'boxes', items: 'items' };
const STORAGE_WORDS: Record<string, string> = { hot_held: 'kept hot', refrigerated: 'refrigerated', frozen: 'frozen', room_temperature: 'at room temperature', unknown: 'storage not known' };
const tz = () => config.timezone;

function describeFood(o: Offer): string {
  return o.items.map((i) => `${i.quantity} ${UNIT_WORDS[i.unit] ?? i.unit} of ${i.name} (${STORAGE_WORDS[i.storageMethod]})`).join(', ');
}
function allergenText(o: Offer): string {
  const known = o.items.filter((i) => i.allergenStatus !== 'unknown');
  if (!known.length) return 'allergens not known';
  return o.items.map((i) => (i.allergenStatus === 'listed' ? `${i.name}: contains ${i.allergens.join(', ').replace(/_/g, ' ')}` : i.allergenStatus === 'none' ? `${i.name}: no allergens` : `${i.name}: allergens not known`)).join('; ');
}

/** The offer as the model may know it before a claim: name, rounded distance, food, amount, window. No address or contact. */
function publicOffer(o: Offer, number: number) {
  return {
    number, restaurant: o.restaurantName, distance: speakMiles(o.distanceMiles), food: describeFood(o), unitsAvailable: o.available,
    collection: speakWindow(o.windowStartIso, o.deadlineIso, now(), tz()), allergens: allergenText(o), handlingNote: o.specialHandling,
  };
}

/** Turns "arrive around 21:15" into an instant and checks it against the collection window. */
function arrival(time: z.infer<typeof LocalTime>, o: { windowStartIso: string | null; deadlineIso: string }): string {
  const iso = resolveLocalTime(time.time, time.date, now(), tz());
  if (!iso) throw badRequest('INVALID_TIME', `"${time.time}" is not a valid time. Use 24-hour HH:MM.`);
  if (new Date(iso) > new Date(o.deadlineIso)) throw badRequest('ARRIVAL_AFTER_DEADLINE', `That is after the deadline of ${speakLocalTime(o.deadlineIso, tz())}. Ask for an earlier arrival time.`);
  if (o.windowStartIso && new Date(iso) < new Date(o.windowStartIso)) throw badRequest('ARRIVAL_BEFORE_WINDOW', `Collection only opens at ${speakLocalTime(o.windowStartIso, tz())}. Ask for a later arrival time.`);
  return iso;
}

const ClaimArgs = z.object({
  offerNumber: z.number().int().positive().describe('The number of the option the caller wants, from the list you were given.'),
  quantity: z.number().int().positive().describe('How many units they will take.'),
  arrivalTime: LocalTime.describe('When they expect to arrive, local 24-hour time.'),
  canHandleAsDescribed: z.boolean().describe('True only if the caller said they can store and handle the food as described, including the allergen information.'),
});

/** What the caller needs after a successful reservation. The street address appears here and nowhere earlier. */
async function reveal(donationId: number, code: string, eta: string) {
  const d = await pickupDetails(donationId);
  return {
    confirmed: true, confirmationCode: code, arrival: speakLocalTime(eta, tz()), restaurant: d.restaurantName, address: d.address, askFor: d.contactName, instructions: d.instructions,
    next: 'Tell the caller it is reserved. Read the address and the confirmation code slowly, one character at a time for the code, and say who to ask for. Tell them the restaurant will confirm shortly and that they should bring the code.',
  };
}

/** Tools for an organization that calls in: hear nearby options, pick one, reserve it. */
export function claimTools(opts: { organizationId: number }): { tools: ToolSpec<never>[]; onClose: () => Promise<void> } {
  let all: Offer[] = [];
  let shown = 0;
  const held = new Set<number>();
  const taken = new Set<number>();

  const list: ToolSpec<{ more?: boolean }> = {
    name: 'list_options',
    description: 'Looks up the donations near the caller that they can collect, closest first, three at a time. Call it first thing. Call it with more=true for the next three.',
    schema: z.object({ more: z.boolean().optional().describe('true to get the next options after those already given') }),
    run: async ({ more }) => {
      if (!more || !all.length) { all = await listOpenOffers(opts.organizationId); shown = 0; }
      const batch = all.slice(shown, shown + 3);
      const first = shown;
      shown += batch.length;
      return {
        totalAvailable: all.length, options: batch.map((o, i) => publicOffer(o, first + i + 1)), moreAfterThese: shown < all.length,
        next: all.length === 0
          ? 'Nothing suitable is available right now. Tell the caller honestly, and that if they asked to be called, they will get a call when food becomes available near them.'
          : 'Describe the options briefly, closest first: restaurant name, distance, food, how much and the collection window. Do not mention any street address; you do not have one yet. Ask if they want one.',
      };
    },
  };

  const begin: ToolSpec<{ offerNumber: number }> = {
    name: 'begin_claim',
    description: 'Call this when the caller says they want one of the options. It reserves a place in the queue for them and returns what you must confirm with them.',
    schema: z.object({ offerNumber: z.number().int().positive() }),
    run: async ({ offerNumber }) => {
      const o = all[offerNumber - 1];
      if (!o || offerNumber > shown) throw badRequest('UNKNOWN_OPTION', 'That option number was not offered to this caller.');
      await holdForClaim(o.donationId, opts.organizationId);
      held.add(o.donationId);
      return { ok: true, restaurant: o.restaurantName, unitsAvailable: o.available, food: describeFood(o), allergens: allergenText(o), handlingNote: o.specialHandling,
        ask: 'Ask: how many units they will take (up to the amount available), roughly when they will arrive within the collection window, and whether they can store and handle the food as described, including the allergen information.' };
    },
  };

  const confirm: ToolSpec<z.infer<typeof ClaimArgs>> = {
    name: 'confirm_claim',
    description: 'Reserves the food for the caller. Only after they have said how many, when they will arrive, and that they can handle the food as described.',
    schema: ClaimArgs,
    run: async (a, ctx: ToolContext) => {
      const o = all[a.offerNumber - 1];
      if (!o || !held.has(o.donationId)) throw badRequest('CLAIM_NOT_STARTED', 'Start the claim for that option first.');
      if (!a.canHandleAsDescribed) throw badRequest('CANNOT_HANDLE', 'The organization must confirm it can handle the food as described. Do not reserve it otherwise; tell the caller you cannot reserve it.');
      const eta = arrival(a.arrivalTime, o);
      const r = await recordOrganizationResponse({
        eventId: `rr:${ctx.claims.cs}:claim:${o.donationId}`, donationId: o.donationId, organizationId: opts.organizationId, callId: ctx.claims.callId,
        outcome: a.quantity < o.available ? 'partial' : 'accepted', quantity: a.quantity, estimatedPickupAt: eta, handlingConfirmed: true, channel: 'voice',
      });
      held.delete(o.donationId); taken.add(o.donationId);
      vlog('claim.confirmed', { callSid: ctx.claims.cs, donationId: o.donationId, units: a.quantity });
      return { ...(await reveal(o.donationId, r.result.confirmationCode!, eta)), unitsReserved: r.result.acceptedQuantity, unitsLeftForOthers: r.result.availableAfter };
    },
  };

  return {
    tools: [list, begin, confirm] as unknown as ToolSpec<never>[],
    onClose: async () => { for (const id of held) if (!taken.has(id)) await releaseClaimHold(id, opts.organizationId).catch(() => undefined); },
  };
}

// ---------------------------------------------------------------- outbound

export interface OutboundFacts {
  donationId: number; organizationId: number; restaurantName: string; distanceMiles: number; available: number; trackingUnit: string;
  items: Offer['items']; windowStartIso: string | null; deadlineIso: string; specialHandling: string | null;
}

/** Loads what the agent says to an organization it has called. Everything comes from the database, nothing from the model. */
export async function loadOutboundFacts(donationId: number, organizationId: number): Promise<OutboundFacts> {
  const db = getDb();
  const d = await db.prepare(`SELECT d.*, r.name restaurant_name FROM rescuerelay_donations d JOIN rescuerelay_restaurants r ON r.id = d.restaurant_id WHERE d.id = ?`).get(donationId);
  if (!d) throw new AppError(404, 'NOT_FOUND', 'Donation not found');
  const m = await db.prepare('SELECT distance_miles FROM rescuerelay_donation_matches WHERE donation_id = ? AND organization_id = ?').get(donationId, organizationId);
  const items = await db.prepare('SELECT * FROM rescuerelay_donation_items WHERE donation_id = ? ORDER BY id').all(donationId);
  const q = await (await import('../../services/quantities')).quantities(donationId);
  return {
    donationId, organizationId, restaurantName: d.restaurant_name, distanceMiles: Math.round((m?.distance_miles ?? 0) * 10) / 10, available: q.available, trackingUnit: d.tracking_unit,
    items: items.map((i) => ({ name: i.name, quantity: i.quantity, unit: i.unit, category: i.category, storageMethod: i.storage_method, allergenStatus: i.allergen_status, allergens: JSON.parse(i.allergens) })),
    windowStartIso: d.pickup_window_start ?? null, deadlineIso: d.pickup_deadline, specialHandling: d.special_handling ?? null,
  };
}

export const outboundOffer = (f: OutboundFacts) => publicOffer({ ...f, donationId: f.donationId } as Offer, 1);

const OutboundResponse = z.object({
  outcome: z.enum(['accepted', 'declined', 'callback_requested']).describe('accepted = will collect (all or part). declined = cannot. callback_requested = wants to be called back later.'),
  quantity: z.number().int().positive().optional().describe('Units they will take. Required when accepted.'),
  arrivalTime: LocalTime.optional().describe('When they expect to arrive. Required when accepted.'),
  canHandleAsDescribed: z.boolean().optional().describe('True only if they said they can store and handle the food as described. Required when accepted.'),
  declineReason: z.enum(DECLINE_REASONS).optional().describe('Closest reason when declined.'),
  note: z.string().trim().max(300).optional(),
});

/** Tools for a call the system placed to an organization about one specific donation. */
export function outboundTools(facts: OutboundFacts): { tools: ToolSpec<never>[]; onClose: (ctx: { callId: number; callSid: string }) => Promise<void>; responded: () => boolean } {
  let responded = false;
  const record: ToolSpec<z.infer<typeof OutboundResponse>> = {
    name: 'record_response',
    description: 'Records the organization\'s answer about this donation. Call it once the caller has clearly decided. If they accept, you need how many units, when they will arrive, and whether they can handle the food as described.',
    schema: OutboundResponse,
    run: async (a, ctx: ToolContext) => {
      const base = { eventId: `rr:${ctx.claims.cs}:response`, donationId: facts.donationId, organizationId: facts.organizationId, callId: ctx.claims.callId, channel: 'voice' as const };
      if (a.outcome === 'accepted') {
        if (!a.quantity || !a.arrivalTime) throw badRequest('INCOMPLETE', 'To record an acceptance you need how many units and when they will arrive.');
        if (!a.canHandleAsDescribed) throw badRequest('CANNOT_HANDLE', 'The organization must confirm it can handle the food as described. If they cannot, record a decline with the closest reason.');
        const eta = arrival(a.arrivalTime, facts);
        const r = await recordOrganizationResponse({ ...base, outcome: a.quantity < facts.available ? 'partial' : 'accepted', quantity: a.quantity, estimatedPickupAt: eta, handlingConfirmed: true });
        responded = true;
        return { ...(await reveal(facts.donationId, r.result.confirmationCode!, eta)), unitsReserved: r.result.acceptedQuantity };
      }
      const r = await recordOrganizationResponse({ ...base, outcome: a.outcome, declineReason: a.outcome === 'declined' ? (a.declineReason ?? 'other') : undefined, note: a.note });
      responded = true;
      return { recorded: true, outcome: r.result.outcome, next: 'Thank them briefly, say goodbye and finish the call.' };
    },
  };
  return {
    tools: [record] as unknown as ToolSpec<never>[],
    responded: () => responded,
    // A call that ends with no recorded answer counts as not answered, so the next organization is tried.
    onClose: async ({ callId, callSid }) => { if (!responded) await markNoResponse({ callId, donationId: facts.donationId, organizationId: facts.organizationId, callSid, reason: 'The call ended without an answer.' }); },
  };
}

/** Treats a call that never produced an answer as "no answer" and moves matching on. Safe to call more than once. */
export async function markNoResponse(i: { callId: number; donationId: number; organizationId: number; callSid: string; reason: string }): Promise<void> {
  await tx(async () => {
    const m = await getDb().prepare('SELECT call_status FROM rescuerelay_donation_matches WHERE donation_id = ? AND organization_id = ?').get(i.donationId, i.organizationId);
    if (!m || !['calling', 'answered'].includes(m.call_status)) return; // already answered, declined, accepted or released
    await updateCallStatus(i.callId, { eventId: `rr:${i.callSid}:noresponse`, status: 'no_answer', reason: i.reason });
  });
}
