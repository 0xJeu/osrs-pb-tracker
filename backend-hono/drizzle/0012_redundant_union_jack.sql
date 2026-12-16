CREATE TABLE IF NOT EXISTS "clan_requests" (
	"id" serial PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"wom_group_id" integer NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"owner_key_hash" text NOT NULL,
	"session_epoch" integer DEFAULT 1 NOT NULL,
	"clan_id" integer,
	"created_at" timestamp with time zone NOT NULL,
	"decided_at" timestamp with time zone,
	CONSTRAINT "clan_requests_owner_key_hash_unique" UNIQUE("owner_key_hash"),
	CONSTRAINT "clan_requests_clan_id_unique" UNIQUE("clan_id"),
	CONSTRAINT "clan_request_name_length" CHECK (length("clan_requests"."name") <= 80)
);
--> statement-breakpoint
ALTER TABLE "clans" ADD COLUMN "suspended_by" text;--> statement-breakpoint
ALTER TABLE "clans" ADD COLUMN "legacy_url_challenge_hash" text;--> statement-breakpoint
ALTER TABLE "clans" ADD COLUMN "deleted_at" timestamp with time zone;--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "clan_requests" ADD CONSTRAINT "clan_requests_clan_id_clans_id_fk" FOREIGN KEY ("clan_id") REFERENCES "public"."clans"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "clan_request_group" ON "clan_requests" USING btree ("wom_group_id") WHERE "clan_requests"."status" in ('pending', 'approved', 'deleted');