import { getDb, tx } from '../db/connection';
import { badRequest, conflict, notFound } from '../domain/errors';
import { maskPhone, normalizePhone } from '../domain/phone';
import { hashPassword, demoPasswordHash } from '../passwords';
import { getGeocoder } from './geocoding';
import { logActivity } from './activity';
import { nowIso } from './clock';
import type { OrganizationRegistration, RestaurantRegistration } from '../schemas';
import type { Row } from './types';

export type AccountType = 'restaurant' | 'organization';
const table = (t: AccountType) => (t === 'restaurant' ? 'rescuerelay_restaurants' : 'rescuerelay_organizations');
const ownerColumn = (t: AccountType) => (t === 'restaurant' ? 'restaurant_id' : 'organization_id');

/** Normalizes, validates and de-duplicates a list of phone numbers. */
export function cleanPhones(phones: string[]): string[] {
  const out: string[] = [];
  for (const p of phones) {
    const n = normalizePhone(p);
    if (!n) throw badRequest('INVALID_PHONE', `"${p}" is not a valid phone number. Use a US number such as (704) 555-0123, or international format starting with +.`);
    if (!out.includes(n)) out.push(n);
  }
  return out;
}

async function assertPhonesFree(phones: string[]): Promise<void> {
  const marks = phones.map(() => '?').join(',');
  const taken = await getDb().prepare(`SELECT e164 FROM rescuerelay_account_phones WHERE e164 IN (${marks})`).all(...phones);
  // The message deliberately does not say which account owns the number.
  if (taken.length) throw conflict('PHONE_IN_USE', 'One of these phone numbers is already registered to an account. Each number can belong to only one account.');
}

async function geocode(address: string): Promise<{ lat: number; lon: number; status: 'ok' | 'failed' }> {
  try {
    const r = await getGeocoder().geocode(address);
    if (r) return { lat: r.lat, lon: r.lon, status: 'ok' };
  } catch (e) {
    console.warn('geocoding failed', (e as Error).message);
  }
  return { lat: 0, lon: 0, status: 'failed' };
}

/** Creates the sign-in for a new account. The email must be new; the message does not reveal anything else. */
async function createLogin(a: { name: string; email: string; role: AccountType; restaurantId?: number; organizationId?: number; passwordHash: string }): Promise<void> {
  const db = getDb();
  const email = a.email.trim().toLowerCase();
  if (await db.prepare('SELECT 1 FROM rescuerelay_users WHERE lower(email) = ?').get(email)) throw conflict('EMAIL_IN_USE', 'An account with this email already exists. Sign in instead.');
  await db.prepare('INSERT INTO rescuerelay_users (name, email, role, restaurant_id, organization_id, created_at, password_hash) VALUES (?,?,?,?,?,?,?)')
    .run(a.name, email, a.role, a.restaurantId ?? null, a.organizationId ?? null, nowIso(), a.passwordHash);
}

/** Gives seeded demonstration users the demo password if they have none (databases seeded before sign-in existed). */
export async function backfillDemoPasswords(): Promise<number> {
  const r = await getDb().prepare("UPDATE rescuerelay_users SET password_hash = ? WHERE password_hash IS NULL AND role <> 'admin' AND email LIKE '%@rescuerelay.example'").run(await demoPasswordHash());
  return Number((r as { changes?: number } | undefined)?.changes ?? 0);
}

export interface Registered { id: number; type: AccountType; verificationStatus: 'pending'; geocoded: boolean }

export async function registerRestaurant(input: RestaurantRegistration): Promise<Registered> {
  const phones = cleanPhones(input.phones);
  const passwordHash = input.password ? await hashPassword(input.password) : null;
  const geo = await geocode(input.address); // network call, kept outside the transaction
  return tx(async () => {
    const db = getDb();
    await assertPhonesFree(phones);
    const id = await db.prepare(`INSERT INTO rescuerelay_restaurants (name, contact_name, phone, email, address, lat, lon, created_at, verification_status, geocode_status)
      VALUES (?,?,?,?,?,?,?,?, 'pending', ?)`).insert(input.name, input.contactName, phones[0], input.email, input.address, geo.lat, geo.lon, nowIso(), geo.status);
    for (const p of phones) await db.prepare('INSERT INTO rescuerelay_account_phones (restaurant_id, e164) VALUES (?,?)').run(id, p);
    if (passwordHash) await createLogin({ name: `${input.contactName} \u00b7 ${input.name}`, email: input.email, role: 'restaurant', restaurantId: id, passwordHash });
    await logActivity({ donationId: null, type: 'account.registered', actor: 'Registration', simulated: false,
      message: `Restaurant "${input.name}" registered and is waiting for approval.`, data: { accountType: 'restaurant', restaurantId: id, geocoded: geo.status === 'ok' } });
    return { id, type: 'restaurant' as const, verificationStatus: 'pending' as const, geocoded: geo.status === 'ok' };
  });
}

