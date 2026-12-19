import { and, desc, eq, sql } from 'drizzle-orm';
import { z } from 'zod';

import type { Database } from '@/shared/db';
import { sharedRuntimeControlEvents, sharedRuntimeControls, tenants } from '@/shared/db/schema';

const scopeSchema = z.strictObject({ tenantId: z.uuid(), product: z.enum(['ai-workspace', 'studio']) });
const policySchema = z.strictObject({
  paused: z.boolean(), requestsPerMinute: z.number().int().min(1).max(10000).nullable(),
  alertUsdMicros: z.string().regex(/^[1-9][0-9]{0,17}$/).nullable(),
});
const editSchema = scopeSchema.extend({ expectedVersion: z.number().int().min(0).max(2147483646),
  reason: z.string().trim().min(8).max(240), policy: policySchema });
type Scope = z.infer<typeof scopeSchema>;
type Row = typeof sharedRuntimeControls.$inferSelect;
type Tx = Parameters<Parameters<Database['transaction']>[0]>[0];

function scopeWhere(scope: Scope) {
  return and(eq(sharedRuntimeControls.tenantId, scope.tenantId), eq(sharedRuntimeControls.product, scope.product));
}

function projection(row: Row) {
  return { paused: row.paused, requestsPerMinute: row.requestsPerMinute, alertUsdMicros: row.alertUsdMicros?.toString() ?? null };
}

export function sharedScopedControlsEnabled() {
  return process.env.MKETY_SHARED_SCOPED_CONTROLS_ENABLED === 'true';
}

/** The caller already owns the funded/authorized operation. This is an
 * additional operational guard, NOT a monetary limit or funding substitute.
 * One tenant + product row lock, no platform-wide lock. No policy = no change.
 * A permitted dispatch can finish even if an operator pauses subsequent ones.
 * Rate units are dispatch attempts (including the second model step), not charges.
 */
export async function claimScopedDispatch(tx: Tx, raw: Scope, now?: Date) {
  if (!sharedScopedControlsEnabled()) return;
  const scope = scopeSchema.parse(raw);
  const [row] = await tx.select().from(sharedRuntimeControls).where(scopeWhere(scope)).for('update');
  if (!row) return;
  if (row.paused) throw new Error('Scoped processing temporarily unavailable.');
  if (row.requestsPerMinute === null) return;
  // DB clock is authoritative across app instances; explicit time only for fixtures.
  const [clock] = now ? [{ minute: new Date(Math.floor(now.getTime() / 60000) * 60000).toISOString() }]
    : await tx.select({ minute: sql<string>`date_trunc('minute', clock_timestamp())::text` })
      .from(sharedRuntimeControls).where(eq(sharedRuntimeControls.id, row.id)).limit(1);
  const minute = new Date(clock.minute);
  if (!Number.isFinite(minute.getTime()) || row.windowCount < 0 ||
    (row.windowStart && row.windowStart > minute)) throw new Error('Scoped processing window unavailable.');
  const count = row.windowStart?.getTime() === minute.getTime() ? row.windowCount : 0;
  if (count >= row.requestsPerMinute) throw new Error('Scoped processing rate reached.');
  await tx.update(sharedRuntimeControls).set({ windowStart: minute, windowCount: count + 1 }).where(eq(sharedRuntimeControls.id, row.id));
}

export function createSharedRuntimeControls(database: Database) {
  return {
    async save(raw: unknown, actor: string, now = new Date()) {
      const input = editSchema.parse(raw);
      if (!actor || actor.length > 200) throw new Error('Operator unavailable.');
      return database.transaction(async (tx) => {
        const [tenant] = await tx.select({ id: tenants.id }).from(tenants).where(eq(tenants.id, input.tenantId)).limit(1);
        if (!tenant) throw new Error('Target tenant unavailable.');
        const [previous] = await tx.select().from(sharedRuntimeControls).where(scopeWhere(input)).for('update');
        if ((previous?.version ?? 0) !== input.expectedVersion) throw new Error('Scoped policy changed; reload before approval.');
        const version = input.expectedVersion + 1;
        const values = { paused: input.policy.paused, requestsPerMinute: input.policy.requestsPerMinute,
          alertUsdMicros: input.policy.alertUsdMicros === null ? null : BigInt(input.policy.alertUsdMicros),
          changedAt: now, version };
        const [row] = previous
          ? await tx.update(sharedRuntimeControls).set(values).where(eq(sharedRuntimeControls.id, previous.id)).returning()
          : await tx.insert(sharedRuntimeControls).values({ ...values, tenantId: input.tenantId, product: input.product })
            .onConflictDoNothing({ target: [sharedRuntimeControls.tenantId, sharedRuntimeControls.product] }).returning();
        if (!row) throw new Error('Scoped policy changed; reload before approval.');
        await tx.insert(sharedRuntimeControlEvents).values({ controlId: row.id, tenantId: row.tenantId, product: row.product,
          version, actor, reason: input.reason, previous: previous ? projection(previous) : null, next: projection(row), createdAt: now });
        return { id: row.id, version };
      });
    },
    async list() {
      return database.select().from(sharedRuntimeControls).orderBy(desc(sharedRuntimeControls.changedAt)).limit(100);
    },
    async history() {
      return database.select().from(sharedRuntimeControlEvents).orderBy(desc(sharedRuntimeControlEvents.createdAt)).limit(50);
    },
  };
}
