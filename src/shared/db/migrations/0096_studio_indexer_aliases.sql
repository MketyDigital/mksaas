CREATE TABLE "saas_template"."studio_indexer_aliases" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"engagement_id" uuid NOT NULL,
	"contract_id" uuid NOT NULL,
	"upload_session_id" uuid NOT NULL,
	"tenant_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"artifact_id" uuid NOT NULL,
	"revision_id" uuid NOT NULL,
	"rights_decision_id" uuid NOT NULL,
	"terms_sha256" varchar(64) NOT NULL,
	"manifest_sha256" varchar(64) NOT NULL,
	"sha256" varchar(64) NOT NULL,
	"byte_length" bigint NOT NULL,
	"account" varchar(24) NOT NULL,
	"container" varchar(63) NOT NULL,
	"canonical_container" varchar(63) NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"attempt_id" uuid,
	"lease_expires_at" timestamp with time zone,
	"version_id" varchar(28),
	"verified_at" timestamp with time zone,
	CONSTRAINT "studio_indexer_alias_bytes_check" CHECK ("saas_template"."studio_indexer_aliases"."byte_length" BETWEEN 96000001 AND 30000000000),
	CONSTRAINT "studio_indexer_alias_digest_check" CHECK ("saas_template"."studio_indexer_aliases"."terms_sha256" ~ '^[a-f0-9]{64}$' AND "saas_template"."studio_indexer_aliases"."manifest_sha256" ~ '^[a-f0-9]{64}$' AND "saas_template"."studio_indexer_aliases"."sha256" ~ '^[a-f0-9]{64}$'),
	CONSTRAINT "studio_indexer_alias_storage_check" CHECK ("saas_template"."studio_indexer_aliases"."container" <> "saas_template"."studio_indexer_aliases"."canonical_container"),
	CONSTRAINT "studio_indexer_alias_lease_check" CHECK (("saas_template"."studio_indexer_aliases"."attempt_id" IS NULL) = ("saas_template"."studio_indexer_aliases"."lease_expires_at" IS NULL)),
	CONSTRAINT "studio_indexer_alias_proof_check" CHECK (("saas_template"."studio_indexer_aliases"."version_id" IS NULL AND "saas_template"."studio_indexer_aliases"."verified_at" IS NULL) OR ("saas_template"."studio_indexer_aliases"."version_id" IS NOT NULL AND "saas_template"."studio_indexer_aliases"."verified_at" IS NOT NULL AND "saas_template"."studio_indexer_aliases"."attempt_id" IS NOT NULL AND "saas_template"."studio_indexer_aliases"."verified_at" < "saas_template"."studio_indexer_aliases"."lease_expires_at"))
);
--> statement-breakpoint
ALTER TABLE "saas_template"."studio_indexer_aliases" ADD CONSTRAINT "studio_indexer_aliases_engagement_id_product_engagements_id_fk" FOREIGN KEY ("engagement_id") REFERENCES "saas_template"."product_engagements"("id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "saas_template"."studio_indexer_aliases" ADD CONSTRAINT "studio_indexer_aliases_contract_id_product_contracts_id_fk" FOREIGN KEY ("contract_id") REFERENCES "saas_template"."product_contracts"("id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "saas_template"."studio_indexer_aliases" ADD CONSTRAINT "studio_indexer_aliases_upload_session_id_studio_large_upload_sessions_id_fk" FOREIGN KEY ("upload_session_id") REFERENCES "saas_template"."studio_large_upload_sessions"("id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
CREATE UNIQUE INDEX "studio_indexer_alias_object_idx" ON "saas_template"."studio_indexer_aliases" USING btree ("account","container","tenant_id","project_id","artifact_id","revision_id");
--> statement-breakpoint
CREATE INDEX "studio_indexer_alias_engagement_idx" ON "saas_template"."studio_indexer_aliases" USING btree ("engagement_id");
