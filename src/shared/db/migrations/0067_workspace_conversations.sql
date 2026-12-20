CREATE TABLE "saas_template"."workspace_conversations" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "tenant_id" uuid NOT NULL,
  "project_id" uuid NOT NULL,
  "user_id" text NOT NULL,
  "title" varchar(160) NOT NULL,
  "next_turn" integer DEFAULT 1 NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "saas_template"."workspace_conversation_turns" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "conversation_id" uuid NOT NULL,
  "ordinal" integer NOT NULL,
  "operation_key" varchar(100) NOT NULL,
  "mode" varchar(16) NOT NULL,
  "prompt" text NOT NULL,
  "answer" text,
  "status" varchar(16) DEFAULT 'pending' NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "finished_at" timestamp with time zone,
  CONSTRAINT "workspace_turns_mode_check" CHECK ("saas_template"."workspace_conversation_turns"."mode" IN ('chat', 'prototype')),
  CONSTRAINT "workspace_turns_status_check" CHECK ("saas_template"."workspace_conversation_turns"."status" IN ('pending', 'completed', 'interrupted')),
  CONSTRAINT "workspace_turns_result_check" CHECK (("saas_template"."workspace_conversation_turns"."status" = 'pending' AND "saas_template"."workspace_conversation_turns"."answer" IS NULL AND "saas_template"."workspace_conversation_turns"."finished_at" IS NULL) OR ("saas_template"."workspace_conversation_turns"."status" = 'completed' AND "saas_template"."workspace_conversation_turns"."answer" IS NOT NULL AND "saas_template"."workspace_conversation_turns"."finished_at" IS NOT NULL) OR ("saas_template"."workspace_conversation_turns"."status" = 'interrupted' AND "saas_template"."workspace_conversation_turns"."answer" IS NULL AND "saas_template"."workspace_conversation_turns"."finished_at" IS NOT NULL))
);
--> statement-breakpoint
ALTER TABLE "saas_template"."workspace_conversations" ADD CONSTRAINT "workspace_conversations_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "saas_template"."users" ("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "saas_template"."workspace_conversations" ADD CONSTRAINT "workspace_conversations_project_scope_fk" FOREIGN KEY ("tenant_id","project_id") REFERENCES "saas_template"."projects" ("tenant_id","id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "saas_template"."workspace_conversation_turns" ADD CONSTRAINT "workspace_turns_conversation_fk" FOREIGN KEY ("conversation_id") REFERENCES "saas_template"."workspace_conversations" ("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
CREATE INDEX "workspace_conversations_owner_idx" ON "saas_template"."workspace_conversations" USING btree ("tenant_id","project_id","user_id","updated_at");
--> statement-breakpoint
CREATE UNIQUE INDEX "workspace_turns_order_idx" ON "saas_template"."workspace_conversation_turns" USING btree ("conversation_id","ordinal");
--> statement-breakpoint
CREATE UNIQUE INDEX "workspace_turns_operation_idx" ON "saas_template"."workspace_conversation_turns" USING btree ("conversation_id","operation_key");
