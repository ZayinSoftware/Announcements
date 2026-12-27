CREATE TABLE "announcements_pictures" (
	"id" uuid PRIMARY KEY NOT NULL,
	"state" text NOT NULL,
	"format" text NOT NULL,
	"width" integer NOT NULL,
	"height" integer NOT NULL,
	"used_at" timestamp with time zone NOT NULL,
	CONSTRAINT "announcements_pictures_state_check" CHECK ("announcements_pictures"."state" in ('uploading', 'ready', 'deleting'))
);
--> statement-breakpoint
ALTER TABLE "announcements_revisions" ADD COLUMN "picture_id" uuid;--> statement-breakpoint
ALTER TABLE "announcements_revisions" ADD COLUMN "layout" text DEFAULT 'beside' NOT NULL;--> statement-breakpoint
ALTER TABLE "announcements_revisions" ADD CONSTRAINT "announcements_revisions_picture_id_announcements_pictures_id_fk" FOREIGN KEY ("picture_id") REFERENCES "public"."announcements_pictures"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "announcements_revisions_picture_idx" ON "announcements_revisions" USING btree ("picture_id");--> statement-breakpoint
ALTER TABLE "announcements_revisions" ADD CONSTRAINT "announcements_revisions_layout_check" CHECK ("announcements_revisions"."layout" in ('beside', 'fill'));