const DEFAULT_HOURS = [0, 1, 2, 3, 4, 5, 6].map((d) => ({ dayOfWeek: d, openMinute: 8 * 60, closeMinute: 20 * 60 }));

export async function registerOrganization(input: OrganizationRegistration): Promise<Registered> {
  const phones = cleanPhones(input.phones);
  const hours = input.hours ?? DEFAULT_HOURS;
  const passwordHash = input.password ? await hashPassword(input.password) : null;
  const geo = await geocode(input.address);
  return tx(async () => {
    const db = getDb();
    await assertPhonesFree(phones);
    const id = await db.prepare(`INSERT INTO rescuerelay_organizations (name, org_type, address, lat, lon, contact_name, phone, email, verification_status, after_hours, auto_call_consent,
      contact_consent, max_capacity, current_need, max_radius_miles, transport, storage_refrigerated, storage_freezer, storage_hot_holding, storage_dry, requires_allergen_info,
      currently_available, response_minutes, sim_behavior, sim_accept_quantity, created_at, geocode_status)
      VALUES (?,?,?,?,?,?,?,?, 'pending', ?,?,?,?,50,?,?,?,?,?,?,?,1,15,'accept',20,?,?)`).insert(
      input.name, input.orgType, input.address, geo.lat, geo.lon, input.contactName, phones[0], input.email,
      input.afterHours ? 1 : 0, input.callMe ? 1 : 0, input.contactConsent ? 1 : 0, input.maxCapacity, input.callRadiusMiles, input.transport,
      input.storage.refrigerated ? 1 : 0, input.storage.freezer ? 1 : 0, input.storage.hotHolding ? 1 : 0, input.storage.dry ? 1 : 0, input.requiresAllergenInfo ? 1 : 0,
      nowIso(), geo.status);
    for (const p of phones) await db.prepare('INSERT INTO rescuerelay_account_phones (organization_id, e164) VALUES (?,?)').run(id, p);
    if (passwordHash) await createLogin({ name: `${input.contactName} \u00b7 ${input.name}`, email: input.email, role: 'organization', organizationId: id, passwordHash });
    for (const c of new Set(input.categories)) await db.prepare('INSERT INTO rescuerelay_organization_food_preferences (organization_id, category) VALUES (?,?)').run(id, c);
    for (const h of hours) {
      if (h.closeMinute <= h.openMinute) throw badRequest('INVALID_HOURS', 'Closing time must be after opening time.');
      await db.prepare('INSERT INTO rescuerelay_organization_availability (organization_id, day_of_week, open_minute, close_minute) VALUES (?,?,?,?)').run(id, h.dayOfWeek, h.openMinute, h.closeMinute);
    }
    await logActivity({ donationId: null, type: 'account.registered', actor: 'Registration', simulated: false,
      message: `Organization "${input.name}" registered and is waiting for approval.`, data: { accountType: 'organization', organizationId: id, geocoded: geo.status === 'ok' } });
    return { id, type: 'organization' as const, verificationStatus: 'pending' as const, geocoded: geo.status === 'ok' };
  });
}

// ---------------------------------------------------------------- administration

export async function setRestaurantVerification(id: number, status: 'pending' | 'verified' | 'rejected', actorLabel: string): Promise<void> {
  await tx(async () => {
    const r = await getDb().prepare('SELECT name, geocode_status FROM rescuerelay_restaurants WHERE id = ?').get(id) as Row | undefined;
    if (!r) throw notFound('Restaurant');
    if (status === 'verified' && r.geocode_status === 'failed') throw conflict('NEEDS_COORDINATES', 'The address could not be located. Set coordinates before approving.');
    await getDb().prepare('UPDATE rescuerelay_restaurants SET verification_status = ? WHERE id = ?').run(status, id);
    await logActivity({ donationId: null, type: 'account.verified', actor: actorLabel, simulated: false, message: `${r.name} verification set to ${status}.`, data: { accountType: 'restaurant', restaurantId: id, status } });
  });
}

/** Accounts that have not been approved yet, for the administrator's queue. Phone numbers are masked. */
export async function listPendingAccounts() {
  const db = getDb();
  const rows = [
    ...(await db.prepare(`SELECT 'restaurant' AS type, id, name, address, contact_name, email, verification_status, geocode_status, created_at FROM rescuerelay_restaurants WHERE verification_status != 'verified'`).all()),
    ...(await db.prepare(`SELECT 'organization' AS type, id, name, address, contact_name, email, verification_status, geocode_status, created_at FROM rescuerelay_organizations WHERE verification_status != 'verified'`).all()),
  ].sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)));
  const out = [];
  for (const r of rows) {
    const phones = await listAccountPhones(r.type as AccountType, r.id);
    out.push({ type: r.type, id: r.id, name: r.name, address: r.address, contactName: r.contact_name, email: r.email, verificationStatus: r.verification_status, geocodeStatus: r.geocode_status, createdAt: r.created_at, phones });
  }
  return out;
}

