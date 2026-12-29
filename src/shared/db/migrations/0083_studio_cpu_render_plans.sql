CREATE TABLE "saas_template"."studio_cpu_render_plans" (
  "job_id" uuid PRIMARY KEY NOT NULL,
  "contract_id" uuid NOT NULL,
  "plan_sha256" varchar(64) NOT NULL,
  "plan" jsonb NOT NULL,
  "result" jsonb,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "completed_at" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "saas_template"."studio_cpu_render_plans" ADD CONSTRAINT "studio_cpu_render_plans_job_id_shared_jobs_id_fk" FOREIGN KEY ("job_id") REFERENCES "saas_template"."shared_jobs"("id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "saas_template"."studio_cpu_render_plans" ADD CONSTRAINT "studio_cpu_render_plans_contract_id_product_contracts_id_fk" FOREIGN KEY ("contract_id") REFERENCES "saas_template"."product_contracts"("id") ON DELETE restrict ON UPDATE no action;
