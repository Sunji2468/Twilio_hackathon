import { getDb, tx } from './connection';
import { demoPasswordHash } from '../passwords';
import { offsetPoint } from '../domain/geo';
import { localParts } from '../domain/availability';
import { config } from '../config';
import { normalizePhone } from '../domain/phone';

/** Charlotte-area anchor used for the schematic, fictional network. */
export const ANCHOR = { lat: 35.215, lon: -80.845 };
export const SCENARIO_RESTAURANT_NAME = 'Maple Street Kitchen';

const ALL_CATEGORIES = ['prepared_meals', 'produce', 'bakery', 'dairy', 'meat_protein', 'packaged_goods', 'beverages', 'desserts', 'other'];
const DAYS = [0, 1, 2, 3, 4, 5, 6];

/** UTC instant for a local wall-clock time `daysAgo` days before now. */
function localInstant(daysAgo: number, hour: number, minute: number): Date {
  const base = new Date(Date.now() - daysAgo * 86_400_000);
  let guess = new Date(Date.UTC(base.getUTCFullYear(), base.getUTCMonth(), base.getUTCDate(), hour + 5, minute));
  for (let i = 0; i < 3; i++) {
    const lp = localParts(guess, config.timezone);
    const diff = hour * 60 + minute - lp.minute;
    const wrapped = diff > 720 ? diff - 1440 : diff < -720 ? diff + 1440 : diff;
    if (wrapped === 0) break;
    guess = new Date(guess.getTime() + wrapped * 60_000);
  }
  return guess;
}
const plus = (d: Date, minutes: number) => new Date(d.getTime() + minutes * 60_000);

interface OrgSeed {
  name: string; type: string; address: string; at: { lat: number; lon: number }; contact: string; phone: string; email: string;
  verification?: string; afterHours?: boolean; autoCall?: boolean; contactConsent?: boolean; capacity: number; need: number; radius: number;
  transport: string; fridge?: boolean; freezer?: boolean; hot?: boolean; dry?: boolean; allergenInfo?: boolean; responseMin?: number;
  categories: string[]; hours: { days: number[]; open: number; close: number }[]; sim: string; simQty?: number;
}

