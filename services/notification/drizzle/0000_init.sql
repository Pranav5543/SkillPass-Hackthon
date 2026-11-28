CREATE TABLE "inbox" (
	"event_id" uuid PRIMARY KEY NOT NULL,
	"type" text NOT NULL,
	"processed_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "notifications" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"cert_no" text NOT NULL,
	"phone" text NOT NULL,
	"message" text NOT NULL,
	"trace_id" text NOT NULL,
	"status" text DEFAULT 'PENDING' NOT NULL,
	"channel" text,
	"wa_attempts" integer DEFAULT 0 NOT NULL,
	"sms_attempts" integer DEFAULT 0 NOT NULL,
	"wa_message_id" text,
	"sms_message_id" text,
	"next_attempt_at" timestamp with time zone DEFAULT now() NOT NULL,
	"history" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"delivered_at" timestamp with time zone,
	CONSTRAINT "notifications_cert_no_unique" UNIQUE("cert_no")
);
--> statement-breakpoint
CREATE INDEX "notif_due_idx" ON "notifications" USING btree ("status","next_attempt_at");