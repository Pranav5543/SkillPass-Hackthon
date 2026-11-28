CREATE TABLE "certificates" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"cert_no" text NOT NULL,
	"issue_key" text NOT NULL,
	"candidate_ref" text NOT NULL,
	"course_id" text NOT NULL,
	"course_name" text NOT NULL,
	"batch_id" uuid NOT NULL,
	"name" text NOT NULL,
	"phone" text NOT NULL,
	"rule_version" integer NOT NULL,
	"override" jsonb,
	"status" text DEFAULT 'VALID' NOT NULL,
	"replaced_by" text,
	"replaces" text,
	"revoke_reason" text,
	"qr" text NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"issued_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "certificates_cert_no_unique" UNIQUE("cert_no"),
	CONSTRAINT "certificates_issue_key_unique" UNIQUE("issue_key")
);
--> statement-breakpoint
CREATE TABLE "corrections" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"cert_no" text NOT NULL,
	"requested_name" text NOT NULL,
	"reason" text NOT NULL,
	"requested_by" text NOT NULL,
	"status" text DEFAULT 'PENDING' NOT NULL,
	"decided_by" text,
	"decision_reason" text,
	"new_cert_no" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"decided_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "events" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"event_id" uuid NOT NULL,
	"type" text NOT NULL,
	"aggregate_type" text NOT NULL,
	"aggregate_id" text NOT NULL,
	"aggregate_version" integer NOT NULL,
	"payload" jsonb NOT NULL,
	"trace_id" text NOT NULL,
	"actor" text,
	"occurred_at" timestamp with time zone DEFAULT now() NOT NULL,
	"published_at" timestamp with time zone,
	CONSTRAINT "events_event_id_unique" UNIQUE("event_id")
);
--> statement-breakpoint
CREATE TABLE "inbox" (
	"event_id" uuid PRIMARY KEY NOT NULL,
	"type" text NOT NULL,
	"processed_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "issuance_jobs" (
	"id" serial PRIMARY KEY NOT NULL,
	"issue_key" text NOT NULL,
	"cert_no" text NOT NULL,
	"batch_id" uuid NOT NULL,
	"payload" jsonb NOT NULL,
	"trace_id" text NOT NULL,
	"status" text DEFAULT 'PENDING' NOT NULL,
	"note" text,
	"attempts" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"done_at" timestamp with time zone,
	CONSTRAINT "issuance_jobs_issue_key_unique" UNIQUE("issue_key"),
	CONSTRAINT "issuance_jobs_cert_no_unique" UNIQUE("cert_no")
);
--> statement-breakpoint
CREATE UNIQUE INDEX "one_valid_cert_per_course" ON "certificates" USING btree ("candidate_ref","course_id") WHERE status = 'VALID';--> statement-breakpoint
CREATE UNIQUE INDEX "one_pending_correction" ON "corrections" USING btree ("cert_no") WHERE status = 'PENDING';--> statement-breakpoint
CREATE INDEX "events_unpublished_idx" ON "events" USING btree ("id") WHERE published_at is null;--> statement-breakpoint
CREATE INDEX "events_aggregate_idx" ON "events" USING btree ("aggregate_id");--> statement-breakpoint
CREATE INDEX "jobs_pending_idx" ON "issuance_jobs" USING btree ("id") WHERE status = 'PENDING';