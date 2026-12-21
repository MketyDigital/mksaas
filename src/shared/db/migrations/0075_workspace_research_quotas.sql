CREATE TABLE "saas_template"."workspace_research_quotas" (
  "tenant_id" uuid PRIMARY KEY NOT NULL,
  "version" integer DEFAULT 0 NOT NULL,
  "max_requests" integer DEFAULT 60 NOT NULL,
  "max_bytes" integer DEFAULT 32000000 NOT NULL,
  "window_day" varchar(10) NOT NULL,
  "used_requests" integer DEFAULT 0 NOT NULL,
  "used_bytes" integer DEFAULT 0 NOT NULL,
  "changed_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "saas_template"."workspace_research_quotas" ADD CONSTRAINT "workspace_research_quotas_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "saas_template"."tenants"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
CREATE TABLE "saas_template"."workspace_research_quota_events" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "tenant_id" uuid NOT NULL,
  "version" integer NOT NULL,
  "actor" text NOT NULL,
  "reason" text NOT NULL,
  "previous" jsonb NOT NULL,
  "next" jsonb NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX "workspace_research_quota_events_version_idx" ON "saas_template"."workspace_research_quota_events" USING btree ("tenant_id","version");
