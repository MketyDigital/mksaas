CREATE TABLE "saas_template"."studio_artifact_rights" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "artifact_id" uuid NOT NULL,
  "contract_id" uuid NOT NULL,
  "revision_id" uuid NOT NULL,
  "sha256" varchar(64) NOT NULL,
  "terms_sha256" varchar(64) NOT NULL,
  "capabilities" jsonb NOT NULL,
  "rights_until" timestamp with time zone NOT NULL,
  "retain_until" timestamp with time zone NOT NULL,
  "evidence_ref" varchar(160) NOT NULL,
  "approved_by" text NOT NULL,
  "approved_at" timestamp with time zone NOT NULL,
  "revoked_by" text,
  "revoked_at" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "saas_template"."studio_artifact_rights" ADD CONSTRAINT "studio_artifact_rights_artifact_id_private_artifact_revisions_artifact_id_fk" FOREIGN KEY ("artifact_id") REFERENCES "saas_template"."private_artifact_revisions"("artifact_id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "saas_template"."studio_artifact_rights" ADD CONSTRAINT "studio_artifact_rights_contract_id_product_contracts_id_fk" FOREIGN KEY ("contract_id") REFERENCES "saas_template"."product_contracts"("id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
CREATE UNIQUE INDEX "studio_artifact_rights_artifact_contract_idx" ON "saas_template"."studio_artifact_rights" USING btree ("artifact_id","contract_id");
