CREATE TABLE "saas_template"."video_index_cache" (
  "key" varchar(64) PRIMARY KEY NOT NULL,
  "tenant_id" uuid NOT NULL,
  "project_id" uuid NOT NULL,
  "scope" jsonb NOT NULL,
  "state" jsonb NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "video_index_cache_state_check" CHECK ("state"->>'state' IN ('dispatching','pending','completed','failed','reconcile'))
);
--> statement-breakpoint
ALTER TABLE "saas_template"."video_index_cache" ADD CONSTRAINT "video_index_cache_project_fk" FOREIGN KEY ("tenant_id","project_id") REFERENCES "saas_template"."projects"("tenant_id","id") ON DELETE cascade ON UPDATE no action;
