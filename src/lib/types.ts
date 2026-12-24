import type { DonationStatus, MatchCallStatus, PickupStatus } from '../../shared/domain';
import type { RescueEvent } from '../../shared/events';

export interface Quantities { offered: number; reserved: number; confirmed: number; collected: number; available: number; remaining: number }
export interface DonationSummary {
  id: number; ref: string; restaurantId: number; restaurantName: string; status: DonationStatus; source: string; simulated: boolean; trackingUnit: 'meals' | 'units';
  quantities: Quantities; pickupWindowStart?: string | null; pickupDeadline: string; createdAt: string; completedAt: string | null;
  items: { name: string; category: string; quantity: number; unit: string }[];
  unmatchedReason: string | null; cancelReason: string | null; reviewReasons: string[]; warnings: string[]; organizationsContacted: number;
}
export interface Match {
  organizationId: number; label: string; name: string; orgType: string; lat: number; lon: number; distanceMiles: number; eligible: boolean; rank: number | null; score: number | null;
  scoreBreakdown: { distance: number; deadline: number; capacity: number; availability: number; need: number } | null; exclusionCodes: string[]; explanation: string;
  estimatedArrival: string; callStatus: MatchCallStatus; responseReason: string | null; acceptedQuantity: number | null; lastCallId: number | null; searchRadiusMiles: number;
}
export interface Reservation {
  reservationId: number; organizationId: number; organizationName: string; quantity: number; collectedQuantity: number | null; status: string; expiresAt: string | null;
  releaseReason: string | null; pickupId: number; pickupStatus: PickupStatus; confirmationCode: string | null; estimatedPickupAt: string | null; pickupContact: string | null;
  cancelReason: string | null; handoverConfirmedAt: string | null; contactConsent: boolean;
}
export interface CallDto {
  id: number; donationId: number | null; donationRef?: string | null; direction: 'inbound' | 'outbound'; partyType: string; partyName: string; status: string; startedAt: string; endedAt: string | null;
  summary: string | null; structuredResponse: Record<string, unknown> | null; acceptedQuantity: number | null; estimatedPickupAt: string | null; failureReason: string | null; simulated: boolean; provider: string;
}
export interface DonationItem {
  id: number; name: string; description: string | null; category: string; quantity: number; unit: string; servings: number | null; packaging: string; preparedAt: string | null;
  storageMethod: string; handlingHistory: string | null; allergenStatus: string; allergens: string[];
}
export interface DonationDetail extends DonationSummary {
  restaurant: { id: number; name: string; address: string; lat: number; lon: number; contactName: string; phone: string };
  items: DonationItem[]; matches: Match[]; reservations: Reservation[]; calls: CallDto[]; activity: RescueEvent[];
  pickupInstructions: string | null; specialHandling: string | null; notes: string | null; searchRadiusMiles: number; firstMatchAt: string | null; now: string; distanceNote: string;
}
export interface Org {
  id: number; name: string; orgType: string; address: string; lat: number; lon: number; verificationStatus: string; afterHours: boolean; autoCallConsent: boolean; contactConsent: boolean;
  maxCapacity: number; committed: number; availableCapacity: number; currentNeed: number; maxRadiusMiles: number; transport: string;
  storage: { refrigerated: boolean; freezer: boolean; hotHolding: boolean; dry: boolean }; requiresAllergenInfo: boolean; currentlyAvailable: boolean; responseMinutes: number;
  categories: string[]; hours: { dayOfWeek: number; openMinute: number; closeMinute: number }[]; contactName: string | null; phone: string; email: string | null; fictional: boolean;
}
export interface PickupRow {
  id: number; donationId: number; donationRef: string; organizationId: number; organizationName: string; restaurantName: string; status: PickupStatus; quantity: number;
  collectedQuantity: number | null; estimatedPickupAt: string | null; expiresAt: string | null; simulated: boolean; updatedAt: string;
  confirmationCode: string | null; pickupContact: string | null; cancelReason: string | null; contactConsent: boolean; pickupInstructions: string | null; pickupAddress: string | null;
}
export interface DemoUser { id: number; name: string; role: 'restaurant' | 'organization' | 'admin'; restaurantId: number | null; organizationId: number | null }
export interface ClockState { mode: 'real' | 'demo'; frozen: boolean; now: string; realNow: string }
export type ActivityRow = RescueEvent & { donationRef?: string | null };
