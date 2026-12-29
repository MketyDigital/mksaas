ALTER TABLE "saas_template"."workspace_conversation_turns" ADD COLUMN "options" jsonb DEFAULT '{"nativeSearch":false,"sources":[]}'::jsonb NOT NULL;
