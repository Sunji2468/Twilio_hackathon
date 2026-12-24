import { z } from 'zod';
import { config } from '../../config';
import { badRequest } from '../../domain/errors';
import { DonationSchema } from '../../schemas';
import { now } from '../../services/clock';
import { createDonationFromCall, getDonationStatus } from '../../services/voiceOps';
import { vlog } from '../log';
import { DraftPatch, IntakeDraft, type IntakeDefaults } from './intake';
import type { ToolContext, ToolSpec } from './flows';
import { kickOffMatching } from './orchestrator';
import { finalNote } from './updates';

/**
 * The tools a restaurant call gets. Ids (restaurant, call, caller number) come from the session, never from the model,
 * and the donation can only be registered after the server-written summary has been read back for the current draft.
 */
export function restaurantTools(opts: { restaurantId: number; defaults: IntakeDefaults; fallbackPhone: string }): ToolSpec<never>[] {
  let draft = new IntakeDraft(opts.defaults);
  let lastDonationId: number | null = null;
  let submitted = 0;
  const tz = () => config.timezone;

  const update: ToolSpec<z.infer<typeof DraftPatch>> = {
    name: 'update_donation_draft',
    description: 'Saves what the caller has told you about the leftover food. Call it every time the caller gives or changes a detail, even a small one. Send only what changed, but always send the complete list of items when you send items.',
    schema: DraftPatch,
    run: async (patch) => {
      if (patch.items?.some((i) => i.allergenStatus === 'listed' && !i.allergens.length)) throw badRequest('ALLERGENS_MISSING', 'allergenStatus is "listed" but no allergens were given. Use "unknown" if the caller did not say.');
      draft.apply(patch, now(), tz());
      const missing = draft.missing();
      return { saved: true, stillNeeded: missing, readyForReadBack: missing.length === 0, ...(draft.warnings.length ? { checkWithCaller: draft.warnings } : {}) };
    },
  };

  const readBack: ToolSpec<Record<string, never>> = {
    name: 'read_back_summary',
    description: 'Gets the official summary of the donation so you can read it back to the caller and ask them to confirm it. Call it once everything needed is saved, and again after any later change.',
    schema: z.object({}),
    run: async () => {
      const missing = draft.missing();
      if (missing.length) throw badRequest('INCOMPLETE', `Still needed before the read-back: ${missing.join(', ')}.`);
      return { summary: draft.readBack(now(), tz()), instruction: 'Read this to the caller in your own words without dropping any number or time, then ask whether it is right. Do not register anything until they say yes.' };
    },
  };

  const submit: ToolSpec<{ callerConfirmed: true }> = {
    name: 'submit_donation',
    description: 'Registers the donation and starts contacting organizations. Only call this after the caller has clearly said yes to the read-back of the CURRENT summary.',
    schema: z.object({ callerConfirmed: z.literal(true).describe('Must be true, and only after the caller said yes.') }),
    run: async (_a, ctx: ToolContext) => {
      if (draft.missing().length) throw badRequest('INCOMPLETE', `Still needed: ${draft.missing().join(', ')}.`);
      if (draft.readBackVersion !== draft.version) throw badRequest('READ_BACK_REQUIRED', 'Use the read-back function first, read the summary to the caller, and get their yes. Anything changed since the last read-back must be read back again.');
      const parsed = DonationSchema.safeParse(draft.toDonationInput(opts.restaurantId, ctx.callerPhone ?? opts.fallbackPhone));
      if (!parsed.success) throw badRequest('INVALID_DONATION', `The donation is not valid: ${parsed.error.issues.map((i) => `${i.path.join('.') || 'donation'}: ${i.message}`).join('; ')}`);
      submitted++;
      const r = await createDonationFromCall({ eventId: `rr:${ctx.claims.cs}:donation:${submitted}`, callId: ctx.claims.callId, donation: parsed.data, simulated: false });
      const s = r.result;
      lastDonationId = s.donationId;
      draft = draft.reset();
      ctx.watchDonation(s.donationId);
      const needsReview = s.status === 'needs_review';
      const eligible = s.organizations.filter((o) => o.eligible).length;
      if (!needsReview) {
        void kickOffMatching(s.donationId).then(async () => ctx.notify(await finalNote(s.donationId))).catch((e) => vlog('final_note.error', { message: (e as Error).message }));
      }
      vlog('donation.registered', { callSid: ctx.claims.cs, donationId: s.donationId, status: s.status });
      return {
        registered: true, reference: s.ref, status: s.status, units: s.quantities.offered, eligibleOrganizations: eligible,
        needsReview, reviewReasons: needsReview ? s.reviewReasons : [],
        organizationRepliesAreSimulated: config.voiceAgent.outboundMode === 'simulated',
        next: needsReview
          ? 'Tell the caller it is registered but an administrator must review it before any organization is contacted. Do not say the food is unsafe.'
          : 'Tell the caller it is registered and that you are now contacting nearby organizations. You will be given updates as they respond; pass them on briefly.',
      };
    },
  };

  const status: ToolSpec<Record<string, never>> = {
    name: 'get_matching_status',
    description: 'Checks how far the search for an organization has got for the donation registered on this call. Use it when the caller asks.',
    schema: z.object({}),
    run: async () => {
      if (!lastDonationId) throw badRequest('NO_DONATION', 'No donation has been registered on this call yet.');
      const s = await getDonationStatus(lastDonationId);
      return {
        reference: s.ref, status: s.status, units: s.quantities.offered, placed: s.quantities.reserved + s.quantities.confirmed + s.quantities.collected, stillAvailable: s.quantities.available,
        organizations: s.organizations.filter((o) => o.eligible).map((o) => ({ name: o.name, answer: o.callStatus, units: o.acceptedQuantity })),
        organizationRepliesAreSimulated: config.voiceAgent.outboundMode === 'simulated',
      };
    },
  };

  return [update, readBack, submit, status] as unknown as ToolSpec<never>[];
}
