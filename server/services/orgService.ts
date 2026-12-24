import { getDb, tx } from '../db/connection';
import { badRequest, notFound } from '../domain/errors';
import { logActivity } from './activity';
import type { Row } from './types';

export interface OrgDto extends Row {}

export function orgToDto(o: Row, opts: { includeContact: boolean }, windows: Row[], categories: string[], committed: number): OrgDto {
  const mask = (p: string) => p.replace(/\d(?=\d{2})/g, '•');
  return {
    id: o.id, name: o.name, orgType: o.org_type, address: o.address, lat: o.lat, lon: o.lon, verificationStatus: o.verification_status,
    afterHours: !!o.after_hours, autoCallConsent: !!o.auto_call_consent, contactConsent: !!o.contact_consent,
    maxCapacity: o.max_capacity, committed, availableCapacity: Math.max(0, o.max_capacity - committed), currentNeed: o.current_need,
    maxRadiusMiles: o.max_radius_miles, transport: o.transport,
    storage: { refrigerated: !!o.storage_refrigerated, freezer: !!o.storage_freezer, hotHolding: !!o.storage_hot_holding, dry: !!o.storage_dry },
    requiresAllergenInfo: !!o.requires_allergen_info, currentlyAvailable: !!o.currently_available, responseMinutes: o.response_minutes,
    categories, hours: windows.map((w) => ({ dayOfWeek: w.day_of_week, openMinute: w.open_minute, closeMinute: w.close_minute })),
    contactName: opts.includeContact ? o.contact_name : null, phone: opts.includeContact ? o.phone : mask(o.phone), email: opts.includeContact ? o.email : null,
    simBehavior: opts.includeContact ? o.sim_behavior : undefined, fictional: true,
  };
}

async function load(where = '', args: unknown[] = []) {
  const db = getDb();
  const orgs = await db.prepare(`SELECT * FROM rescuerelay_organizations ${where} ORDER BY name`).all(...args) as Row[];
  const windows = await db.prepare('SELECT * FROM rescuerelay_organization_availability ORDER BY day_of_week, open_minute').all() as Row[];
  const prefs = await db.prepare('SELECT * FROM rescuerelay_organization_food_preferences').all() as Row[];
  const committed = await db.prepare(`SELECT organization_id id, SUM(quantity) q FROM rescuerelay_reservations WHERE status IN ('reserved','confirmed') GROUP BY organization_id`).all() as Row[];
  return { orgs, windows, prefs, committed };
}

export async function listOrganizations(opts: { q?: string; includeContactFor?: number | 'all' }): Promise<OrgDto[]> {
  const { orgs, windows, prefs, committed } = await load();
  const q = opts.q?.trim().toLowerCase();
  return orgs
    .filter((o) => !q || [o.name, o.address, o.org_type].some((v: string) => v.toLowerCase().includes(q)))
    .map((o) => orgToDto(o, { includeContact: opts.includeContactFor === 'all' || opts.includeContactFor === o.id },
      windows.filter((w) => w.organization_id === o.id), prefs.filter((p) => p.organization_id === o.id).map((p) => p.category), committed.find((c) => c.id === o.id)?.q ?? 0));
}

export async function getOrganization(id: number, includeContact: boolean): Promise<OrgDto> {
  const db = getDb();
  const { orgs, windows, prefs, committed } = await load('WHERE id = ?', [id]);
  const o = orgs[0];
  if (!o) throw notFound('Organization');
  void db;
  return orgToDto(o, { includeContact }, windows.filter((w) => w.organization_id === id), prefs.filter((p) => p.organization_id === id).map((p) => p.category), committed[0]?.q ?? 0);
}

