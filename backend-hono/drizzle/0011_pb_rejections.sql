CREATE TABLE IF NOT EXISTS "pb_rejections" (
	"id" serial PRIMARY KEY NOT NULL,
	"player_id" integer NOT NULL,
	"boss" text NOT NULL,
	"time_seconds" real NOT NULL,
	"reason" text NOT NULL,
	"source" text NOT NULL,
	"seen_count" integer DEFAULT 1 NOT NULL,
	"first_seen_at" timestamp with time zone NOT NULL,
	"last_seen_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "pb_rejections" ADD CONSTRAINT "pb_rejections_player_id_players_id_fk" FOREIGN KEY ("player_id") REFERENCES "public"."players"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "uq_pb_rejections_player_boss_time_reason" ON "pb_rejections" USING btree ("player_id","boss","time_seconds","reason","source");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_pb_rejections_last_seen_at" ON "pb_rejections" USING btree ("last_seen_at");