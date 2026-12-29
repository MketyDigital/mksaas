CREATE TABLE "saas_template"."studio_image_routes" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "connection_id" uuid NOT NULL,
  "resource" varchar(63) NOT NULL,
  "deployment" varchar(100) NOT NULL,
  "model_version" varchar(100) NOT NULL,
  "rate_version" varchar(80) NOT NULL,
  "tariff" jsonb NOT NULL,
  "sizes" jsonb NOT NULL,
  "enabled" boolean DEFAULT false NOT NULL,
  "approved_by" text NOT NULL,
  "approved_at" timestamp with time zone NOT NULL,
  "changed_by" text NOT NULL,
  "changed_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
ALTER TABLE "saas_template"."studio_image_routes" ADD CONSTRAINT "studio_image_routes_connection_id_ai_provider_connections_id_fk" FOREIGN KEY ("connection_id") REFERENCES "saas_template"."ai_provider_connections"("id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
CREATE UNIQUE INDEX "studio_image_routes_rate_version_idx" ON "saas_template"."studio_image_routes" USING btree ("rate_version");
