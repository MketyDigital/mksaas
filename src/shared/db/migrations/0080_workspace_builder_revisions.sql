CREATE TABLE "saas_template"."workspace_builder_revisions" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "tenant_id" uuid NOT NULL,
  "project_id" uuid NOT NULL,
  "user_id" text NOT NULL,
  "ordinal" integer NOT NULL,
  "sha256" varchar(64) NOT NULL,
  "manifest" jsonb NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "workspace_builder_revision_ordinal_check" CHECK ("ordinal" BETWEEN 1 AND 50)
);
--> statement-breakpoint
ALTER TABLE "saas_template"."workspace_builder_revisions" ADD CONSTRAINT "workspace_builder_revisions_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "saas_template"."users"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "saas_template"."workspace_builder_revisions" ADD CONSTRAINT "workspace_builder_project_scope_fk" FOREIGN KEY ("tenant_id","project_id") REFERENCES "saas_template"."projects"("tenant_id","id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
CREATE UNIQUE INDEX "workspace_builder_revision_order_idx" ON "saas_template"."workspace_builder_revisions" USING btree ("tenant_id","project_id","user_id","ordinal");
