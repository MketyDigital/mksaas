CREATE TABLE "saas_template"."studio_briefs" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "user_id" text NOT NULL,
  "request_key" uuid NOT NULL,
  "title" varchar(160) NOT NULL,
  "summary" text NOT NULL,
  "deliverables" text NOT NULL,
  "timeline" varchar(160) NOT NULL,
  "status" varchar(24) DEFAULT 'submitted' NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "reviewed_by" text,
  "reviewed_at" timestamp with time zone,
  "closed_by" text,
  "closed_at" timestamp with time zone,
  CONSTRAINT "studio_briefs_status_check" CHECK ("saas_template"."studio_briefs"."status" IN ('submitted', 'reviewed', 'closed'))
);
--> statement-breakpoint
ALTER TABLE "saas_template"."studio_briefs" ADD CONSTRAINT "studio_briefs_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "saas_template"."users"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
CREATE UNIQUE INDEX "studio_briefs_user_request_idx" ON "saas_template"."studio_briefs" USING btree ("user_id","request_key");
--> statement-breakpoint
CREATE INDEX "studio_briefs_status_created_idx" ON "saas_template"."studio_briefs" USING btree ("status","created_at");
