import { sql } from 'drizzle-orm';
import { bigint, check, integer, jsonb, text, timestamp, uniqueIndex, uuid, varchar } from 'drizzle-orm/pg-core';

import { billingCheckouts } from './billing-checkouts';
import { billingPlanVersions } from './billing-plan-versions';
import { billingSettlements } from './billing-settlements';
import { productEngagements } from './product-engagements';
import { appSchema } from './schema';

export const productContracts = appSchema.table('product_contracts', {
  id: uuid('id').defaultRandom().primaryKey(),
  engagementId: uuid('engagement_id').notNull().references(() => productEngagements.id, { onDelete: 'restrict' }),
  planVersionId: uuid('plan_version_id').notNull().references(() => billingPlanVersions.id, { onDelete: 'restrict' }),
  version: integer('version').notNull(),
  terms: jsonb('terms').notNull(),
  internalCostPolicy: jsonb('internal_cost_policy'),
  termsSha256: varchar('terms_sha256', { length: 64 }).notNull(),
  startsAt: timestamp('starts_at', { withTimezone: true }).notNull(),
  endsAt: timestamp('ends_at', { withTimezone: true }).notNull(),
  status: varchar('status', { length: 24 }).notNull().default('draft'),
  createdBy: text('created_by').notNull(),
  acceptedBy: text('accepted_by'),
  acceptedAt: timestamp('accepted_at', { withTimezone: true }),
  provisionedBy: text('provisioned_by'),
  provisionedAt: timestamp('provisioned_at', { withTimezone: true }),
  closedBy: text('closed_by'),
  closedAt: timestamp('closed_at', { withTimezone: true }),
}, (table) => [
  uniqueIndex('product_contracts_version_idx').on(table.engagementId, table.version),
  uniqueIndex('product_contracts_plan_version_idx').on(table.planVersionId),
  uniqueIndex('product_contracts_current_offer_idx').on(table.engagementId).where(sql`${table.status} in ('offered', 'accepted')`),
  uniqueIndex('product_contracts_active_idx').on(table.engagementId).where(sql`${table.status} = 'active'`),
  check('product_contracts_term_check', sql`${table.startsAt} < ${table.endsAt}`),
  check('product_contracts_hash_check', sql`${table.termsSha256} ~ '^[a-f0-9]{64}$'`),
]);

export const productContractFunding = appSchema.table('product_contract_funding', {
  settlementId: uuid('settlement_id').primaryKey().references(() => billingSettlements.id, { onDelete: 'restrict' }),
  checkoutId: uuid('checkout_id').notNull().references(() => billingCheckouts.id, { onDelete: 'restrict' }),
  contractId: uuid('contract_id').notNull().references(() => productContracts.id, { onDelete: 'restrict' }),
  amountMinor: bigint('amount_minor', { mode: 'bigint' }).notNull(),
}, (table) => [
  uniqueIndex('product_contract_funding_checkout_idx').on(table.checkoutId),
  check('product_contract_funding_amount_check', sql`${table.amountMinor} > 0`),
]);

export const productContractUsage = appSchema.table('product_contract_usage', {
  id: uuid('id').defaultRandom().primaryKey(),
  contractId: uuid('contract_id').notNull().references(() => productContracts.id, { onDelete: 'restrict' }),
  requestKey: varchar('request_key', { length: 160 }).notNull(),
  capability: varchar('capability', { length: 40 }).notNull(),
  reservedMinor: bigint('reserved_minor', { mode: 'bigint' }).notNull(),
  actualMinor: bigint('actual_minor', { mode: 'bigint' }),
  pricingSnapshot: jsonb('pricing_snapshot'),
  providerReceipt: jsonb('provider_receipt'),
  recoveryAttemptedAt: timestamp('recovery_attempted_at', { withTimezone: true }),
  reservedProviderCostUsdMicros: bigint('reserved_provider_cost_usd_micros', { mode: 'bigint' }),
  actualProviderCostUsdMicros: bigint('actual_provider_cost_usd_micros', { mode: 'bigint' }),
  status: varchar('status', { length: 16 }).notNull().default('held'),
}, (table) => [
  uniqueIndex('product_contract_usage_request_idx').on(table.contractId, table.requestKey),
  check('product_contract_usage_amount_check', sql`${table.reservedMinor} > 0 and (${table.actualMinor} is null or ${table.actualMinor} between 0 and ${table.reservedMinor})`),
]);
