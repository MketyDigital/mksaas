CREATE TABLE "saas_template"."studio_job_links" (
  "job_id" uuid PRIMARY KEY NOT NULL,
  "contract_id" uuid NOT NULL,
  "terms_sha256" varchar(64) NOT NULL,
  "request_sha256" varchar(64) NOT NULL,
  "capability" varchar(40) NOT NULL,
  "evidence_ref" varchar(160) NOT NULL,
  "approved_by" text NOT NULL,
  "approved_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
ALTER TABLE "saas_template"."studio_job_links" ADD CONSTRAINT "studio_job_links_job_id_shared_jobs_id_fk" FOREIGN KEY ("job_id") REFERENCES "saas_template"."shared_jobs"("id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "saas_template"."studio_job_links" ADD CONSTRAINT "studio_job_links_contract_id_product_contracts_id_fk" FOREIGN KEY ("contract_id") REFERENCES "saas_template"."product_contracts"("id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
CREATE INDEX "studio_job_links_contract_idx" ON "saas_template"."studio_job_links" USING btree ("contract_id");
