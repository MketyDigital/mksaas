CREATE TABLE "saas_template"."workspace_sandbox_recoveries" (
  "job_id" uuid PRIMARY KEY NOT NULL,
  "lease_token" uuid NOT NULL,
  "provider" varchar(128) NOT NULL,
  "provider_version" varchar(128) NOT NULL,
  "plan_sha256" varchar(64) NOT NULL,
  "plan" jsonb,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "attempted_at" timestamp with time zone,
  "revoked_at" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "saas_template"."workspace_sandbox_recoveries" ADD CONSTRAINT "workspace_sandbox_recoveries_job_id_shared_jobs_id_fk" FOREIGN KEY ("job_id") REFERENCES "saas_template"."shared_jobs"("id") ON DELETE restrict ON UPDATE no action;
