-- CreateTable
CREATE TABLE "rescuerelay_settings" (
    "key" TEXT NOT NULL,
    "value" TEXT NOT NULL,

    CONSTRAINT "rescuerelay_settings_pkey" PRIMARY KEY ("key")
);

-- CreateTable
CREATE TABLE "rescuerelay_users" (
    "id" SERIAL NOT NULL,
    "name" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "role" TEXT NOT NULL,
    "restaurant_id" INTEGER,
    "organization_id" INTEGER,
    "created_at" TEXT NOT NULL,

    CONSTRAINT "rescuerelay_users_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "rescuerelay_restaurants" (
    "id" SERIAL NOT NULL,
    "name" TEXT NOT NULL,
    "contact_name" TEXT NOT NULL,
    "phone" TEXT NOT NULL,
    "email" TEXT,
    "address" TEXT NOT NULL,
    "lat" DOUBLE PRECISION NOT NULL,
    "lon" DOUBLE PRECISION NOT NULL,
    "active" INTEGER NOT NULL DEFAULT 1,
    "created_at" TEXT NOT NULL,
    "verification_status" TEXT NOT NULL DEFAULT 'pending',
    "geocode_status" TEXT NOT NULL DEFAULT 'ok',
    "is_sandbox" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "rescuerelay_restaurants_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "rescuerelay_organizations" (
    "id" SERIAL NOT NULL,
    "name" TEXT NOT NULL,
    "org_type" TEXT NOT NULL,
    "address" TEXT NOT NULL,
    "lat" DOUBLE PRECISION NOT NULL,
    "lon" DOUBLE PRECISION NOT NULL,
    "contact_name" TEXT NOT NULL,
    "phone" TEXT NOT NULL,
    "email" TEXT,
    "verification_status" TEXT NOT NULL DEFAULT 'pending',
    "after_hours" INTEGER NOT NULL DEFAULT 0,
    "auto_call_consent" INTEGER NOT NULL DEFAULT 0,
    "contact_consent" INTEGER NOT NULL DEFAULT 0,
    "max_capacity" INTEGER NOT NULL DEFAULT 0,
    "current_need" INTEGER NOT NULL DEFAULT 50,
    "max_radius_miles" DOUBLE PRECISION NOT NULL DEFAULT 10,
    "transport" TEXT NOT NULL DEFAULT 'none',
    "storage_refrigerated" INTEGER NOT NULL DEFAULT 0,
    "storage_freezer" INTEGER NOT NULL DEFAULT 0,
    "storage_hot_holding" INTEGER NOT NULL DEFAULT 0,
    "storage_dry" INTEGER NOT NULL DEFAULT 1,
    "requires_allergen_info" INTEGER NOT NULL DEFAULT 0,
    "currently_available" INTEGER NOT NULL DEFAULT 1,
    "response_minutes" INTEGER NOT NULL DEFAULT 15,
    "sim_behavior" TEXT NOT NULL DEFAULT 'accept',
    "sim_accept_quantity" INTEGER NOT NULL DEFAULT 20,
    "created_at" TEXT NOT NULL,
    "geocode_status" TEXT NOT NULL DEFAULT 'ok',
    "is_sandbox" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "rescuerelay_organizations_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "rescuerelay_organization_availability" (
    "id" SERIAL NOT NULL,
    "organization_id" INTEGER NOT NULL,
    "day_of_week" INTEGER NOT NULL,
    "open_minute" INTEGER NOT NULL,
    "close_minute" INTEGER NOT NULL,

    CONSTRAINT "rescuerelay_organization_availability_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "rescuerelay_organization_food_preferences" (
    "organization_id" INTEGER NOT NULL,
    "category" TEXT NOT NULL,

    CONSTRAINT "rescuerelay_organization_food_preferences_pkey" PRIMARY KEY ("organization_id","category")
);

-- CreateTable
CREATE TABLE "rescuerelay_account_phones" (
    "id" SERIAL NOT NULL,
    "restaurant_id" INTEGER,
    "organization_id" INTEGER,
    "e164" TEXT NOT NULL,
    "label" TEXT NOT NULL DEFAULT '',
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "rescuerelay_account_phones_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "rescuerelay_voice_rate" (
    "key" TEXT NOT NULL,
    "window_start" TIMESTAMPTZ(3) NOT NULL,
    "count" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "rescuerelay_voice_rate_pkey" PRIMARY KEY ("key","window_start")
);

