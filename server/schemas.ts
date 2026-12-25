import { z } from 'zod';
import { ALLERGENS, DECLINE_REASONS, FOOD_CATEGORIES, ORG_TYPES, PACKAGING_TYPES, QUANTITY_UNITS, STORAGE_METHODS, TRANSPORT_MODES } from '../shared/domain';

const iso = z.string().datetime({ offset: true });
export const eventId = z.string().min(8).max(100);

export const ItemSchema = z.object({
  name: z.string().trim().min(1).max(120),
  description: z.string().max(500).nullish(),
  category: z.enum(FOOD_CATEGORIES),
  quantity: z.number().positive(),
  unit: z.enum(QUANTITY_UNITS),
  servings: z.number().int().positive().nullish(),
  packaging: z.enum(PACKAGING_TYPES).default('unknown'),
  preparedAt: iso.nullish(),
  storageMethod: z.enum(STORAGE_METHODS).default('unknown'),
  handlingHistory: z.string().max(500).nullish(),
  allergenStatus: z.enum(['listed', 'none', 'unknown']).default('unknown'),
  allergens: z.array(z.enum(ALLERGENS)).default([]),
}).refine((i) => i.allergenStatus !== 'listed' || i.allergens.length > 0, { message: 'List at least one allergen or choose None / Unknown', path: ['allergens'] });

export const DonationSchema = z.object({
  restaurantId: z.number().int().positive(),
  contactName: z.string().trim().min(1).max(100),
  contactPhone: z.string().trim().min(7).max(30),
  pickupAddress: z.string().trim().min(3).max(200),
  /** Earliest time organizations may collect. Optional: when absent, collection is possible any time before the deadline. */
  pickupWindowStart: iso.nullish(),
  pickupDeadline: iso,
  items: z.array(ItemSchema).min(1).max(20),
  specialHandling: z.string().max(500).nullish(),
  pickupInstructions: z.string().max(500).nullish(),
  notes: z.string().max(1000).nullish(),
});
export type DonationInput = z.infer<typeof DonationSchema>;
export type ItemInput = z.infer<typeof ItemSchema>;

export const IncomingCallSchema = z.object({
  eventId, callerNumber: z.string().min(7).max(30), restaurantId: z.number().int().positive().optional(),
  externalCallId: z.string().max(100).optional(), simulated: z.boolean().default(true),
});
export const CallConversationSchema = z.object({ eventId, summary: z.string().max(1000).optional(), structuredResponse: z.record(z.string(), z.unknown()).optional() });
export const VoiceDonationSchema = z.object({ eventId, callId: z.number().int().positive().optional(), simulated: z.boolean().default(true), donation: DonationSchema });
export const OutboundCallSchema = z.object({ eventId, donationId: z.number().int().positive(), organizationId: z.number().int().positive() });
export const CallStatusSchema = z.object({
  eventId, status: z.enum(['ringing', 'in_progress', 'no_answer', 'failed', 'completed']), reason: z.string().max(300).optional(),
});
export const CallSummarySchema = z.object({ eventId, summary: z.string().min(1).max(1000), structuredResponse: z.record(z.string(), z.unknown()).optional() });
export const OrgResponseSchema = z.object({
  eventId, donationId: z.number().int().positive(), organizationId: z.number().int().positive(), callId: z.number().int().positive().optional(),
  outcome: z.enum(['accepted', 'partial', 'declined', 'callback_requested']),
  quantity: z.number().int().positive().optional(),
  estimatedPickupAt: iso.optional(), pickupContact: z.string().max(120).optional(),
  handlingConfirmed: z.boolean().optional(),
  declineReason: z.enum(DECLINE_REASONS).optional(), note: z.string().max(300).optional(),
  channel: z.enum(['voice', 'dashboard']).default('voice'),
}).superRefine((v, ctx) => {
  if ((v.outcome === 'accepted' || v.outcome === 'partial')) {
    if (!v.quantity) ctx.addIssue({ code: 'custom', path: ['quantity'], message: 'quantity is required when accepting' });
    if (v.handlingConfirmed !== true) ctx.addIssue({ code: 'custom', path: ['handlingConfirmed'], message: 'The organization must confirm it can handle the food per its requirements' });
    if (!v.estimatedPickupAt) ctx.addIssue({ code: 'custom', path: ['estimatedPickupAt'], message: 'estimatedPickupAt is required when accepting' });
  }
});
export const PickupActionSchema = z.object({ eventId, pickupId: z.number().int().positive() });
export const CancelPickupSchema = z.object({ eventId, pickupId: z.number().int().positive(), reason: z.string().trim().min(1).max(300) });
export type OrgResponseInput = z.infer<typeof OrgResponseSchema>;

// ---------------------------------------------------------------- registration
const phoneList = z.array(z.string().trim().min(7).max(30)).min(1, 'Add at least one phone number').max(10);
const accountBase = {
  name: z.string().trim().min(2).max(120),
  contactName: z.string().trim().min(1).max(100).refine((v) => /\p{L}/u.test(v), 'Enter a person\'s name (it is used to greet callers), not a phone number.'),
  email: z.string().trim().email().max(120),
  address: z.string().trim().min(8).max(200),
  phones: phoneList,
  /** Lets the account sign in to its dashboard. Optional so an account can exist for the phone line alone. */
  password: z.string().min(8, 'Use at least 8 characters').max(100).optional(),
};
export const RestaurantRegistrationSchema = z.object({ ...accountBase }).strict();
export const OrganizationRegistrationSchema = z.object({
  ...accountBase,
  orgType: z.enum(ORG_TYPES),
  maxCapacity: z.number().int().min(1).max(100000),
  transport: z.enum(TRANSPORT_MODES),
  storage: z.object({ refrigerated: z.boolean().default(false), freezer: z.boolean().default(false), hotHolding: z.boolean().default(false), dry: z.boolean().default(true) }).default({ refrigerated: false, freezer: false, hotHolding: false, dry: true }),
  categories: z.array(z.enum(FOOD_CATEGORIES)).min(1).max(FOOD_CATEGORIES.length),
  requiresAllergenInfo: z.boolean().default(false),
  afterHours: z.boolean().default(false),
  hours: z.array(z.object({ dayOfWeek: z.number().int().min(0).max(6), openMinute: z.number().int().min(0).max(1439), closeMinute: z.number().int().min(0).max(1440) })).max(21).optional(),
  /** "Call me when food is available near me." Stored as auto_call_consent. */
  callMe: z.boolean().default(false),
  /** Radius in miles used for matching and for calls. Stored as max_radius_miles. */
  callRadiusMiles: z.number().min(0.5).max(50).default(10),
  contactConsent: z.boolean().default(false),
}).strict();
export type RestaurantRegistration = z.infer<typeof RestaurantRegistrationSchema>;
export type OrganizationRegistration = z.infer<typeof OrganizationRegistrationSchema>;
