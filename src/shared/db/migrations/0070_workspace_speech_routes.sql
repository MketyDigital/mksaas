CREATE TABLE "saas_template"."workspace_speech_routes" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "capability" varchar(40) NOT NULL,
  "rate_version" varchar(80) NOT NULL,
  "policy" jsonb NOT NULL,
  "enabled" boolean DEFAULT false NOT NULL,
  "approved_by" text NOT NULL,
  "approved_at" timestamp with time zone NOT NULL,
  "changed_by" text NOT NULL,
  "changed_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX "workspace_speech_routes_rate_capability_idx" ON "saas_template"."workspace_speech_routes" USING btree ("rate_version","capability");
--> statement-breakpoint
CREATE UNIQUE INDEX "workspace_speech_routes_active_idx" ON "saas_template"."workspace_speech_routes" USING btree ("capability") WHERE "saas_template"."workspace_speech_routes"."enabled" = true;
