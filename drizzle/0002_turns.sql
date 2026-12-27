CREATE TABLE "announcements_turns" (
	"selection_scope_id" text NOT NULL,
	"channel_group_id" text NOT NULL,
	"last_created_at" timestamp with time zone,
	"last_item_id" uuid,
	CONSTRAINT "announcements_turns_selection_scope_id_channel_group_id_pk" PRIMARY KEY("selection_scope_id","channel_group_id")
);
