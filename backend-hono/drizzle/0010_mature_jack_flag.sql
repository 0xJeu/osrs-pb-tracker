CREATE TABLE IF NOT EXISTS "clan_codes" (
	"code" text PRIMARY KEY NOT NULL,
	"clan_id" integer NOT NULL,
	"status" text NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	"retired_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "clan_events" (
	"seq" bigserial PRIMARY KEY NOT NULL,
	"id" uuid NOT NULL,
	"clan_id" integer NOT NULL,
	"player_id" integer,
	"type" text NOT NULL,
	"data" jsonb NOT NULL,
	"occurred_at" timestamp with time zone NOT NULL,
	"status" text NOT NULL,
	"attempt_count" integer DEFAULT 0 NOT NULL,
	"next_attempt_at" timestamp with time zone,
	"locked_until" timestamp with time zone,
	"last_attempt_at" timestamp with time zone,
	"last_http_status" integer,
	"last_error" text,
	"delivered_at" timestamp with time zone,
	"dead_lettered_at" timestamp with time zone,
	CONSTRAINT "clan_events_id_unique" UNIQUE("id")
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "clan_memberships" (
	"id" serial PRIMARY KEY NOT NULL,
	"clan_id" integer NOT NULL,
	"player_id" integer NOT NULL,
	"status" text NOT NULL,
	"joined_via" text NOT NULL,
	"joined_at" timestamp with time zone NOT NULL,
	"left_at" timestamp with time zone,
	"left_reason" text,
	CONSTRAINT "clan_memberships_clan_id_player_id_unique" UNIQUE("clan_id","player_id")
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "clans" (
	"id" serial PRIMARY KEY NOT NULL,
	"slug" text NOT NULL,
	"name" text NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"webhook_url" text,
	"legacy_url" text,
	"legacy_url_verified_at" timestamp with time zone,
	"api_key_hash" text NOT NULL,
	"signing_secret_version" integer DEFAULT 1 NOT NULL,
	"consecutive_failures" integer DEFAULT 0 NOT NULL,
	"retry_after" timestamp with time zone,
	"last_success_at" timestamp with time zone,
	"last_failure_at" timestamp with time zone,
	"created_at" timestamp with time zone NOT NULL,
	"updated_at" timestamp with time zone NOT NULL,
	CONSTRAINT "clans_slug_unique" UNIQUE("slug"),
	CONSTRAINT "clans_legacy_url_unique" UNIQUE("legacy_url"),
	CONSTRAINT "clans_api_key_hash_unique" UNIQUE("api_key_hash"),
	CONSTRAINT "clan_slug_format" CHECK ("clans"."slug" ~ '^[a-z0-9-]{3,40}$'),
	CONSTRAINT "clan_name_length" CHECK (length("clans"."name") <= 80)
);
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "clan_codes" ADD CONSTRAINT "clan_codes_clan_id_clans_id_fk" FOREIGN KEY ("clan_id") REFERENCES "public"."clans"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "clan_events" ADD CONSTRAINT "clan_events_clan_id_clans_id_fk" FOREIGN KEY ("clan_id") REFERENCES "public"."clans"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "clan_events" ADD CONSTRAINT "clan_events_player_id_players_id_fk" FOREIGN KEY ("player_id") REFERENCES "public"."players"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "clan_memberships" ADD CONSTRAINT "clan_memberships_clan_id_clans_id_fk" FOREIGN KEY ("clan_id") REFERENCES "public"."clans"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "clan_memberships" ADD CONSTRAINT "clan_memberships_player_id_players_id_fk" FOREIGN KEY ("player_id") REFERENCES "public"."players"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "clan_active_code" ON "clan_codes" USING btree ("clan_id") WHERE "clan_codes"."status" = 'active';--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "clan_due" ON "clan_events" USING btree ("next_attempt_at") WHERE "clan_events"."status" IN ('pending','in_flight');--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "clan_cursor" ON "clan_events" USING btree ("clan_id","seq");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "clan_status" ON "clan_events" USING btree ("clan_id","status");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "clan_retention" ON "clan_events" USING btree ("occurred_at");--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "clan_active_membership" ON "clan_memberships" USING btree ("player_id") WHERE "clan_memberships"."status" = 'active';--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "clan_roster" ON "clan_memberships" USING btree ("clan_id","status","player_id");