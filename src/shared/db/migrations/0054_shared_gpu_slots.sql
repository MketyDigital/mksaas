CREATE TABLE "saas_template"."shared_gpu_slots" (
	"accelerator" varchar(4) PRIMARY KEY NOT NULL,
	"job_id" uuid NOT NULL,
	"lease_token" uuid NOT NULL,
	"reserved_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "shared_gpu_slots_accelerator_check" CHECK ("saas_template"."shared_gpu_slots"."accelerator" IN ('a100', 't4'))
);
--> statement-breakpoint
ALTER TABLE "saas_template"."shared_gpu_slots" ADD CONSTRAINT "shared_gpu_slots_job_id_shared_jobs_id_fk" FOREIGN KEY ("job_id") REFERENCES "saas_template"."shared_jobs"("id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
CREATE UNIQUE INDEX "shared_gpu_slots_job_idx" ON "saas_template"."shared_gpu_slots" USING btree ("job_id");