-- CreateTable
CREATE TABLE "rescuerelay_voice_calls" (
    "id" SERIAL NOT NULL,
    "external_call_id" TEXT,
    "donation_id" INTEGER,
    "direction" TEXT NOT NULL,
    "party_type" TEXT NOT NULL,
    "restaurant_id" INTEGER,
    "organization_id" INTEGER,
    "party_name" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "started_at" TEXT NOT NULL,
    "ended_at" TEXT,
    "summary" TEXT,
    "structured_response" TEXT,
    "accepted_quantity" INTEGER,
    "estimated_pickup_at" TEXT,
    "failure_reason" TEXT,
    "is_simulated" INTEGER NOT NULL DEFAULT 1,
    "provider" TEXT NOT NULL DEFAULT 'mock',
    "caller_e164" TEXT,
    "account_type" TEXT,
    "account_id" INTEGER,

    CONSTRAINT "rescuerelay_voice_calls_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "rescuerelay_donations" (
    "id" SERIAL NOT NULL,
    "ref" TEXT,
    "restaurant_id" INTEGER NOT NULL,
    "contact_name" TEXT NOT NULL,
    "contact_phone" TEXT NOT NULL,
    "pickup_address" TEXT NOT NULL,
    "lat" DOUBLE PRECISION NOT NULL,
    "lon" DOUBLE PRECISION NOT NULL,
    "source" TEXT NOT NULL,
    "source_event_id" TEXT,
    "call_id" INTEGER,
    "status" TEXT NOT NULL,
    "tracking_unit" TEXT NOT NULL DEFAULT 'meals',
    "total_quantity" INTEGER NOT NULL,
    "pickup_deadline" TEXT NOT NULL,
    "pickup_window_start" TEXT,
    "special_handling" TEXT,
    "pickup_instructions" TEXT,
    "notes" TEXT,
    "review_reasons" TEXT NOT NULL DEFAULT '[]',
    "warnings" TEXT NOT NULL DEFAULT '[]',
    "unmatched_reason" TEXT,
    "cancel_reason" TEXT,
    "search_radius_miles" DOUBLE PRECISION NOT NULL DEFAULT 5,
    "is_simulated" INTEGER NOT NULL DEFAULT 0,
    "is_sandbox" INTEGER NOT NULL DEFAULT 0,
    "first_match_at" TEXT,
    "completed_at" TEXT,
    "created_at" TEXT NOT NULL,
    "updated_at" TEXT NOT NULL,

    CONSTRAINT "rescuerelay_donations_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "rescuerelay_donation_items" (
    "id" SERIAL NOT NULL,
    "donation_id" INTEGER NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "category" TEXT NOT NULL,
    "quantity" DOUBLE PRECISION NOT NULL,
    "unit" TEXT NOT NULL,
    "servings" INTEGER,
    "packaging" TEXT NOT NULL DEFAULT 'unknown',
    "prepared_at" TEXT,
    "storage_method" TEXT NOT NULL DEFAULT 'unknown',
    "handling_history" TEXT,
    "allergen_status" TEXT NOT NULL DEFAULT 'unknown',
    "allergens" TEXT NOT NULL DEFAULT '[]',

    CONSTRAINT "rescuerelay_donation_items_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "rescuerelay_donation_matches" (
    "id" SERIAL NOT NULL,
    "donation_id" INTEGER NOT NULL,
    "organization_id" INTEGER NOT NULL,
    "eligible" INTEGER NOT NULL,
    "rank" INTEGER,
    "score" INTEGER,
    "score_breakdown" TEXT,
    "distance_miles" DOUBLE PRECISION NOT NULL,
    "estimated_arrival" TEXT,
    "exclusion_codes" TEXT NOT NULL DEFAULT '[]',
    "explanation" TEXT NOT NULL,
    "call_status" TEXT NOT NULL DEFAULT 'not_called',
    "response_reason" TEXT,
    "accepted_quantity" INTEGER,
    "last_call_id" INTEGER,
    "search_radius_miles" DOUBLE PRECISION NOT NULL,
    "created_at" TEXT NOT NULL,
    "updated_at" TEXT NOT NULL,

    CONSTRAINT "rescuerelay_donation_matches_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "rescuerelay_reservations" (
    "id" SERIAL NOT NULL,
    "donation_id" INTEGER NOT NULL,
    "organization_id" INTEGER NOT NULL,
    "quantity" INTEGER NOT NULL,
    "collected_quantity" INTEGER,
    "status" TEXT NOT NULL,
    "expires_at" TEXT,
    "release_reason" TEXT,
    "event_id" TEXT,
    "created_at" TEXT NOT NULL,
    "updated_at" TEXT NOT NULL,

    CONSTRAINT "rescuerelay_reservations_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "rescuerelay_pickups" (
    "id" SERIAL NOT NULL,
    "reservation_id" INTEGER NOT NULL,
    "donation_id" INTEGER NOT NULL,
    "organization_id" INTEGER NOT NULL,
    "status" TEXT NOT NULL,
    "confirmation_code" TEXT NOT NULL,
    "estimated_pickup_at" TEXT,
    "pickup_contact" TEXT,
    "cancel_reason" TEXT,
    "handover_confirmed_at" TEXT,
    "created_at" TEXT NOT NULL,
    "updated_at" TEXT NOT NULL,

    CONSTRAINT "rescuerelay_pickups_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "rescuerelay_call_events" (
    "id" SERIAL NOT NULL,
    "call_id" INTEGER NOT NULL,
    "event_id" TEXT,
    "type" TEXT NOT NULL,
    "payload" TEXT NOT NULL DEFAULT '{}',
    "created_at" TEXT NOT NULL,

    CONSTRAINT "rescuerelay_call_events_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "rescuerelay_processed_events" (
    "event_id" TEXT NOT NULL,
    "operation" TEXT NOT NULL,
    "result" TEXT NOT NULL,
    "created_at" TEXT NOT NULL,

    CONSTRAINT "rescuerelay_processed_events_pkey" PRIMARY KEY ("event_id")
);

