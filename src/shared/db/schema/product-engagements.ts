import { sql } from 'drizzle-orm';
import { check, timestamp, uniqueIndex, uuid, varchar } from 'drizzle-orm/pg-core';

import { billingPlans } from './billing-plans';
import { appSchema } from './schema';
import { tenants } from './tenants';

export const productEngagements = appSchema.table(
  'product_engagements',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'restrict' }),
    productKey: varchar('product_key', { length: 32 }).$type<'enterprise-ai' | 'studio'>().notNull(),
    engagementKey: varchar('engagement_key', { length: 80 }).notNull(),
    billingPlanId: uuid('billing_plan_id').references(() => billingPlans.id, { onDelete: 'restrict' }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    check('product_engagements_product_check', sql`${table.productKey} IN ('enterprise-ai', 'studio')`),
    check('product_engagements_key_check', sql`${table.engagementKey} ~ '^[a-z0-9][a-z0-9_-]{0,79}$'`),
    uniqueIndex('product_engagements_identity_idx').on(table.tenantId, table.productKey, table.engagementKey),
    uniqueIndex('product_engagements_billing_plan_idx').on(table.billingPlanId),
  ],
);
