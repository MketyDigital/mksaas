import { and, eq } from 'drizzle-orm';
import { z } from 'zod';

import { normalizeCapabilityPrice } from '@/features/product-contracts/server/capability-accounting';
import type { Database } from '@/shared/db';
import { studioLanguageRoutes } from '@/shared/db/schema';

import { conservativeInputTokenUpperBound } from './commercial-estimation';
import { resolveStudioFoundryConnection } from './provider-connections';
import type { StudioCapabilityPrice } from './studio-capability-admission';
import type { CapabilityRoute, SharedCapabilityRequest } from '../providers/capability-contracts';
import { createFoundryLanguageCapability } from '../providers/capability-transports';

const version = z.string().regex(/^[a-zA-Z0-9._-]{1,80}$/);
const decimal = z.string().regex(/^(0|[1-9][0-9]{0,15})(\.[0-9]{1,12})?$/).refine((value) => /[1-9]/.test(value));
const meter = z.strictObject({ minorPerUnit: decimal, providerUsdMicrosPerUnit: decimal });
const tariffSchema = z.strictObject({
  input: meter, cachedInput: meter, output: meter,
  nativeSearch: meter.extend({ maxRequests: z.number().int().min(1).max(10) }).optional(),
});
const policySchema = z.strictObject({
  connectionId: z.uuid(), resource: z.string().regex(/^[a-z0-9][a-z0-9-]{1,62}$/),
  deployment: z.string().trim().min(1).max(100), modelVersion: z.string().trim().min(1).max(100),
  rateVersion: version, tariff: tariffSchema,
});
type Row = typeof studioLanguageRoutes.$inferSelect;
type Connection = Awaited<ReturnType<typeof resolveStudioFoundryConnection>>;
type Language = Extract<SharedCapabilityRequest, { capability: 'language' }>;

function price(row: Row, request: Language): StudioCapabilityPrice {
  const policy = policySchema.parse({ connectionId: row.connectionId, resource: row.resource, deployment: row.deployment,
    modelVersion: row.modelVersion, rateVersion: row.rateVersion, tariff: row.tariff });
  const bytes = new TextEncoder().encode(JSON.stringify(request.messages)).byteLength;
  if (bytes > 64_000 || request.maxOutputTokens > 8192 || request.search === 'separate') throw new Error('Studio language request exceeds approved bounds.');
  const inputBound = conservativeInputTokenUpperBound(bytes).toString();
  const meters = [
    { meter: 'input-tokens', maxQuantity: inputBound, ...policy.tariff.input },
    { meter: 'cached-input-tokens', maxQuantity: inputBound, ...policy.tariff.cachedInput },
    { meter: 'output-tokens', maxQuantity: String(request.maxOutputTokens), ...policy.tariff.output },
  ];
  if (request.search === 'native') {
    const search = policy.tariff.nativeSearch;
    if (!search) throw new Error('Studio native search is not approved.');
    const { maxRequests, ...rates } = search;
    meters.push({ meter: 'web-search-requests', maxQuantity: String(maxRequests), ...rates });
  }
  const selected = { arithmetic: 'decimal-v1' as const, rateVersion: row.rateVersion, routeId: row.id,
    provider: 'azure-openai', deployment: row.deployment, version: row.modelVersion, meters };
  normalizeCapabilityPrice({ ...selected, projectId: request.scope.projectId });
  return selected;
}

function assertConnection(row: Pick<Row, 'connectionId' | 'resource' | 'deployment'>, connection: Connection) {
  if (connection.id !== row.connectionId || connection.resource !== row.resource || connection.deployment !== row.deployment) {
    throw new Error('Studio route does not match the approved provider connection.');
  }
}

