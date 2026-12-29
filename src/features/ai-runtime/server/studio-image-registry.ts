import { and, eq } from 'drizzle-orm';
import { z } from 'zod';

import { normalizeCapabilityPrice } from '@/features/product-contracts/server/capability-accounting';
import type { Database } from '@/shared/db';
import { studioImageRoutes } from '@/shared/db/schema';

import { conservativeInputTokenUpperBound } from './commercial-estimation';
import type { createPrivateMediaCapabilities } from './private-media-capabilities';
import { resolveStudioFoundryConnection } from './provider-connections';
import type { StudioCapabilityPrice } from './studio-capability-admission';
import type { CapabilityRoute, SharedCapabilityRequest } from '../providers/capability-contracts';
import { mapFoundryImageRequest } from '../providers/capability-mappings';

const version = z.string().regex(/^[a-zA-Z0-9._-]{1,80}$/);
const decimal = z.string().regex(/^(0|[1-9][0-9]{0,15})(\.[0-9]{1,12})?$/).refine((value) => /[1-9]/.test(value));
const meter = z.strictObject({ minorPerUnit: decimal, providerUsdMicrosPerUnit: decimal });
const tariff = z.strictObject({ inputText: meter, cachedInputText: meter, inputImage: meter, cachedInputImage: meter, outputImage: meter });
const size = z.strictObject({ dimensions: z.string().regex(/^[1-9][0-9]{0,3}x[1-9][0-9]{0,3}$/),
  maxOutputTokens: z.number().int().min(1).max(1_000_000) });
const ratios = ['1:1', '3:2', '2:3', '16:9', '9:16'] as const;
const sizes = z.partialRecord(z.enum(ratios), size).refine((value) => Object.keys(value).length > 0);
const policySchema = z.strictObject({
  connectionId: z.uuid(), resource: z.string().regex(/^[a-z0-9][a-z0-9-]{1,62}$/),
  deployment: z.string().trim().min(1).max(100), modelVersion: z.string().trim().min(1).max(100),
  rateVersion: version, tariff, sizes,
});
type Row = typeof studioImageRoutes.$inferSelect;
type Connection = Awaited<ReturnType<typeof resolveStudioFoundryConnection>>;
type Image = Extract<SharedCapabilityRequest, { capability: 'image' }>;
type MediaFactory = ReturnType<typeof createPrivateMediaCapabilities>['media'];

function policyFor(row: Row) {
  return policySchema.parse({ connectionId: row.connectionId, resource: row.resource, deployment: row.deployment,
    modelVersion: row.modelVersion, rateVersion: row.rateVersion, tariff: row.tariff, sizes: row.sizes });
}

function dimensionsFor(policy: ReturnType<typeof policyFor>) {
  return Object.fromEntries(ratios.flatMap((ratio) => policy.sizes[ratio] ? [[ratio, policy.sizes[ratio].dimensions]] : []));
}

function price(row: Row, request: Image): StudioCapabilityPrice {
  const policy = policyFor(row);
  const dimensions = dimensionsFor(policy);
  const body = mapFoundryImageRequest(request, row.deployment, dimensions);
  const approvedSize = policy.sizes[request.aspectRatio];
  if (!approvedSize) throw new Error('Studio image size not approved.');
  const [width, height] = approvedSize.dimensions.split('x').map(Number);
  if (width > 4096 || height > 4096) throw new Error('Studio image dimensions exceed supported bounds.');
  const bytes = new TextEncoder().encode(JSON.stringify(body)).byteLength;
  if (bytes > 64_000) throw new Error('Studio image prompt exceeds supported bounds.');
  const inputBound = conservativeInputTokenUpperBound(bytes).toString();
  // Only text-to-image generation is supported. Reference/edit inputs are
  // rejected by the request mapper; nonzero input-image usage needs review.
  const meters = [
    { meter: 'input-text-tokens', maxQuantity: inputBound, ...policy.tariff.inputText },
    { meter: 'cached-input-text-tokens', maxQuantity: inputBound, ...policy.tariff.cachedInputText },
    { meter: 'input-image-tokens', maxQuantity: '0', ...policy.tariff.inputImage },
    { meter: 'cached-input-image-tokens', maxQuantity: '0', ...policy.tariff.cachedInputImage },
    { meter: 'output-image-tokens', maxQuantity: String(approvedSize.maxOutputTokens), ...policy.tariff.outputImage },
  ];
  const selected = { arithmetic: 'decimal-v1' as const, rateVersion: row.rateVersion, routeId: row.id,
    provider: 'azure-openai', deployment: row.deployment, version: row.modelVersion, meters };
  normalizeCapabilityPrice({ ...selected, projectId: request.scope.projectId });
  return selected;
}

