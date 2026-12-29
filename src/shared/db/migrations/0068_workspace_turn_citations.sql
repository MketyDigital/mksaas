ALTER TABLE "saas_template"."workspace_conversation_turns" ADD COLUMN "citations" jsonb DEFAULT '[]'::jsonb NOT NULL;
