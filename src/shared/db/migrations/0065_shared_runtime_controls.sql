CREATE TABLE "saas_template"."shared_runtime_controls" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "tenant_id" uuid NOT NULL,
  "product" varchar(32) NOT NULL,
  "version" integer NOT NULL,
  "paused" boolean DEFAULT false NOT NULL,
  "requests_per_minute" integer,
  "alert_usd_micros" bigint,
  "window_start" timestamp with time zone,
  "window_count" integer DEFAULT 0 NOT NULL,
  "changed_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX "shared_runtime_controls_scope_idx" ON "saas_template"."shared_runtime_controls" USING btree ("tenant_id","product");
--> statement-breakpoint
CREATE TABLE "saas_template"."shared_runtime_control_events" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "control_id" uuid NOT NULL,
  "tenant_id" uuid NOT NULL,
  "product" varchar(32) NOT NULL,
  "version" integer NOT NULL,
  "actor" text NOT NULL,
  "reason" text NOT NULL,
  "previous" jsonb,
  "next" jsonb NOT NULL,
  "created_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX "shared_runtime_control_events_version_idx" ON "saas_template"."shared_runtime_control_events" USING btree ("control_id","version");