export async function listAccountPhones(type: AccountType, id: number) {
  const rows = await getDb().prepare(`SELECT id, e164, label FROM rescuerelay_account_phones WHERE ${ownerColumn(type)} = ? ORDER BY id`).all(id);
  return rows.map((p) => ({ id: p.id as number, phone: p.e164 as string, masked: maskPhone(p.e164), label: p.label as string }));
}

export async function addAccountPhone(type: AccountType, id: number, phone: string, label = ''): Promise<void> {
  const [n] = cleanPhones([phone]);
  await tx(async () => {
    if (!await getDb().prepare(`SELECT 1 FROM ${table(type)} WHERE id = ?`).get(id)) throw notFound(type === 'restaurant' ? 'Restaurant' : 'Organization');
    await assertPhonesFree([n]);
    await getDb().prepare(`INSERT INTO rescuerelay_account_phones (${ownerColumn(type)}, e164, label) VALUES (?,?,?)`).run(id, n, label);
  });
}

export async function removeAccountPhone(phoneId: number): Promise<void> {
  await tx(async () => {
    const p = await getDb().prepare('SELECT restaurant_id, organization_id FROM rescuerelay_account_phones WHERE id = ?').get(phoneId) as Row | undefined;
    if (!p) throw notFound('Phone number');
    const owner = p.restaurant_id ? 'restaurant_id' : 'organization_id';
    const left = await getDb().prepare(`SELECT COUNT(*) c FROM rescuerelay_account_phones WHERE ${owner} = ?`).get(p.restaurant_id ?? p.organization_id) as Row;
    if (left.c <= 1) throw conflict('LAST_PHONE', 'An account needs at least one authorized phone number.');
    await getDb().prepare('DELETE FROM rescuerelay_account_phones WHERE id = ?').run(phoneId);
  });
}

/** Administrator fixes an address that could not be geocoded. */
export async function setCoordinates(type: AccountType, id: number, lat: number, lon: number): Promise<void> {
  if (!Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180 || (lat === 0 && lon === 0)) throw badRequest('INVALID_COORDINATES', 'Coordinates are not valid.');
  const res = await getDb().prepare(`UPDATE ${table(type)} SET lat = ?, lon = ?, geocode_status = 'manual' WHERE id = ?`).run(lat, lon, id);
  if (!res.changes) throw notFound(type === 'restaurant' ? 'Restaurant' : 'Organization');
}

/**
 * Gives every account that has no authorized phone yet its primary contact number (databases seeded before
 * authorized phones existed). Safe to run on every start; numbers already in use are skipped.
 */
export async function backfillAccountPhones(): Promise<number> {
  const db = getDb();
  let added = 0;
  for (const type of ['restaurant', 'organization'] as AccountType[]) {
    const rows = await db.prepare(`SELECT a.id, a.phone FROM ${table(type)} a WHERE NOT EXISTS (SELECT 1 FROM rescuerelay_account_phones p WHERE p.${ownerColumn(type)} = a.id)`).all();
    for (const r of rows) {
      const n = normalizePhone(r.phone);
      if (!n) continue;
      const res = await db.prepare(`INSERT INTO rescuerelay_account_phones (${ownerColumn(type)}, e164, label) VALUES (?,?,'Main line') ON CONFLICT (e164) DO NOTHING`).run(r.id, n);
      added += res.changes;
    }
  }
  return added;
}

// ---------------------------------------------------------------- sandbox accounts for the public demo line

const ALL_CATEGORIES = ['prepared_meals', 'produce', 'bakery', 'dairy', 'meat_protein', 'packaged_goods', 'beverages', 'desserts', 'other'];
/**
 * Accounts that unregistered callers (for example hackathon judges) use on the demo line. They have no phone numbers,
 * so nobody can reach them by calling from a number. The organizations are open around the clock so a demo donation
 * always finds someone, whatever time of day it is. Safe to run on every start.
 */
