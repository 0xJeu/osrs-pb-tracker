CREATE TABLE IF NOT EXISTS "untracked_pb_keys" (
	"key" text PRIMARY KEY NOT NULL,
	"seen_count" integer DEFAULT 1 NOT NULL,
	"first_seen_at" timestamp with time zone NOT NULL,
	"last_seen_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
ALTER TABLE "clan_memberships" ADD COLUMN "reported_hash" text;--> statement-breakpoint
ALTER TABLE "clans" ADD COLUMN "raw_activities" boolean DEFAULT false NOT NULL;