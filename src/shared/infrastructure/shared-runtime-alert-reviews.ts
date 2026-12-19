import { desc, eq } from 'drizzle-orm';
import { z } from 'zod';

import type { Database } from '@/shared/db';
import { sharedRuntimeAlertReviews, sharedRuntimeControls } from '@/shared/db/schema';

import { readScopedCostAlerts } from './shared-capability-cost-overview';

const command = z.strictObject({ controlId: z.uuid(), expectedVersion: z.number().int().positive(),
  expectedStatus: z.enum(['threshold-reached', 'review-required']) });

/** Server-derived alert evidence; never accept a browser-supplied cost or
 * change a commercial or operational policy. Duplicate reviews preserve the
 * original observation; a new policy version permits a new observation. */
export function createSharedRuntimeAlertReviews(database: Database) {
  return {
    async review(raw: unknown, actor: string, now = new Date()) {
      const input = command.parse(raw);
      if (!actor || actor.length > 200) throw new Error('Operator unavailable.');
      return database.transaction(async (tx) => {
        const [policy] = await tx.select().from(sharedRuntimeControls)
          .where(eq(sharedRuntimeControls.id, input.controlId)).for('update');
        if (!policy || policy.version !== input.expectedVersion) throw new Error('Scoped alert policy changed.');
        const [alert] = await readScopedCostAlerts(tx, [policy]);
        if (!alert || alert.status !== input.expectedStatus) throw new Error('Scoped alert changed.');
        const [created] = await tx.insert(sharedRuntimeAlertReviews).values({
          controlId: policy.id, tenantId: policy.tenantId, product: policy.product,
          policyVersion: policy.version, status: alert.status, actor, reviewedAt: now,
          evidence: { thresholdUsdMicros: alert.thresholdUsdMicros, settledUsdMicros: alert.settledUsdMicros,
            heldUsdMicros: alert.heldUsdMicros, reviewRows: alert.reviewRows, basis: 'cumulative-ledger-estimate' },
        }).onConflictDoNothing({ target: [sharedRuntimeAlertReviews.controlId,
          sharedRuntimeAlertReviews.policyVersion, sharedRuntimeAlertReviews.status] }).returning({ id: sharedRuntimeAlertReviews.id });
        return { created: Boolean(created) };
      });
    },
    async list() {
      return database.select().from(sharedRuntimeAlertReviews).orderBy(desc(sharedRuntimeAlertReviews.reviewedAt)).limit(50);
    },
  };
}
