import { z } from 'zod';
import { getDb } from '../../db/connection';
import { sandboxAccount } from '../../services/accountService';
import { now } from '../../services/clock';
import type { FlowName, RelayClaims } from '../twilio/signature';
import { demoRouterPrompt, orgClaimPrompt, orgOutboundPrompt, restaurantPrompt } from './prompts';
import { claimTools, loadOutboundFacts, outboundOffer, outboundTools } from './orgTools';
import { restaurantTools } from './restaurantTools';

/** What a tool can do to the live call. */
export interface ToolContext {
  claims: RelayClaims;
  /** The caller's own number (E.164), from Twilio. Never supplied by the model. */
  callerPhone: string | null;
  /** Starts relaying updates about this donation to the caller while they stay on the line. */
  watchDonation(donationId: number): void;
  /** Gives the model a note to pass on to the caller, even if they have said nothing. */
  notify(note: string): void;
  /** Demo line only: continues the call as a sandbox restaurant or organization. */
  switchRole(role: 'restaurant' | 'organization'): Promise<void>;
  /** Ends the call after the agent has finished speaking. The summary is stored on the call record. */
  requestEnd(summary: string): void;
}

export interface ToolSpec<A = unknown> {
  name: string;
  description: string;
  schema: z.ZodType<A>;
  run(args: A, ctx: ToolContext): Promise<unknown>;
}

/** Everything the session needs for one flow, loaded once when the call connects. */
export interface FlowRuntime {
  flow: FlowName;
  accountName: string;
  /** Spoken by Twilio from the TwiML, and given to the model as its first message. */
  greeting: string;
  systemPrompt: string;
  tools: ToolSpec<never>[];
  /** Instruction given to the model right after the call connects, so it acts before the caller says anything. */
  autoStart?: string;
  /** Runs once when the call ends, whatever the reason. */
  onClose?: (ctx: { callId: number; callSid: string }) => Promise<void>;
}

/** The greeting for a flow. Used for the TwiML (spoken before the WebSocket opens) and as the model's first message. */
export function greetingFor(flow: FlowName, a: { name: string; contactName?: string }): string {
  if (flow === 'restaurant_intake') {
    const first = (a.contactName ?? '').split(/\s+/)[0] ?? '';
    const who = /\p{L}/u.test(first) ? `Hi ${first}, this is` : 'Hi, this is';
    return `${who} the RescueRelay assistant for ${a.name}. What food do you have left over today?`;
  }
  if (flow === 'org_claim') return `Hello, this is RescueRelay. You are calling for ${a.name}. Let me see what food is available near you.`;
  if (flow === 'org_outbound') return `Hello, this is the automated RescueRelay assistant calling for ${a.name}. We have food available nearby that you may be able to collect. Do you have a moment?`;
  return 'Welcome to the RescueRelay demo line. Are you calling as a restaurant with leftover food, or as an organization that collects food?';
}

const EndCallArgs = z.object({ summary: z.string().trim().min(1).max(500).describe('One or two sentences: what the caller wanted and what happened.') });
export const endCallTool: ToolSpec<z.infer<typeof EndCallArgs>> = {
  name: 'end_call',
  description: 'Ends the phone call. Say a short goodbye in the same reply, then call this once the conversation is finished or the caller wants to hang up.',
  schema: EndCallArgs,
  run: async (args, ctx) => { ctx.requestEnd(args.summary); return { ok: true }; },
};

const ChooseRoleArgs = z.object({ role: z.enum(['restaurant', 'organization']).describe('restaurant = has leftover food to give away. organization = collects food for people who need it.') });
const chooseRoleTool: ToolSpec<z.infer<typeof ChooseRoleArgs>> = {
  name: 'choose_role',
  description: 'Records whether the demo caller is a restaurant with leftover food or an organization that collects food. Use it as soon as they tell you.',
  schema: ChooseRoleArgs,
  run: async ({ role }, ctx) => { await ctx.switchRole(role); return { ok: true, role, next: 'You now have new instructions for this role. Carry on with the conversation, briefly mentioning once that this is a demo.' }; },
};

export interface LoadFlowOptions { /** Sandbox caller on the public demo line. */ demo?: boolean }

export async function loadFlow(claims: RelayClaims, opts: LoadFlowOptions = {}): Promise<FlowRuntime> {
  const at = now();
  if (claims.flow === 'restaurant_intake' && claims.accountId) {
    const r = await getDb().prepare('SELECT name, contact_name, address, phone FROM rescuerelay_restaurants WHERE id = ?').get(claims.accountId);
    if (!r) throw new Error('Restaurant not found');
    return {
      flow: claims.flow, accountName: r.name, greeting: greetingFor(claims.flow, { name: r.name, contactName: r.contact_name }),
      systemPrompt: restaurantPrompt({ restaurantName: r.name, contactName: r.contact_name, address: r.address, canSubmit: true, demo: !!opts.demo }, at),
      tools: [...restaurantTools({ restaurantId: claims.accountId, defaults: { contactName: /\p{L}/u.test(r.contact_name) ? r.contact_name : '', pickupAddress: r.address }, fallbackPhone: r.phone }), endCallTool as ToolSpec<never>],
    };
  }
  if (claims.flow === 'org_claim' && claims.accountId) {
    const o = await getDb().prepare('SELECT name, contact_name FROM rescuerelay_organizations WHERE id = ?').get(claims.accountId);
    if (!o) throw new Error('Organization not found');
    const ct = claimTools({ organizationId: claims.accountId });
    return {
      flow: claims.flow, accountName: o.name, greeting: greetingFor(claims.flow, { name: o.name }),
      systemPrompt: orgClaimPrompt({ organizationName: o.name, contactName: o.contact_name, demo: !!opts.demo }, at), tools: [...ct.tools, endCallTool as ToolSpec<never>],
      autoStart: 'The call has just connected. Call list_options now, then describe what is available.', onClose: ct.onClose,
    };
  }
  if (claims.flow === 'org_outbound' && claims.accountId && claims.donationId) {
    const o = await getDb().prepare('SELECT name, contact_name FROM rescuerelay_organizations WHERE id = ?').get(claims.accountId);
    if (!o) throw new Error('Organization not found');
    const facts = await loadOutboundFacts(claims.donationId, claims.accountId);
    const ot = outboundTools(facts);
    const offer = outboundOffer(facts);
    return {
      flow: claims.flow, accountName: o.name, greeting: greetingFor(claims.flow, { name: o.name }),
      systemPrompt: orgOutboundPrompt({ organizationName: o.name, restaurantName: offer.restaurant, distance: offer.distance, food: offer.food, units: offer.unitsAvailable, collection: offer.collection, allergens: offer.allergens, handlingNote: offer.handlingNote }, at),
      tools: [...ot.tools, endCallTool as ToolSpec<never>], onClose: ot.onClose,
    };
  }
  return { flow: claims.flow, accountName: 'Demo caller', greeting: greetingFor('demo_router', { name: '' }), systemPrompt: demoRouterPrompt(at), tools: [chooseRoleTool as unknown as ToolSpec<never>, endCallTool as ToolSpec<never>] };
}
