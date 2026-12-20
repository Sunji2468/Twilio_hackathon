export interface Migration { id: number; name: string; sql: string }

export const migrations: Migration[] = [
  {
    id: 1,
    name: 'initial_schema',
    sql: `
CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);

CREATE TABLE users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  email TEXT NOT NULL UNIQUE,
  role TEXT NOT NULL CHECK (role IN ('restaurant','organization','admin')),
  restaurant_id INTEGER REFERENCES restaurants(id),
  organization_id INTEGER REFERENCES organizations(id),
  created_at TEXT NOT NULL
);

CREATE TABLE restaurants (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  contact_name TEXT NOT NULL,
  phone TEXT NOT NULL,
  email TEXT,
  address TEXT NOT NULL,
  lat REAL NOT NULL,
  lon REAL NOT NULL,
  active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL
);

CREATE TABLE organizations (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  org_type TEXT NOT NULL,
  address TEXT NOT NULL,
  lat REAL NOT NULL,
  lon REAL NOT NULL,
  contact_name TEXT NOT NULL,
  phone TEXT NOT NULL,
  email TEXT,
  verification_status TEXT NOT NULL DEFAULT 'pending' CHECK (verification_status IN ('pending','verified','rejected')),
  after_hours INTEGER NOT NULL DEFAULT 0,
  auto_call_consent INTEGER NOT NULL DEFAULT 0,
  contact_consent INTEGER NOT NULL DEFAULT 0,
  max_capacity INTEGER NOT NULL DEFAULT 0,
  current_need INTEGER NOT NULL DEFAULT 50,
  max_radius_miles REAL NOT NULL DEFAULT 10,
  transport TEXT NOT NULL DEFAULT 'none' CHECK (transport IN ('own_vehicle','volunteer_drivers','none')),
  storage_refrigerated INTEGER NOT NULL DEFAULT 0,
  storage_freezer INTEGER NOT NULL DEFAULT 0,
  storage_hot_holding INTEGER NOT NULL DEFAULT 0,
  storage_dry INTEGER NOT NULL DEFAULT 1,
  requires_allergen_info INTEGER NOT NULL DEFAULT 0,
  currently_available INTEGER NOT NULL DEFAULT 1,
  response_minutes INTEGER NOT NULL DEFAULT 15,
  sim_behavior TEXT NOT NULL DEFAULT 'accept',
  sim_accept_quantity INTEGER NOT NULL DEFAULT 20,
  created_at TEXT NOT NULL
);

CREATE TABLE organization_availability (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  organization_id INTEGER NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  day_of_week INTEGER NOT NULL CHECK (day_of_week BETWEEN 0 AND 6),
  open_minute INTEGER NOT NULL CHECK (open_minute BETWEEN 0 AND 1439),
  close_minute INTEGER NOT NULL CHECK (close_minute BETWEEN 0 AND 1440)
);
CREATE INDEX idx_availability_org ON organization_availability(organization_id);

CREATE TABLE organization_food_preferences (
  organization_id INTEGER NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  category TEXT NOT NULL,
  PRIMARY KEY (organization_id, category)
);

CREATE TABLE voice_calls (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  external_call_id TEXT UNIQUE,
  donation_id INTEGER REFERENCES donations(id),
  direction TEXT NOT NULL CHECK (direction IN ('inbound','outbound')),
  party_type TEXT NOT NULL CHECK (party_type IN ('restaurant','organization')),
  restaurant_id INTEGER REFERENCES restaurants(id),
  organization_id INTEGER REFERENCES organizations(id),
  party_name TEXT NOT NULL,
  status TEXT NOT NULL,
  started_at TEXT NOT NULL,
  ended_at TEXT,
  summary TEXT,
  structured_response TEXT,
  accepted_quantity INTEGER,
  estimated_pickup_at TEXT,
  failure_reason TEXT,
  is_simulated INTEGER NOT NULL DEFAULT 1,
  provider TEXT NOT NULL DEFAULT 'mock'
);
CREATE INDEX idx_calls_donation ON voice_calls(donation_id);

CREATE TABLE donations (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ref TEXT UNIQUE,
  restaurant_id INTEGER NOT NULL REFERENCES restaurants(id),
  contact_name TEXT NOT NULL,
  contact_phone TEXT NOT NULL,
  pickup_address TEXT NOT NULL,
  lat REAL NOT NULL,
  lon REAL NOT NULL,
  source TEXT NOT NULL CHECK (source IN ('manual','voice','voice_simulated','seed')),
  source_event_id TEXT UNIQUE,
  call_id INTEGER REFERENCES voice_calls(id),
  status TEXT NOT NULL,
  tracking_unit TEXT NOT NULL DEFAULT 'meals',
  total_quantity INTEGER NOT NULL,
  pickup_deadline TEXT NOT NULL,
  special_handling TEXT,
  pickup_instructions TEXT,
  notes TEXT,
  review_reasons TEXT NOT NULL DEFAULT '[]',
  warnings TEXT NOT NULL DEFAULT '[]',
  unmatched_reason TEXT,
  cancel_reason TEXT,
  search_radius_miles REAL NOT NULL DEFAULT 5,
  is_simulated INTEGER NOT NULL DEFAULT 0,
  first_match_at TEXT,
  completed_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX idx_donations_status ON donations(status);
CREATE INDEX idx_donations_restaurant ON donations(restaurant_id);

CREATE TABLE donation_items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  donation_id INTEGER NOT NULL REFERENCES donations(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  description TEXT,
  category TEXT NOT NULL,
  quantity REAL NOT NULL CHECK (quantity > 0),
  unit TEXT NOT NULL,
  servings INTEGER,
  packaging TEXT NOT NULL DEFAULT 'unknown',
  prepared_at TEXT,
  storage_method TEXT NOT NULL DEFAULT 'unknown',
  handling_history TEXT,
  allergen_status TEXT NOT NULL DEFAULT 'unknown' CHECK (allergen_status IN ('listed','none','unknown')),
  allergens TEXT NOT NULL DEFAULT '[]'
);
CREATE INDEX idx_items_donation ON donation_items(donation_id);

CREATE TABLE donation_matches (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  donation_id INTEGER NOT NULL REFERENCES donations(id) ON DELETE CASCADE,
  organization_id INTEGER NOT NULL REFERENCES organizations(id),
  eligible INTEGER NOT NULL,
  rank INTEGER,
  score INTEGER,
  score_breakdown TEXT,
  distance_miles REAL NOT NULL,
  estimated_arrival TEXT,
  exclusion_codes TEXT NOT NULL DEFAULT '[]',
  explanation TEXT NOT NULL,
  call_status TEXT NOT NULL DEFAULT 'not_called',
  response_reason TEXT,
  accepted_quantity INTEGER,
  last_call_id INTEGER REFERENCES voice_calls(id),
  search_radius_miles REAL NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (donation_id, organization_id)
);

CREATE TABLE reservations (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  donation_id INTEGER NOT NULL REFERENCES donations(id) ON DELETE CASCADE,
  organization_id INTEGER NOT NULL REFERENCES organizations(id),
  quantity INTEGER NOT NULL CHECK (quantity > 0),
  collected_quantity INTEGER,
  status TEXT NOT NULL CHECK (status IN ('reserved','confirmed','collected','released','expired')),
  expires_at TEXT,
  release_reason TEXT,
  event_id TEXT UNIQUE,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX idx_res_donation ON reservations(donation_id, status);
CREATE INDEX idx_res_org ON reservations(organization_id, status);

CREATE TABLE pickups (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  reservation_id INTEGER NOT NULL UNIQUE REFERENCES reservations(id) ON DELETE CASCADE,
  donation_id INTEGER NOT NULL REFERENCES donations(id) ON DELETE CASCADE,
  organization_id INTEGER NOT NULL REFERENCES organizations(id),
  status TEXT NOT NULL,
  confirmation_code TEXT NOT NULL UNIQUE,
  estimated_pickup_at TEXT,
  pickup_contact TEXT,
  cancel_reason TEXT,
  handover_confirmed_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE call_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  call_id INTEGER NOT NULL REFERENCES voice_calls(id) ON DELETE CASCADE,
  event_id TEXT UNIQUE,
  type TEXT NOT NULL,
  payload TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL
);

CREATE TABLE processed_events (
  event_id TEXT PRIMARY KEY,
  operation TEXT NOT NULL,
  result TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE activity_logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  donation_id INTEGER REFERENCES donations(id) ON DELETE CASCADE,
  type TEXT NOT NULL,
  actor TEXT NOT NULL,
  message TEXT NOT NULL,
  data TEXT NOT NULL DEFAULT '{}',
  is_simulated INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);
CREATE INDEX idx_activity_donation ON activity_logs(donation_id, id);

CREATE TABLE notifications (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  restaurant_id INTEGER REFERENCES restaurants(id),
  organization_id INTEGER REFERENCES organizations(id),
  donation_id INTEGER REFERENCES donations(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  body TEXT NOT NULL,
  read INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);
`,
  },
  {
    id: 2,
    name: 'pickup_tracking',
    sql: `
-- One row per issued pickup link. Only a SHA-256 hash of the access token is stored.
CREATE TABLE tracking_sessions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  pickup_id INTEGER NOT NULL REFERENCES pickups(id) ON DELETE CASCADE,
  donation_id INTEGER NOT NULL REFERENCES donations(id) ON DELETE CASCADE,
  organization_id INTEGER NOT NULL REFERENCES organizations(id),
  token_hash TEXT NOT NULL UNIQUE,
  status TEXT NOT NULL CHECK (status IN ('created','active','paused','stopped','closed','expired')),
  simulated INTEGER NOT NULL DEFAULT 0,
  issued_by TEXT NOT NULL,
  consent_at TEXT,
  gps_state TEXT,
  started_at TEXT,
  last_position_at TEXT,
  closed_at TEXT,
  close_reason TEXT,
  expires_at TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX idx_tracking_pickup ON tracking_sessions(pickup_id, status);
CREATE INDEX idx_tracking_donation ON tracking_sessions(donation_id);

-- Short rolling trail only (see config.tracking.maxTrailPoints); purged after the session ends.
CREATE TABLE tracking_positions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  session_id INTEGER NOT NULL REFERENCES tracking_sessions(id) ON DELETE CASCADE,
  lat REAL NOT NULL,
  lon REAL NOT NULL,
  accuracy_m REAL NOT NULL,
  heading REAL,
  speed_mps REAL,
  recorded_at TEXT NOT NULL,
  received_at TEXT NOT NULL,
  source TEXT NOT NULL CHECK (source IN ('gps','simulated'))
);
CREATE INDEX idx_positions_session ON tracking_positions(session_id, id);
`,
  },
];