export interface OrgSettingsPatch {
  afterHours?: boolean; autoCallConsent?: boolean; contactConsent?: boolean; maxCapacity?: number; currentNeed?: number; maxRadiusMiles?: number;
  transport?: string; storage?: { refrigerated?: boolean; freezer?: boolean; hotHolding?: boolean; dry?: boolean }; requiresAllergenInfo?: boolean;
  currentlyAvailable?: boolean; responseMinutes?: number; categories?: string[];
  hours?: { dayOfWeek: number; openMinute: number; closeMinute: number }[];
  contactName?: string; phone?: string; email?: string;
}

export async function updateOrganization(id: number, p: OrgSettingsPatch): Promise<void> {
  await tx(async () => {
    const db = getDb();
    if (!await db.prepare('SELECT 1 FROM rescuerelay_organizations WHERE id = ?').get(id)) throw notFound('Organization');
    const b = (v: boolean | undefined) => (v === undefined ? null : v ? 1 : 0);
    await db.prepare(`UPDATE rescuerelay_organizations SET after_hours=COALESCE(?,after_hours), auto_call_consent=COALESCE(?,auto_call_consent), contact_consent=COALESCE(?,contact_consent),
      max_capacity=COALESCE(?,max_capacity), current_need=COALESCE(?,current_need), max_radius_miles=COALESCE(?,max_radius_miles), transport=COALESCE(?,transport),
      storage_refrigerated=COALESCE(?,storage_refrigerated), storage_freezer=COALESCE(?,storage_freezer), storage_hot_holding=COALESCE(?,storage_hot_holding), storage_dry=COALESCE(?,storage_dry),
      requires_allergen_info=COALESCE(?,requires_allergen_info), currently_available=COALESCE(?,currently_available), response_minutes=COALESCE(?,response_minutes),
      contact_name=COALESCE(?,contact_name), phone=COALESCE(?,phone), email=COALESCE(?,email) WHERE id=?`).run(
      b(p.afterHours), b(p.autoCallConsent), b(p.contactConsent), p.maxCapacity ?? null, p.currentNeed ?? null, p.maxRadiusMiles ?? null, p.transport ?? null,
      b(p.storage?.refrigerated), b(p.storage?.freezer), b(p.storage?.hotHolding), b(p.storage?.dry), b(p.requiresAllergenInfo), b(p.currentlyAvailable), p.responseMinutes ?? null,
      p.contactName ?? null, p.phone ?? null, p.email ?? null, id);
    if (p.categories) {
      await db.prepare('DELETE FROM rescuerelay_organization_food_preferences WHERE organization_id = ?').run(id);
      const ins = db.prepare('INSERT INTO rescuerelay_organization_food_preferences (organization_id, category) VALUES (?,?)');
      for (const c of new Set(p.categories)) await ins.run(id, c);
    }
    if (p.hours) {
      for (const h of p.hours) if (h.openMinute < 0 || h.openMinute > 1439 || h.closeMinute < 0 || h.closeMinute > 1440) throw badRequest('INVALID_HOURS', 'Hours must be within 0-1440 minutes.');
      await db.prepare('DELETE FROM rescuerelay_organization_availability WHERE organization_id = ?').run(id);
      const ins = db.prepare('INSERT INTO rescuerelay_organization_availability (organization_id, day_of_week, open_minute, close_minute) VALUES (?,?,?,?)');
      for (const h of p.hours) await ins.run(id, h.dayOfWeek, h.openMinute, h.closeMinute);
    }
  });
}

export async function setVerification(id: number, status: 'pending' | 'verified' | 'rejected', actorLabel: string): Promise<void> {
  await tx(async () => {
    const o = await getDb().prepare('SELECT name FROM rescuerelay_organizations WHERE id = ?').get(id) as Row | undefined;
    if (!o) throw notFound('Organization');
    await getDb().prepare('UPDATE rescuerelay_organizations SET verification_status = ? WHERE id = ?').run(status, id);
    await logActivity({ donationId: null, type: 'organization.verified', actor: actorLabel, simulated: true, message: `${o.name} verification set to ${status}.`, data: { organizationId: id, status } });
  });
}