-- CreateTable
CREATE TABLE "rescuerelay_activity_logs" (
    "id" SERIAL NOT NULL,
    "donation_id" INTEGER,
    "type" TEXT NOT NULL,
    "actor" TEXT NOT NULL,
    "message" TEXT NOT NULL,
    "data" TEXT NOT NULL DEFAULT '{}',
    "is_simulated" INTEGER NOT NULL DEFAULT 0,
    "created_at" TEXT NOT NULL,

    CONSTRAINT "rescuerelay_activity_logs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "rescuerelay_notifications" (
    "id" SERIAL NOT NULL,
    "restaurant_id" INTEGER,
    "organization_id" INTEGER,
    "donation_id" INTEGER,
    "title" TEXT NOT NULL,
    "body" TEXT NOT NULL,
    "read" INTEGER NOT NULL DEFAULT 0,
    "created_at" TEXT NOT NULL,

    CONSTRAINT "rescuerelay_notifications_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "rescuerelay_tracking_sessions" (
    "id" SERIAL NOT NULL,
    "pickup_id" INTEGER NOT NULL,
    "donation_id" INTEGER NOT NULL,
    "organization_id" INTEGER NOT NULL,
    "token_hash" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "simulated" INTEGER NOT NULL DEFAULT 0,
    "issued_by" TEXT NOT NULL,
    "consent_at" TEXT,
    "gps_state" TEXT,
    "started_at" TEXT,
    "last_position_at" TEXT,
    "closed_at" TEXT,
    "close_reason" TEXT,
    "expires_at" TEXT NOT NULL,
    "created_at" TEXT NOT NULL,
    "updated_at" TEXT NOT NULL,

    CONSTRAINT "rescuerelay_tracking_sessions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "rescuerelay_tracking_positions" (
    "id" SERIAL NOT NULL,
    "session_id" INTEGER NOT NULL,
    "lat" DOUBLE PRECISION NOT NULL,
    "lon" DOUBLE PRECISION NOT NULL,
    "accuracy_m" DOUBLE PRECISION NOT NULL,
    "heading" DOUBLE PRECISION,
    "speed_mps" DOUBLE PRECISION,
    "recorded_at" TEXT NOT NULL,
    "received_at" TEXT NOT NULL,
    "source" TEXT NOT NULL,

    CONSTRAINT "rescuerelay_tracking_positions_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "rescuerelay_users_email_key" ON "rescuerelay_users"("email");

-- CreateIndex
CREATE INDEX "rescuerelay_idx_availability_org" ON "rescuerelay_organization_availability"("organization_id");

-- CreateIndex
CREATE UNIQUE INDEX "rescuerelay_account_phones_e164_key" ON "rescuerelay_account_phones"("e164");

-- CreateIndex
CREATE INDEX "rescuerelay_idx_phones_restaurant" ON "rescuerelay_account_phones"("restaurant_id");

-- CreateIndex
CREATE INDEX "rescuerelay_idx_phones_organization" ON "rescuerelay_account_phones"("organization_id");

-- CreateIndex
CREATE UNIQUE INDEX "rescuerelay_voice_calls_external_call_id_key" ON "rescuerelay_voice_calls"("external_call_id");

-- CreateIndex
CREATE INDEX "rescuerelay_idx_calls_donation" ON "rescuerelay_voice_calls"("donation_id");

-- CreateIndex
CREATE UNIQUE INDEX "rescuerelay_donations_ref_key" ON "rescuerelay_donations"("ref");

-- CreateIndex
CREATE UNIQUE INDEX "rescuerelay_donations_source_event_id_key" ON "rescuerelay_donations"("source_event_id");

-- CreateIndex
CREATE INDEX "rescuerelay_idx_donations_status" ON "rescuerelay_donations"("status");

-- CreateIndex
CREATE INDEX "rescuerelay_idx_donations_restaurant" ON "rescuerelay_donations"("restaurant_id");

-- CreateIndex
CREATE INDEX "rescuerelay_idx_items_donation" ON "rescuerelay_donation_items"("donation_id");

-- CreateIndex
CREATE UNIQUE INDEX "rescuerelay_donation_matches_donation_id_organization_id_key" ON "rescuerelay_donation_matches"("donation_id", "organization_id");

-- CreateIndex
CREATE UNIQUE INDEX "rescuerelay_reservations_event_id_key" ON "rescuerelay_reservations"("event_id");

-- CreateIndex
CREATE INDEX "rescuerelay_idx_res_donation" ON "rescuerelay_reservations"("donation_id", "status");

-- CreateIndex
CREATE INDEX "rescuerelay_idx_res_org" ON "rescuerelay_reservations"("organization_id", "status");

-- CreateIndex
CREATE UNIQUE INDEX "rescuerelay_pickups_reservation_id_key" ON "rescuerelay_pickups"("reservation_id");

-- CreateIndex
CREATE UNIQUE INDEX "rescuerelay_pickups_confirmation_code_key" ON "rescuerelay_pickups"("confirmation_code");

-- CreateIndex
CREATE UNIQUE INDEX "rescuerelay_call_events_event_id_key" ON "rescuerelay_call_events"("event_id");

-- CreateIndex
CREATE INDEX "rescuerelay_idx_activity_donation" ON "rescuerelay_activity_logs"("donation_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "rescuerelay_tracking_sessions_token_hash_key" ON "rescuerelay_tracking_sessions"("token_hash");

-- CreateIndex
CREATE INDEX "rescuerelay_idx_tracking_pickup" ON "rescuerelay_tracking_sessions"("pickup_id", "status");

-- CreateIndex
CREATE INDEX "rescuerelay_idx_tracking_donation" ON "rescuerelay_tracking_sessions"("donation_id");

-- CreateIndex
CREATE INDEX "rescuerelay_idx_positions_session" ON "rescuerelay_tracking_positions"("session_id", "id");

-- AddForeignKey
ALTER TABLE "rescuerelay_users" ADD CONSTRAINT "rescuerelay_users_restaurant_id_fkey" FOREIGN KEY ("restaurant_id") REFERENCES "rescuerelay_restaurants"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "rescuerelay_users" ADD CONSTRAINT "rescuerelay_users_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "rescuerelay_organizations"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "rescuerelay_organization_availability" ADD CONSTRAINT "rescuerelay_organization_availability_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "rescuerelay_organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "rescuerelay_organization_food_preferences" ADD CONSTRAINT "rescuerelay_organization_food_preferences_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "rescuerelay_organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "rescuerelay_account_phones" ADD CONSTRAINT "rescuerelay_account_phones_restaurant_id_fkey" FOREIGN KEY ("restaurant_id") REFERENCES "rescuerelay_restaurants"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "rescuerelay_account_phones" ADD CONSTRAINT "rescuerelay_account_phones_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "rescuerelay_organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "rescuerelay_voice_calls" ADD CONSTRAINT "rescuerelay_voice_calls_donation_id_fkey" FOREIGN KEY ("donation_id") REFERENCES "rescuerelay_donations"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "rescuerelay_voice_calls" ADD CONSTRAINT "rescuerelay_voice_calls_restaurant_id_fkey" FOREIGN KEY ("restaurant_id") REFERENCES "rescuerelay_restaurants"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "rescuerelay_voice_calls" ADD CONSTRAINT "rescuerelay_voice_calls_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "rescuerelay_organizations"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "rescuerelay_donations" ADD CONSTRAINT "rescuerelay_donations_restaurant_id_fkey" FOREIGN KEY ("restaurant_id") REFERENCES "rescuerelay_restaurants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "rescuerelay_donations" ADD CONSTRAINT "rescuerelay_donations_call_id_fkey" FOREIGN KEY ("call_id") REFERENCES "rescuerelay_voice_calls"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "rescuerelay_donation_items" ADD CONSTRAINT "rescuerelay_donation_items_donation_id_fkey" FOREIGN KEY ("donation_id") REFERENCES "rescuerelay_donations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "rescuerelay_donation_matches" ADD CONSTRAINT "rescuerelay_donation_matches_donation_id_fkey" FOREIGN KEY ("donation_id") REFERENCES "rescuerelay_donations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "rescuerelay_donation_matches" ADD CONSTRAINT "rescuerelay_donation_matches_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "rescuerelay_organizations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "rescuerelay_donation_matches" ADD CONSTRAINT "rescuerelay_donation_matches_last_call_id_fkey" FOREIGN KEY ("last_call_id") REFERENCES "rescuerelay_voice_calls"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "rescuerelay_reservations" ADD CONSTRAINT "rescuerelay_reservations_donation_id_fkey" FOREIGN KEY ("donation_id") REFERENCES "rescuerelay_donations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "rescuerelay_reservations" ADD CONSTRAINT "rescuerelay_reservations_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "rescuerelay_organizations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "rescuerelay_pickups" ADD CONSTRAINT "rescuerelay_pickups_reservation_id_fkey" FOREIGN KEY ("reservation_id") REFERENCES "rescuerelay_reservations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "rescuerelay_pickups" ADD CONSTRAINT "rescuerelay_pickups_donation_id_fkey" FOREIGN KEY ("donation_id") REFERENCES "rescuerelay_donations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "rescuerelay_pickups" ADD CONSTRAINT "rescuerelay_pickups_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "rescuerelay_organizations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "rescuerelay_call_events" ADD CONSTRAINT "rescuerelay_call_events_call_id_fkey" FOREIGN KEY ("call_id") REFERENCES "rescuerelay_voice_calls"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "rescuerelay_activity_logs" ADD CONSTRAINT "rescuerelay_activity_logs_donation_id_fkey" FOREIGN KEY ("donation_id") REFERENCES "rescuerelay_donations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "rescuerelay_notifications" ADD CONSTRAINT "rescuerelay_notifications_restaurant_id_fkey" FOREIGN KEY ("restaurant_id") REFERENCES "rescuerelay_restaurants"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "rescuerelay_notifications" ADD CONSTRAINT "rescuerelay_notifications_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "rescuerelay_organizations"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "rescuerelay_notifications" ADD CONSTRAINT "rescuerelay_notifications_donation_id_fkey" FOREIGN KEY ("donation_id") REFERENCES "rescuerelay_donations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "rescuerelay_tracking_sessions" ADD CONSTRAINT "rescuerelay_tracking_sessions_pickup_id_fkey" FOREIGN KEY ("pickup_id") REFERENCES "rescuerelay_pickups"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "rescuerelay_tracking_sessions" ADD CONSTRAINT "rescuerelay_tracking_sessions_donation_id_fkey" FOREIGN KEY ("donation_id") REFERENCES "rescuerelay_donations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "rescuerelay_tracking_sessions" ADD CONSTRAINT "rescuerelay_tracking_sessions_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "rescuerelay_organizations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "rescuerelay_tracking_positions" ADD CONSTRAINT "rescuerelay_tracking_positions_session_id_fkey" FOREIGN KEY ("session_id") REFERENCES "rescuerelay_tracking_sessions"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Domain constraints carried over from the SQLite schema (Prisma cannot express CHECK constraints).
ALTER TABLE "rescuerelay_users" ADD CONSTRAINT "rescuerelay_users_role_check" CHECK ("role" IN ('restaurant','organization','admin'));
ALTER TABLE "rescuerelay_restaurants" ADD CONSTRAINT "rescuerelay_restaurants_verification_check" CHECK ("verification_status" IN ('pending','verified','rejected'));
ALTER TABLE "rescuerelay_organizations" ADD CONSTRAINT "rescuerelay_organizations_verification_check" CHECK ("verification_status" IN ('pending','verified','rejected'));
ALTER TABLE "rescuerelay_organizations" ADD CONSTRAINT "rescuerelay_organizations_transport_check" CHECK ("transport" IN ('own_vehicle','volunteer_drivers','none'));
ALTER TABLE "rescuerelay_organization_availability" ADD CONSTRAINT "rescuerelay_availability_day_check" CHECK ("day_of_week" BETWEEN 0 AND 6);
ALTER TABLE "rescuerelay_organization_availability" ADD CONSTRAINT "rescuerelay_availability_open_check" CHECK ("open_minute" BETWEEN 0 AND 1439);
ALTER TABLE "rescuerelay_organization_availability" ADD CONSTRAINT "rescuerelay_availability_close_check" CHECK ("close_minute" BETWEEN 0 AND 1440);
ALTER TABLE "rescuerelay_voice_calls" ADD CONSTRAINT "rescuerelay_calls_direction_check" CHECK ("direction" IN ('inbound','outbound'));
ALTER TABLE "rescuerelay_voice_calls" ADD CONSTRAINT "rescuerelay_calls_party_check" CHECK ("party_type" IN ('restaurant','organization'));
ALTER TABLE "rescuerelay_donations" ADD CONSTRAINT "rescuerelay_donations_source_check" CHECK ("source" IN ('manual','voice','voice_simulated','seed'));
ALTER TABLE "rescuerelay_donation_items" ADD CONSTRAINT "rescuerelay_items_quantity_check" CHECK ("quantity" > 0);
ALTER TABLE "rescuerelay_donation_items" ADD CONSTRAINT "rescuerelay_items_allergen_check" CHECK ("allergen_status" IN ('listed','none','unknown'));
ALTER TABLE "rescuerelay_reservations" ADD CONSTRAINT "rescuerelay_res_quantity_check" CHECK ("quantity" > 0);
ALTER TABLE "rescuerelay_reservations" ADD CONSTRAINT "rescuerelay_res_status_check" CHECK ("status" IN ('reserved','confirmed','collected','released','expired'));
ALTER TABLE "rescuerelay_tracking_sessions" ADD CONSTRAINT "rescuerelay_tracking_status_check" CHECK ("status" IN ('created','active','paused','stopped','closed','expired'));
ALTER TABLE "rescuerelay_tracking_positions" ADD CONSTRAINT "rescuerelay_positions_source_check" CHECK ("source" IN ('gps','simulated'));
ALTER TABLE "rescuerelay_account_phones" ADD CONSTRAINT "rescuerelay_phones_owner_check" CHECK (("restaurant_id" IS NOT NULL AND "organization_id" IS NULL) OR ("restaurant_id" IS NULL AND "organization_id" IS NOT NULL));
