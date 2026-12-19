// Domain vocabulary shared by server, client, and tests.

export const FOOD_CATEGORIES = [
  'prepared_meals', 'produce', 'bakery', 'dairy', 'meat_protein', 'packaged_goods', 'beverages', 'desserts', 'other',
] as const;
export type FoodCategory = (typeof FOOD_CATEGORIES)[number];
export const CATEGORY_LABELS: Record<FoodCategory, string> = {
  prepared_meals: 'Prepared meals', produce: 'Fresh produce', bakery: 'Bakery', dairy: 'Dairy',
  meat_protein: 'Meat & protein', packaged_goods: 'Packaged goods', beverages: 'Beverages', desserts: 'Desserts', other: 'Other',
};

export const STORAGE_METHODS = ['hot_held', 'refrigerated', 'frozen', 'room_temperature', 'unknown'] as const;
export type StorageMethod = (typeof STORAGE_METHODS)[number];
export const STORAGE_LABELS: Record<StorageMethod, string> = {
  hot_held: 'Held hot', refrigerated: 'Refrigerated', frozen: 'Frozen', room_temperature: 'Room temperature', unknown: 'Unknown',
};

export const PACKAGING_TYPES = ['trays', 'bags', 'boxes', 'containers', 'bulk', 'unknown'] as const;
export type PackagingType = (typeof PACKAGING_TYPES)[number];

export const QUANTITY_UNITS = ['meals', 'servings', 'portions', 'lbs', 'kg', 'trays', 'boxes', 'items'] as const;
export type QuantityUnit = (typeof QUANTITY_UNITS)[number];
/** Units that can be counted directly as meals for capacity tracking. */
export const PORTION_UNITS: QuantityUnit[] = ['meals', 'servings', 'portions'];

export const ALLERGENS = ['milk', 'eggs', 'fish', 'shellfish', 'tree_nuts', 'peanuts', 'wheat', 'soy', 'sesame'] as const;
export type AllergenStatus = 'listed' | 'none' | 'unknown';

export const DONATION_STATUSES = [
  'needs_review', 'awaiting_match', 'partially_matched', 'matched', 'completed', 'partially_completed',
  'unmatched', 'expired', 'cancelled',
] as const;
export type DonationStatus = (typeof DONATION_STATUSES)[number];
export const DONATION_STATUS_LABELS: Record<DonationStatus, string> = {
  needs_review: 'Needs review', awaiting_match: 'Awaiting match', partially_matched: 'Partially matched',
  matched: 'Matched, awaiting pickup', completed: 'Completed', partially_completed: 'Partially completed',
  unmatched: 'Unmatched', expired: 'Expired', cancelled: 'Cancelled',
};
export const ACTIVE_DONATION_STATUSES: DonationStatus[] = ['needs_review', 'awaiting_match', 'partially_matched', 'matched'];

export const PICKUP_STATUSES = [
  'awaiting_confirmation', 'confirmed', 'preparing', 'en_route', 'arrived', 'food_collected', 'completed', 'cancelled',
] as const;
export type PickupStatus = (typeof PICKUP_STATUSES)[number];
export const PICKUP_STATUS_LABELS: Record<PickupStatus, string> = {
  awaiting_confirmation: 'Awaiting confirmation', confirmed: 'Confirmed', preparing: 'Preparing for pickup',
  en_route: 'En route', arrived: 'Arrived', food_collected: 'Food collected', completed: 'Completed', cancelled: 'Cancelled',
};

export const RESERVATION_STATUSES = ['reserved', 'confirmed', 'collected', 'released', 'expired'] as const;
export type ReservationStatus = (typeof RESERVATION_STATUSES)[number];

/** Per-organization contact state for a donation. */
export const MATCH_CALL_STATUSES = [
  'not_called', 'calling', 'answered', 'no_answer', 'declined', 'accepted', 'partial', 'callback_requested', 'skipped',
] as const;
export type MatchCallStatus = (typeof MATCH_CALL_STATUSES)[number];

export const CALL_STATUSES = ['initiated', 'ringing', 'in_progress', 'completed', 'no_answer', 'declined', 'failed', 'callback_requested'] as const;
export type CallStatus = (typeof CALL_STATUSES)[number];

export const DECLINE_REASONS = [
  'no_transportation', 'organization_closed', 'insufficient_storage', 'category_not_accepted',
  'outside_pickup_window', 'no_capacity', 'other',
] as const;
export type DeclineReason = (typeof DECLINE_REASONS)[number];
export const DECLINE_REASON_LABELS: Record<DeclineReason, string> = {
  no_transportation: 'No transportation available', organization_closed: 'Organization closed',
  insufficient_storage: 'Insufficient storage', category_not_accepted: 'Unable to accept food category',
  outside_pickup_window: 'Outside pickup window', no_capacity: 'No current capacity', other: 'Other',
};

export const ORG_TYPES = ['shelter', 'food_bank', 'community_kitchen', 'nonprofit', 'volunteer_network'] as const;
export type OrgType = (typeof ORG_TYPES)[number];
export const ORG_TYPE_LABELS: Record<OrgType, string> = {
  shelter: 'Shelter', food_bank: 'Food bank', community_kitchen: 'Community kitchen', nonprofit: 'Nonprofit', volunteer_network: 'Volunteer network',
};
export const TRANSPORT_MODES = ['own_vehicle', 'volunteer_drivers', 'none'] as const;
export type TransportMode = (typeof TRANSPORT_MODES)[number];
export const VERIFICATION_STATUSES = ['pending', 'verified', 'rejected'] as const;
export type VerificationStatus = (typeof VERIFICATION_STATUSES)[number];

export type Role = 'restaurant' | 'organization' | 'admin';

/** Machine-readable reasons an organization is excluded from a donation. */
export const EXCLUSION_CODES = [
  'OUT_OF_RADIUS', 'NOT_VERIFIED', 'MARKED_UNAVAILABLE', 'CLOSED', 'CATEGORY_NOT_ACCEPTED', 'NO_CAPACITY',
  'STORAGE_INCOMPATIBLE', 'ALLERGEN_INFO_REQUIRED', 'CANNOT_MEET_DEADLINE', 'NO_TRANSPORT', 'NO_CALL_CONSENT',
] as const;
export type ExclusionCode = (typeof EXCLUSION_CODES)[number];
