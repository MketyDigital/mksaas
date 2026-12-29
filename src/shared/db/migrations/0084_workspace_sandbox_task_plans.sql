CREATE TABLE "saas_template"."workspace_sandbox_task_plans" (
  "job_id" uuid PRIMARY KEY NOT NULL,
  "user_id" text NOT NULL,
  "plan_sha256" varchar(64) NOT NULL,
  "plan" jsonb NOT NULL,
  "result" jsonb,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "completed_at" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "saas_template"."workspace_sandbox_task_plans" ADD CONSTRAINT "workspace_sandbox_task_plans_job_id_shared_jobs_id_fk" FOREIGN KEY ("job_id") REFERENCES "saas_template"."shared_jobs"("id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "saas_template"."workspace_sandbox_task_plans" ADD CONSTRAINT "workspace_sandbox_task_plans_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "saas_template"."users"("id") ON DELETE cascade ON UPDATE no action;
