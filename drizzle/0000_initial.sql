CREATE TABLE "announcements_items" (
	"id" uuid PRIMARY KEY NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"ready_at" timestamp with time zone,
	"taken_down_at" timestamp with time zone,
	"created_at" timestamp with time zone NOT NULL,
	"edited_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "announcements_revisions" (
	"id" uuid PRIMARY KEY NOT NULL,
	"item_id" uuid NOT NULL,
	"state" text NOT NULL,
	"title" text NOT NULL,
	"message" text NOT NULL,
	"link" text NOT NULL,
	"show_from" date,
	"show_until" date,
	"published_at" timestamp with time zone,
	CONSTRAINT "announcements_revisions_state_check" CHECK ("announcements_revisions"."state" in ('draft', 'published', 'replaced')),
	CONSTRAINT "announcements_revisions_published_check" CHECK (("announcements_revisions"."state" = 'draft') = ("announcements_revisions"."published_at" is null))
);
--> statement-breakpoint
ALTER TABLE "announcements_revisions" ADD CONSTRAINT "announcements_revisions_item_id_announcements_items_id_fk" FOREIGN KEY ("item_id") REFERENCES "public"."announcements_items"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "announcements_items_order_idx" ON "announcements_items" USING btree ("created_at","id");--> statement-breakpoint
CREATE INDEX "announcements_revisions_item_idx" ON "announcements_revisions" USING btree ("item_id");--> statement-breakpoint
CREATE UNIQUE INDEX "announcements_revisions_draft_key" ON "announcements_revisions" USING btree ("item_id") WHERE "announcements_revisions"."state" = 'draft';--> statement-breakpoint
CREATE UNIQUE INDEX "announcements_revisions_published_key" ON "announcements_revisions" USING btree ("item_id") WHERE "announcements_revisions"."state" = 'published';