export async function seedDatabase(): Promise<void> {
  const db = getDb();
  const exists = await db.prepare('SELECT COUNT(*) c FROM rescuerelay_restaurants').get() as { c: number };
  if (exists.c > 0) return;
  const nowIso = new Date().toISOString();

  await tx(async () => {
    await db.prepare("INSERT INTO rescuerelay_settings (key, value) VALUES ('clock_mode', 'real') ON CONFLICT(key) DO UPDATE SET value = excluded.value").run();
    const M = ANCHOR;

    // ---------- Restaurants ----------
    const restaurants: { name: string; contact: string; phone: string; address: string; at: { lat: number; lon: number } }[] = [
      { name: SCENARIO_RESTAURANT_NAME, contact: 'Dana Whitfield', phone: '(704) 555-0111', address: '412 Maple St, Charlotte, NC (fictional)', at: M },
      { name: 'Queen City Bakehouse', contact: 'Marcus Bell', phone: '(704) 555-0112', address: '88 Trade Ave, Charlotte, NC (fictional)', at: offsetPoint(M.lat, M.lon, 8, 60) },
      { name: 'NoDa Noodle Co.', contact: 'Priya Raman', phone: '(704) 555-0113', address: '21 Arts Row, Charlotte, NC (fictional)', at: offsetPoint(M.lat, M.lon, 4.5, 20) },
      { name: 'Plaza Midwood Taqueria', contact: 'Luis Ortega', phone: '(704) 555-0114', address: '905 Central Way, Charlotte, NC (fictional)', at: offsetPoint(M.lat, M.lon, 3, 100) },
      { name: 'Dilworth Dumpling House', contact: 'Mei Chen', phone: '(704) 555-0115', address: '17 East Blvd, Charlotte, NC (fictional)', at: offsetPoint(M.lat, M.lon, 2, 180) },
      { name: 'Uptown Harvest Table', contact: 'Jordan Pike', phone: '(704) 555-0116', address: '300 Tryon Plaza, Charlotte, NC (fictional)', at: offsetPoint(M.lat, M.lon, 1.5, 0) },
      { name: 'Southpark Smokehouse', contact: 'Tamika Reed', phone: '(704) 555-0117', address: '6200 Fairview Loop, Charlotte, NC (fictional)', at: offsetPoint(M.lat, M.lon, 6, 200) },
    ];
    const restIds: number[] = [];
    for (const r of restaurants) {
      restIds.push(await db.prepare("INSERT INTO rescuerelay_restaurants (name, contact_name, phone, email, address, lat, lon, created_at, verification_status) VALUES (?,?,?,?,?,?,?,?,'verified')")
        .insert(r.name, r.contact, r.phone, `contact@${r.name.toLowerCase().replace(/[^a-z]+/g, '')}.example`, r.address, r.at.lat, r.at.lon, nowIso));
    }

    // ---------- Organizations ----------
    const hot = ['prepared_meals', 'meat_protein', 'desserts', 'bakery', 'packaged_goods', 'beverages'];
    const orgs: OrgSeed[] = [
      // Late-night scenario cast, in order of distance from Maple Street Kitchen.
      { name: 'Eastside Community Shelter', type: 'shelter', address: '55 Pine St (fictional)', at: offsetPoint(M.lat, M.lon, 1.2, 30), contact: 'Rosa Alvarez', phone: '(704) 555-0201', email: 'intake@eastside.example',
        verification: 'verified', afterHours: false, autoCall: true, contactConsent: true, capacity: 40, need: 60, radius: 10, transport: 'own_vehicle', fridge: true, hot: true, responseMin: 10,
        categories: hot, hours: [{ days: DAYS, open: 7 * 60, close: 20 * 60 }], sim: 'accept', simQty: 20 },
      { name: 'Hope Food Pantry', type: 'food_bank', address: '8 Grace Ct (fictional)', at: offsetPoint(M.lat, M.lon, 1.8, 110), contact: 'Walter Greene', phone: '(704) 555-0202', email: 'pantry@hope.example',
        verification: 'verified', afterHours: true, autoCall: true, contactConsent: true, capacity: 80, need: 70, radius: 10, transport: 'own_vehicle', fridge: true, freezer: true, dry: true, responseMin: 10,
        categories: ['produce', 'packaged_goods', 'bakery', 'dairy'], hours: [{ days: DAYS, open: 8 * 60, close: 22 * 60 }], sim: 'accept', simQty: 30 },
      { name: 'Westside Community Kitchen', type: 'community_kitchen', address: '230 Oak Ave (fictional)', at: offsetPoint(M.lat, M.lon, 2.1, 200), contact: 'Beatrice Cole', phone: '(704) 555-0203', email: 'kitchen@westside.example',
        verification: 'verified', afterHours: false, autoCall: true, contactConsent: true, capacity: 40, need: 85, radius: 10, transport: 'volunteer_drivers', fridge: true, hot: true, responseMin: 12,
        categories: hot, hours: [{ days: DAYS, open: 10 * 60, close: 1440 }], sim: 'decline_transport' },
      { name: 'Night Outreach Collective', type: 'nonprofit', address: '14 Union Alley (fictional)', at: offsetPoint(M.lat, M.lon, 2.3, 290), contact: 'Andre Washington', phone: '(704) 555-0204', email: 'night@outreach.example',
        verification: 'verified', afterHours: true, autoCall: true, contactConsent: true, capacity: 30, need: 90, radius: 12, transport: 'own_vehicle', fridge: true, hot: true, responseMin: 12,
        categories: hot, hours: [{ days: DAYS, open: 20 * 60, close: 6 * 60 }], sim: 'accept', simQty: 25 },
      { name: 'Helping Hands Network', type: 'volunteer_network', address: '71 Laurel Rd (fictional)', at: offsetPoint(M.lat, M.lon, 3.4, 340), contact: 'Gwen Tate', phone: '(704) 555-0205', email: 'dispatch@helpinghands.example',
        verification: 'verified', afterHours: true, autoCall: true, contactConsent: true, capacity: 30, need: 75, radius: 12, transport: 'volunteer_drivers', fridge: true, hot: true, responseMin: 20,
        categories: hot, hours: [{ days: DAYS, open: 9 * 60, close: 17 * 60 }], sim: 'accept', simQty: 20 },
      // Wider network.
      { name: 'Uptown Harvest Food Bank', type: 'food_bank', address: '600 Brevard St (fictional)', at: offsetPoint(M.lat, M.lon, 7, 10), contact: 'Helen Frost', phone: '(704) 555-0206', email: 'ops@uptownharvest.example',
        verification: 'verified', afterHours: false, autoCall: true, contactConsent: false, capacity: 150, need: 50, radius: 15, transport: 'none', fridge: true, freezer: true, dry: true, allergenInfo: true,
        categories: ALL_CATEGORIES, hours: [{ days: [1, 2, 3, 4, 5], open: 8 * 60, close: 16 * 60 }], sim: 'decline_transport' },
      { name: 'NoDa Neighbors Pantry', type: 'nonprofit', address: '3 Mill St (fictional)', at: offsetPoint(M.lat, M.lon, 8, 70), contact: 'Sam Ortiz', phone: '(704) 555-0207', email: 'hello@nodaneighbors.example',
        verification: 'verified', afterHours: false, autoCall: true, contactConsent: true, capacity: 45, need: 65, radius: 12, transport: 'volunteer_drivers', fridge: true, dry: true,
        categories: ['produce', 'bakery', 'dairy', 'packaged_goods'], hours: [{ days: DAYS, open: 9 * 60, close: 18 * 60 }], sim: 'accept', simQty: 20 },
      { name: 'Plaza Midwood Meals Collective', type: 'volunteer_network', address: '44 Commonwealth Pl (fictional)', at: offsetPoint(M.lat, M.lon, 9, 120), contact: 'Kira Nolan', phone: '(704) 555-0208', email: 'team@pmmeals.example',
        verification: 'verified', afterHours: true, autoCall: true, contactConsent: true, capacity: 50, need: 80, radius: 15, transport: 'own_vehicle', fridge: true, hot: true,
        categories: hot, hours: [{ days: DAYS, open: 17 * 60, close: 23 * 60 }], sim: 'no_answer' },
      { name: 'Dilworth Family Shelter', type: 'shelter', address: '120 Park Dr (fictional)', at: offsetPoint(M.lat, M.lon, 7.5, 170), contact: 'Ruth Abernathy', phone: '(704) 555-0209', email: 'office@dilworthshelter.example',
        verification: 'verified', afterHours: true, autoCall: true, contactConsent: true, capacity: 60, need: 88, radius: 15, transport: 'own_vehicle', fridge: true, freezer: true, hot: true, dry: true,
        categories: ALL_CATEGORIES, hours: [{ days: DAYS, open: 0, close: 1440 }], sim: 'accept', simQty: 40 },
      { name: 'Carolina Gleaners Volunteers', type: 'volunteer_network', address: '9 Farm Market Rd (fictional)', at: offsetPoint(M.lat, M.lon, 11, 240), contact: 'Eli Brooks', phone: '(704) 555-0210', email: 'join@gleaners.example',
        verification: 'pending', afterHours: true, autoCall: true, contactConsent: false, capacity: 25, need: 40, radius: 15, transport: 'volunteer_drivers', fridge: false, dry: true,
        categories: ['produce', 'bakery', 'packaged_goods'], hours: [{ days: DAYS, open: 8 * 60, close: 20 * 60 }], sim: 'accept', simQty: 10 },
      { name: 'South Park Refuge House', type: 'shelter', address: '2100 Sharon Rd (fictional)', at: offsetPoint(M.lat, M.lon, 12, 210), contact: 'Doris Kim', phone: '(704) 555-0211', email: 'front@refugehouse.example',
        verification: 'verified', afterHours: true, autoCall: false, contactConsent: true, capacity: 35, need: 55, radius: 15, transport: 'own_vehicle', fridge: true, hot: true,
        categories: hot, hours: [{ days: DAYS, open: 0, close: 1440 }], sim: 'accept', simQty: 15 },
    ];
    const orgIds: number[] = [];
    for (const o of orgs) {
      const id = await db.prepare(`INSERT INTO rescuerelay_organizations (name, org_type, address, lat, lon, contact_name, phone, email, verification_status, after_hours, auto_call_consent, contact_consent,
        max_capacity, current_need, max_radius_miles, transport, storage_refrigerated, storage_freezer, storage_hot_holding, storage_dry, requires_allergen_info, currently_available,
        response_minutes, sim_behavior, sim_accept_quantity, created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,1,?,?,?,?)`).insert(
        o.name, o.type, o.address, o.at.lat, o.at.lon, o.contact, o.phone, o.email, o.verification ?? 'verified', o.afterHours ? 1 : 0, o.autoCall === false ? 0 : 1, o.contactConsent ? 1 : 0,
        o.capacity, o.need, o.radius, o.transport, o.fridge ? 1 : 0, o.freezer ? 1 : 0, o.hot ? 1 : 0, o.dry === false ? 0 : 1, o.allergenInfo ? 1 : 0, o.responseMin ?? 15, o.sim, o.simQty ?? 20, nowIso);
      for (const c of o.categories) await db.prepare('INSERT INTO rescuerelay_organization_food_preferences (organization_id, category) VALUES (?,?)').run(id, c);
      for (const h of o.hours) for (const day of h.days) await db.prepare('INSERT INTO rescuerelay_organization_availability (organization_id, day_of_week, open_minute, close_minute) VALUES (?,?,?,?)').run(id, day, h.open, h.close);
      orgIds.push(id);
    }

    // ---------- Authorized phone numbers (the system identifies callers from these) ----------
    for (const [i, r] of restaurants.entries()) await db.prepare('INSERT INTO rescuerelay_account_phones (restaurant_id, e164, label) VALUES (?,?,?)').run(restIds[i], normalizePhone(r.phone), 'Main line');
    for (const [i, o] of orgs.entries()) await db.prepare('INSERT INTO rescuerelay_account_phones (organization_id, e164, label) VALUES (?,?,?)').run(orgIds[i], normalizePhone(o.phone), 'Main line');

    // ---------- Users (demo switcher; no real authentication) ----------
    const addUser = db.prepare('INSERT INTO rescuerelay_users (name, email, role, restaurant_id, organization_id, created_at, password_hash) VALUES (?,?,?,?,?,?,?)');
    const demoHash = await demoPasswordHash();
    await addUser.run('Platform Admin (demo)', 'admin@rescuerelay.example', 'admin', null, null, nowIso, null);
    for (const [i, r] of restaurants.entries()) await addUser.run(`${r.contact} · ${r.name}`, `restaurant${i + 1}@rescuerelay.example`, 'restaurant', restIds[i], null, nowIso, demoHash);
    for (const [i, o] of orgs.entries()) await addUser.run(`${o.contact} · ${o.name}`, `org${i + 1}@rescuerelay.example`, 'organization', null, orgIds[i], nowIso, demoHash);

    // ---------- Historical donations ----------
    const insDon = db.prepare(`INSERT INTO rescuerelay_donations (ref, restaurant_id, contact_name, contact_phone, pickup_address, lat, lon, source, status, tracking_unit, total_quantity, pickup_deadline,
      unmatched_reason, cancel_reason, search_radius_miles, is_simulated, first_match_at, completed_at, created_at, updated_at, review_reasons, warnings, pickup_instructions)
      VALUES (?,?,?,?,?,?,?,'seed',?, 'meals',?,?,?,?,?,1,?,?,?,?,?,?,?)`);
    const insItem = db.prepare(`INSERT INTO rescuerelay_donation_items (donation_id, name, category, quantity, unit, servings, packaging, prepared_at, storage_method, handling_history, allergen_status, allergens)
      VALUES (?,?,?,?, 'meals', ?, 'trays', ?, ?, ?, ?, ?)`);
    const insLog = db.prepare('INSERT INTO rescuerelay_activity_logs (donation_id, type, actor, message, data, is_simulated, created_at) VALUES (?,?,?,?,?,1,?)');
    const insMatch = db.prepare(`INSERT INTO rescuerelay_donation_matches (donation_id, organization_id, eligible, rank, score, distance_miles, exclusion_codes, explanation, call_status, accepted_quantity, search_radius_miles, created_at, updated_at)
      VALUES (?,?,1,?,?,?, '[]', 'Seeded demonstration record.', ?, ?, 5, ?, ?)`);
    const insRes = db.prepare(`INSERT INTO rescuerelay_reservations (donation_id, organization_id, quantity, collected_quantity, status, expires_at, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?)`);
    let codeN = 0;
    const insPick = db.prepare(`INSERT INTO rescuerelay_pickups (reservation_id, donation_id, organization_id, status, confirmation_code, estimated_pickup_at, pickup_contact, handover_confirmed_at, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?)`);

    interface Hist {
      rest: number; status: string; created: Date; qty: number; category: string; item: string; org?: number; collected?: number; reservedStatus?: string;
      deadlineMin?: number; reason?: string; cancel?: string; review?: string[]; storage?: string; unitsMatched?: { org: number; qty: number }[];
    }
    const addHist = async (h: Hist): Promise<number> => {
      const r = restaurants[h.rest]; const created = h.created;
      const deadline = h.deadlineMin !== undefined ? plus(created, h.deadlineMin) : plus(created, 120);
      const isDone = ['completed', 'partially_completed'].includes(h.status);
      const firstMatch = h.org !== undefined ? plus(created, 4) : null;
      const completedAt = isDone ? plus(created, 55) : null;
      const id = await insDon.insert(null, restIds[h.rest], r.contact, r.phone, r.address, r.at.lat, r.at.lon, h.status, h.qty, deadline.toISOString(), h.reason ?? null, h.cancel ?? null, 5,
        firstMatch?.toISOString() ?? null, completedAt?.toISOString() ?? null, created.toISOString(), (completedAt ?? created).toISOString(),
        JSON.stringify(h.review ?? []), '[]', 'Use the rear loading door.');
      await db.prepare('UPDATE rescuerelay_donations SET ref = ? WHERE id = ?').run(`RR-${1000 + id}`, id);
      await insItem.run(id, h.item, h.category, h.qty, h.qty, plus(created, -90).toISOString(), h.storage ?? 'hot_held', 'Held per restaurant procedure (seed data)', 'none', '[]');
      await insLog.run(id, 'donation.created', 'Seed data', `Donation information collected: ${h.qty} meals registered.`, '{"seed":true}', created.toISOString());
      const matchesToMake = h.unitsMatched ?? (h.org !== undefined ? [{ org: h.org, qty: h.collected ?? h.qty }] : []);
      for (const [idx, m] of matchesToMake.entries()) {
        const oid = orgIds[m.org];
        const finished = isDone;
        const status = h.reservedStatus ?? (finished ? 'collected' : 'confirmed');
        const resId = await insRes.insert(id, oid, m.qty, finished ? m.qty : null, status, status === 'reserved' ? plus(new Date(), 25).toISOString() : null, plus(created, 4 + idx).toISOString(), (completedAt ?? plus(created, 8)).toISOString());
        const pstatus = finished ? 'completed' : status === 'reserved' ? 'awaiting_confirmation' : 'confirmed';
        await insPick.run(resId, id, oid, pstatus, `SEED${String(++codeN).padStart(2, '0')}${String.fromCharCode(65 + (codeN % 20))}${String.fromCharCode(66 + (codeN % 18))}`, plus(created, 35).toISOString(), orgs[m.org].contact, finished ? completedAt!.toISOString() : null, plus(created, 4 + idx).toISOString(), (completedAt ?? plus(created, 8)).toISOString());
        await insMatch.run(id, oid, idx + 1, 80 - idx * 5, 2.5 + idx, status === 'reserved' ? 'accepted' : 'accepted', m.qty, plus(created, 3).toISOString(), plus(created, 4).toISOString());
        await insLog.run(id, 'reservation.created', 'Seed data', `${orgs[m.org].name} reserved ${m.qty} unit(s).`, '{"seed":true}', plus(created, 4 + idx).toISOString());
        if (finished) await insLog.run(id, 'pickup.handover_completed', 'Seed data', `Handover completed: ${orgs[m.org].name} collected ${m.qty} unit(s).`, '{"seed":true}', completedAt!.toISOString());
      }
      if (['expired', 'unmatched', 'cancelled'].includes(h.status)) {
        const type = h.status === 'expired' ? 'donation.expired' : h.status === 'cancelled' ? 'donation.cancelled' : 'matching.unmatched';
        await insLog.run(id, type, 'Seed data', `Donation ${h.status}. ${h.reason ?? h.cancel ?? ''}`, '{"seed":true}', plus(created, 30).toISOString());
      }
      return id;
    };

    // Completed rescues in the past two weeks, mostly evenings.
    await addHist({ rest: 0, status: 'completed', created: localInstant(1, 22, 40), qty: 38, category: 'prepared_meals', item: 'Braised short rib & polenta', org: 3 });
    await addHist({ rest: 3, status: 'completed', created: localInstant(2, 21, 15), qty: 30, category: 'prepared_meals', item: 'Chicken tinga tacos (family trays)', org: 4 });
    await addHist({ rest: 1, status: 'completed', created: localInstant(2, 19, 5), qty: 55, category: 'bakery', item: 'Assorted breads & rolls', org: 1, storage: 'room_temperature' });
    await addHist({ rest: 4, status: 'completed', created: localInstant(3, 23, 10), qty: 24, category: 'prepared_meals', item: 'Vegetable dumplings', org: 3 });
    await addHist({ rest: 5, status: 'completed', created: localInstant(4, 20, 30), qty: 42, category: 'prepared_meals', item: 'Harvest grain bowls', org: 8, storage: 'refrigerated' });
    await addHist({ rest: 2, status: 'completed', created: localInstant(5, 22, 5), qty: 28, category: 'prepared_meals', item: 'Sesame noodles', org: 2 });
    await addHist({ rest: 6, status: 'completed', created: localInstant(6, 21, 50), qty: 60, category: 'meat_protein', item: 'Smoked pulled pork', org: 8 });
    await addHist({ rest: 0, status: 'completed', created: localInstant(8, 23, 20), qty: 36, category: 'prepared_meals', item: 'Roasted vegetable lasagna', org: 4 });
    await addHist({ rest: 1, status: 'completed', created: localInstant(9, 18, 40), qty: 70, category: 'bakery', item: 'Day-old pastries', org: 6, storage: 'room_temperature' });
    await addHist({ rest: 5, status: 'completed', created: localInstant(11, 20, 15), qty: 33, category: 'produce', item: 'Prepped salad greens', org: 1, storage: 'refrigerated' });
    // Partially completed: only part collected before the deadline.
    const pc = await addHist({ rest: 3, status: 'partially_completed', created: localInstant(7, 22, 0), qty: 50, category: 'prepared_meals', item: 'Rice & beans', unitsMatched: [{ org: 3, qty: 30 }] });
    await db.prepare(`UPDATE rescuerelay_donations SET unmatched_reason = 'Pickup deadline passed before all food was collected' WHERE id = ?`).run(pc);
    // Expired / unmatched / cancelled.
    await addHist({ rest: 6, status: 'expired', created: localInstant(3, 23, 45), qty: 40, category: 'prepared_meals', item: 'BBQ chicken plates', deadlineMin: 45, reason: 'No eligible organizations within 15 miles at the time (closed or lacking hot storage)' });
    await addHist({ rest: 2, status: 'expired', created: localInstant(10, 22, 30), qty: 20, category: 'prepared_meals', item: 'Pad see ew', deadlineMin: 40, reason: 'Pickup deadline passed without a confirmed match' });
    await addHist({ rest: 4, status: 'cancelled', created: localInstant(1, 21, 0), qty: 18, category: 'prepared_meals', item: 'Pork buns', cancel: 'Restaurant sold remaining stock' });

    // Active records relative to real time (they expire naturally if the app is left running).
    const t0 = new Date();
    await addHist({ rest: 4, status: 'partially_matched', created: plus(t0, -20), qty: 36, category: 'prepared_meals', item: 'Dumpling platters', deadlineMin: 200, unitsMatched: [{ org: 8, qty: 14 }] });
    await addHist({ rest: 1, status: 'needs_review', created: plus(t0, -10), qty: 30, category: 'bakery', item: 'Mixed pastries (storage not recorded)', deadlineMin: 240, storage: 'unknown',
      review: ['Storage method unknown for "Mixed pastries (storage not recorded)". An operator must review before recipients are contacted.'] });
    await addHist({ rest: 6, status: 'unmatched', created: plus(t0, -30), qty: 25, category: 'meat_protein', item: 'Brisket trays', deadlineMin: 150,
      reason: 'No eligible organizations within 15 miles. Main exclusion reasons: closed (4), no capacity (1), no transport (1).' });
  });
}
