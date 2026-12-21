CREATE TABLE "saas_template"."studio_video_approvals" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "contract_id" uuid NOT NULL,
  "project_id" uuid NOT NULL,
  "route_id" uuid NOT NULL,
  "terms_sha256" varchar(64) NOT NULL,
  "policy" jsonb NOT NULL,
  "license" jsonb NOT NULL,
  "enabled" boolean DEFAULT false NOT NULL,
  "approved_by" text NOT NULL,
  "approved_at" timestamp with time zone DEFAULT now() NOT NULL,
  "changed_by" text NOT NULL,
  "changed_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "saas_template"."studio_video_approvals" ADD CONSTRAINT "studio_video_approvals_contract_id_product_contracts_id_fk" FOREIGN KEY ("contract_id") REFERENCES "saas_template"."product_contracts"("id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
CREATE UNIQUE INDEX "studio_video_approvals_scope_idx" ON "saas_template"."studio_video_approvals" USING btree ("contract_id","project_id","route_id");
