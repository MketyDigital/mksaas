CREATE TABLE "saas_template"."shared_runtime_alert_reviews" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "control_id" uuid NOT NULL,
  "tenant_id" uuid NOT NULL,
  "product" varchar(32) NOT NULL,
  "policy_version" integer NOT NULL,
  "status" varchar(32) NOT NULL,
  "actor" text NOT NULL,
  "evidence" jsonb NOT NULL,
  "reviewed_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX "shared_runtime_alert_reviews_identity_idx" ON "saas_template"."shared_runtime_alert_reviews" USING btree ("control_id","policy_version","status");