/** Internal service; all write callers must authenticate Platform Control Ops. */
export function createStudioLanguageRegistry(database: Database, resolveConnection = resolveStudioFoundryConnection) {
  return {
    async approve(raw: unknown, actor: string, now = new Date()) {
      const policy = policySchema.parse(raw);
      if (!actor) throw new Error('Studio route approval unavailable.');
      assertConnection(policy, await resolveConnection(policy.connectionId));
      // Check maximum legal request bounds before storing any policy.
      price({ ...policy, id: crypto.randomUUID(), enabled: false, approvedBy: actor, approvedAt: now,
        changedBy: actor, changedAt: now }, {
        capability: 'language', scope: { product: 'studio', tenantId: 'fixture', projectId: 'fixture', idempotencyKey: 'fixture' },
        messages: [{ role: 'user', content: 'a'.repeat(63_000) }], maxOutputTokens: 8192,
        search: policy.tariff.nativeSearch ? 'native' : 'off',
      });
      const [row] = await database.insert(studioLanguageRoutes).values({ ...policy, enabled: false,
        approvedBy: actor, approvedAt: now, changedBy: actor, changedAt: now })
        .onConflictDoNothing({ target: studioLanguageRoutes.rateVersion }).returning({ id: studioLanguageRoutes.id });
      if (!row) throw new Error('Studio tariff version already exists; approve a new version.');
      return row;
    },
    async setEnabled(id: string, enabled: boolean, actor: string, now = new Date()) {
      if (!z.uuid().safeParse(id).success || typeof enabled !== 'boolean' || !actor) throw new Error('Studio route action unavailable.');
      const [row] = await database.select().from(studioLanguageRoutes).where(eq(studioLanguageRoutes.id, id)).limit(1);
      if (!row) throw new Error('Studio route unavailable.');
      if (enabled) assertConnection(row, await resolveConnection(row.connectionId));
      await database.update(studioLanguageRoutes).set({ enabled, changedBy: actor, changedAt: now }).where(eq(studioLanguageRoutes.id, id));
    },
    async selectRoute(capability: SharedCapabilityRequest['capability'], scope: Omit<SharedCapabilityRequest['scope'], 'idempotencyKey'>,
      request: SharedCapabilityRequest, rateVersion: string) {
      if (process.env.MKETY_STUDIO_CAPABILITIES_ENABLED !== 'true' || capability !== 'language' || request.capability !== 'language' ||
        scope.product !== 'studio' || request.scope.product !== scope.product || request.scope.tenantId !== scope.tenantId ||
        request.scope.projectId !== scope.projectId || !version.safeParse(rateVersion).success) return null;
      const [row] = await database.select().from(studioLanguageRoutes)
        .where(and(eq(studioLanguageRoutes.rateVersion, rateVersion), eq(studioLanguageRoutes.enabled, true))).limit(1);
      if (!row) return null;
      const selected = price(row, request);
      const connection = await resolveConnection(row.connectionId);
      assertConnection(row, connection);
      const route: CapabilityRoute = { id: row.id, provider: 'azure-openai', deployment: row.deployment, version: row.modelVersion,
        capability: 'language', allowedProducts: ['studio'], billingClass: 'azure-direct', enabled: true,
        nativeSearch: Boolean(tariffSchema.parse(row.tariff).nativeSearch) };
      const adapter = createFoundryLanguageCapability(route, { ...connection,
        maxSearchRequests: tariffSchema.parse(row.tariff).nativeSearch?.maxRequests });
      return { adapter, price: selected, async beforeDispatch() {
        const [current] = await database.select().from(studioLanguageRoutes).where(and(
          eq(studioLanguageRoutes.id, row.id), eq(studioLanguageRoutes.enabled, true))).limit(1);
        if (process.env.MKETY_STUDIO_CAPABILITIES_ENABLED !== 'true' || !current || current.rateVersion !== row.rateVersion ||
          current.connectionId !== row.connectionId || current.resource !== row.resource || current.deployment !== row.deployment ||
          current.modelVersion !== row.modelVersion || JSON.stringify(current.tariff) !== JSON.stringify(row.tariff)) {
          throw new Error('Studio approved route is paused or changed.');
        }
        assertConnection(current, await resolveConnection(current.connectionId));
      } };
    },
  };
}
