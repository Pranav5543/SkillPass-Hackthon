CREATE TABLE "cert_status" (
	"cert_no" text PRIMARY KEY NOT NULL,
	"status" text NOT NULL,
	"holder_masked" text NOT NULL,
	"course_id" text NOT NULL,
	"course_name" text NOT NULL,
	"issued_at" timestamp with time zone NOT NULL,
	"replaced_by" text,
	"replaces" text,
	"version" integer NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "inbox" (
	"event_id" uuid PRIMARY KEY NOT NULL,
	"type" text NOT NULL,
	"processed_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "partner_checks" (
	"partner_id" text NOT NULL,
	"cert_no" text NOT NULL,
	"first_checked_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "partner_checks_partner_id_cert_no_pk" PRIMARY KEY("partner_id","cert_no")
);
--> statement-breakpoint
CREATE TABLE "partners" (
	"id" text PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"key_hash" text NOT NULL,
	"webhook_url" text,
	"webhook_secret" text,
	"per_minute" integer DEFAULT 5000 NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	CONSTRAINT "partners_key_hash_unique" UNIQUE("key_hash")
);
--> statement-breakpoint
CREATE TABLE "webhook_deliveries" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"partner_id" text NOT NULL,
	"cert_no" text NOT NULL,
	"event_id" uuid NOT NULL,
	"type" text NOT NULL,
	"payload" jsonb NOT NULL,
	"status" text DEFAULT 'PENDING' NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"next_attempt_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"delivered_at" timestamp with time zone,
	CONSTRAINT "delivery_once" UNIQUE("partner_id","event_id")
);
--> statement-breakpoint
CREATE INDEX "checks_cert_idx" ON "partner_checks" USING btree ("cert_no");--> statement-breakpoint
CREATE INDEX "deliveries_due_idx" ON "webhook_deliveries" USING btree ("next_attempt_at") WHERE status = 'PENDING';