export async function ensureSandboxAccounts(anchor: { lat: number; lon: number }): Promise<void> {
  const db = getDb();
  await tx(async () => {
    if (!await db.prepare('SELECT 1 FROM rescuerelay_restaurants WHERE is_sandbox = 1').get()) {
      await db.prepare(`INSERT INTO rescuerelay_restaurants (name, contact_name, phone, email, address, lat, lon, created_at, verification_status, is_sandbox)
        VALUES ('Demo Kitchen (sandbox)', 'Demo Caller', '+10000000001', 'sandbox@rescuerelay.example', '123 Demo Street, Charlotte, NC (demo address)', ?, ?, ?, 'verified', 1)`).run(anchor.lat, anchor.lon, nowIso());
    }
    if (!await db.prepare('SELECT 1 FROM rescuerelay_organizations WHERE is_sandbox = 1').get()) {
      const orgs = [
        { name: 'Demo Pantry (sandbox)', type: 'food_bank', dLat: 0.009, dLon: 0.004, capacity: 200, qty: 30 },
        { name: 'Demo Shelter (sandbox)', type: 'shelter', dLat: -0.012, dLon: 0.008, capacity: 200, qty: 25 },
      ];
      for (const o of orgs) {
        const id = await db.prepare(`INSERT INTO rescuerelay_organizations (name, org_type, address, lat, lon, contact_name, phone, email, verification_status, after_hours, auto_call_consent, contact_consent,
          max_capacity, current_need, max_radius_miles, transport, storage_refrigerated, storage_freezer, storage_hot_holding, storage_dry, requires_allergen_info, currently_available,
          response_minutes, sim_behavior, sim_accept_quantity, created_at, is_sandbox)
          VALUES (?,?,?,?,?,'Demo Contact','+10000000002','sandbox-org@rescuerelay.example','verified',1,0,0,?,50,25,'own_vehicle',1,1,1,1,0,1,5,'accept',?,?,1)`)
          .insert(o.name, o.type, 'Demo address (sandbox)', anchor.lat + o.dLat, anchor.lon + o.dLon, o.capacity, o.qty, nowIso());
        for (const c of ALL_CATEGORIES) await db.prepare('INSERT INTO rescuerelay_organization_food_preferences (organization_id, category) VALUES (?,?)').run(id, c);
        for (let day = 0; day < 7; day++) await db.prepare('INSERT INTO rescuerelay_organization_availability (organization_id, day_of_week, open_minute, close_minute) VALUES (?,?,0,1440)').run(id, day);
      }
    }
  });
}

/** The sandbox account of a type, or null. */
export async function sandboxAccount(type: AccountType): Promise<{ id: number; name: string; contactName: string; address: string; phone: string } | null> {
  const r = await getDb().prepare(`SELECT id, name, contact_name, address, phone FROM ${table(type)} WHERE is_sandbox = 1 ORDER BY id LIMIT 1`).get();
  return r ? { id: r.id, name: r.name, contactName: r.contact_name, address: r.address, phone: r.phone } : null;
}

// ---------------------------------------------------------------- caller identification

export type Caller =
  | { kind: 'restaurant'; restaurantId: number; name: string; contactName: string; address: string; sandbox: boolean }
  | { kind: 'organization'; organizationId: number; name: string; contactName: string; sandbox: boolean }
  | { kind: 'unapproved'; accountType: AccountType; accountId: number; name: string; status: 'pending' | 'rejected' }
  | { kind: 'unknown' };

/**
 * Decides who is calling from the number they call from. Caller ID can be spoofed, so callers only get
 * what their account is entitled to and exact addresses are withheld until a claim (see the voice flows).
 * A missing, blocked or malformed number is always `unknown`.
 */
export async function identifyCaller(rawNumber: string | null | undefined): Promise<Caller> {
  const e164 = normalizePhone(rawNumber);
  if (!e164) return { kind: 'unknown' };
  const row = await getDb().prepare(`SELECT p.restaurant_id, p.organization_id,
      r.name rname, r.contact_name rcontact, r.address raddress, r.verification_status rstatus, r.is_sandbox rsandbox,
      o.name oname, o.contact_name ocontact, o.verification_status ostatus, o.is_sandbox osandbox
    FROM rescuerelay_account_phones p
    LEFT JOIN rescuerelay_restaurants r ON r.id = p.restaurant_id
    LEFT JOIN rescuerelay_organizations o ON o.id = p.organization_id
    WHERE p.e164 = ?`).get(e164) as Row | undefined;
  if (!row) return { kind: 'unknown' };
  if (row.restaurant_id) {
    if (row.rstatus !== 'verified') return { kind: 'unapproved', accountType: 'restaurant', accountId: row.restaurant_id, name: row.rname, status: row.rstatus };
    return { kind: 'restaurant', restaurantId: row.restaurant_id, name: row.rname, contactName: row.rcontact, address: row.raddress, sandbox: !!row.rsandbox };
  }
  if (row.ostatus !== 'verified') return { kind: 'unapproved', accountType: 'organization', accountId: row.organization_id, name: row.oname, status: row.ostatus };
  return { kind: 'organization', organizationId: row.organization_id, name: row.oname, contactName: row.ocontact, sandbox: !!row.osandbox };
}
