// Loose row type for database results. Public API shapes are defined in shared/ and the zod schemas.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type Row = Record<string, any>;

export interface Actor {
  role: 'restaurant' | 'organization' | 'admin' | 'system' | 'voice_agent';
  label: string;
  restaurantId?: number | null;
  organizationId?: number | null;
}
export const SYSTEM: Actor = { role: 'system', label: 'RescueRelay system' };
export const VOICE_AGENT: Actor = { role: 'voice_agent', label: 'Voice agent' };