function assertConnection(row: Pick<Row, 'connectionId' | 'resource' | 'deployment'>, connection: Connection) {
  if (connection.id !== row.connectionId || connection.resource !== row.resource || connection.deployment !== row.deployment) {
    throw new Error('Studio image route does not match approved provider connection.');
  }
}

function enabled() {
  return process.env.MKETY_STUDIO_CAPABILITIES_ENABLED === 'true' && process.env.MKETY_STUDIO_IMAGE_ENABLED === 'true';
}

/** Internal registry; write callers authenticate Ops. Route selection requires
 * an explicitly configured private media factory, never a public URL store. */
export function createStudioImageRegistry(database: Database, options: {
  resolveConnection?: typeof resolveStudioFoundryConnection; media?: MediaFactory;
} = {}) {
  const resolve = options.resolveConnection ?? resolveStudioFoundryConnection;
  return {
    async approve(raw: unknown, actor: string, now = new Date()) {
      const policy = policySchema.parse(raw);
      if (!actor) throw new Error('Studio image approval unavailable.');
      assertConnection(policy, await resolve(policy.connectionId));
      const candidate = { ...policy, id: crypto.randomUUID(), enabled: false, approvedBy: actor,
        approvedAt: now, changedBy: actor, changedAt: now };
      for (const aspectRatio of ratios) {
        if (!policy.sizes[aspectRatio]) continue;
        price(candidate, { capability: 'image', scope: { product: 'studio', tenantId: 'fixture', projectId: 'fixture', idempotencyKey: 'fixture' },
          prompt: 'a'.repeat(32000), referenceArtifactIds: [], aspectRatio });
      }
      const [row] = await database.insert(studioImageRoutes).values({ ...policy, enabled: false,
        approvedBy: actor, approvedAt: now, changedBy: actor, changedAt: now })
        .onConflictDoNothing({ target: studioImageRoutes.rateVersion }).returning({ id: studioImageRoutes.id });
      if (!row) throw new Error('Studio image tariff version already exists; approve a new version.');
      return row;
    },
    async setEnabled(id: string, value: boolean, actor: string, now = new Date()) {
      if (!z.uuid().safeParse(id).success || typeof value !== 'boolean' || !actor) throw new Error('Studio image route action unavailable.');
      const [row] = await database.select().from(studioImageRoutes).where(eq(studioImageRoutes.id, id)).limit(1);
      if (!row) throw new Error('Studio image route unavailable.');
      if (value) {
        policyFor(row);
        assertConnection(row, await resolve(row.connectionId));
      }
      await database.update(studioImageRoutes).set({ enabled: value, changedBy: actor, changedAt: now }).where(eq(studioImageRoutes.id, id));
    },
    async selectRoute(capability: SharedCapabilityRequest['capability'], scope: Omit<SharedCapabilityRequest['scope'], 'idempotencyKey'>,
      request: SharedCapabilityRequest, rateVersion: string) {
      if (!enabled() || !options.media || capability !== 'image' || request.capability !== 'image' ||
        scope.product !== 'studio' || request.scope.product !== scope.product || request.scope.tenantId !== scope.tenantId ||
        request.scope.projectId !== scope.projectId || !version.safeParse(rateVersion).success) return null;
      const [row] = await database.select().from(studioImageRoutes)
        .where(and(eq(studioImageRoutes.rateVersion, rateVersion), eq(studioImageRoutes.enabled, true))).limit(1);
      if (!row) return null;
      const selected = price(row, request);
      const connection = await resolve(row.connectionId);
      assertConnection(row, connection);
      const route: CapabilityRoute = { id: row.id, provider: 'azure-openai', deployment: row.deployment,
        version: row.modelVersion, capability: 'image', allowedProducts: ['studio'], billingClass: 'azure-direct', enabled: true };
      const adapter = options.media(route, { kind: 'image', endpoint: `https://${connection.resource}.openai.azure.com`,
        apiKey: connection.apiKey, sizes: dimensionsFor(policyFor(row)) });
      return { adapter, price: selected, async beforeDispatch() {
        const [current] = await database.select().from(studioImageRoutes)
          .where(and(eq(studioImageRoutes.id, row.id), eq(studioImageRoutes.enabled, true))).limit(1);
        if (!enabled() || !current || JSON.stringify(policyFor(current)) !== JSON.stringify(policyFor(row))) {
          throw new Error('Studio image route paused or changed.');
        }
        const active = await resolve(current.connectionId);
        assertConnection(current, active);
        if (active.apiKey !== connection.apiKey) throw new Error('Studio image connection changed.');
      } };
    },
  };
}
