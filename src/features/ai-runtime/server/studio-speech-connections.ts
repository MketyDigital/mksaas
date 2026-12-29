import { and, eq, isNull } from 'drizzle-orm';
import { z } from 'zod';

import type { Database } from '@/shared/db';
import { aiProviderConnections } from '@/shared/db/schema';
import { decryptConnectionSecret, encryptConnectionSecret } from '@/shared/security/connection-secrets';

const connection = z.strictObject({
  resource: z.string().regex(/^[a-z0-9][a-z0-9-]{1,62}$/),
  region: z.string().regex(/^[a-z][a-z0-9]{1,40}$/),
  apiKey: z.string().trim().min(8).max(512),
});
const metadata = z.object({ resource: connection.shape.resource, region: connection.shape.region });
function speechConnections(database: Database, mode: 'studio-speech' | 'workspace-speech') {
  function scope(id?: string) {
  return and(isNull(aiProviderConnections.tenantId), isNull(aiProviderConnections.projectId),
    eq(aiProviderConnections.providerKey, 'azure-speech'), eq(aiProviderConnections.mode, mode),
    ...(id ? [eq(aiProviderConnections.id, id)] : []));
}

/** Ops-only isolated connection mode. Never enters the central language/BYOK
 * connection list or implicit provider routing. No credentials in route JSON. */
  return {
    async save(raw: unknown, actor: string, id?: string, now = new Date()) {
      if (!actor || (id !== undefined && !z.uuid().safeParse(id).success)) throw new Error('Speech connection unavailable.');
      const { resource, region, apiKey } = connection.parse(raw);
      const secretRef = await encryptConnectionSecret({ apiKey });
      const endpointUrl = `https://${resource}.cognitiveservices.azure.com`;
      if (id) {
        const [row] = await database.select().from(aiProviderConnections).where(scope(id)).limit(1);
        if (!row || row.status !== 'active' || row.endpointUrl !== endpointUrl ||
          row.metadata.region !== region || row.metadata.resource !== resource) throw new Error('Speech connection resource cannot change.');
        const [updated] = await database.update(aiProviderConnections).set({ secretRef, updatedAt: now,
          metadata: { ...row.metadata, changedBy: actor, changedAt: now.toISOString() } })
          .where(and(scope(id), eq(aiProviderConnections.status, 'active'))).returning({ id: aiProviderConnections.id });
        if (!updated) throw new Error('Speech connection unavailable.');
        return updated;
      }
      const [created] = await database.insert(aiProviderConnections).values({
        tenantId: null, projectId: null, providerKey: 'azure-speech', mode, status: 'active',
        secretRef, endpointUrl, metadata: { resource, region, approvedBy: actor, approvedAt: now.toISOString() },
        updatedAt: now,
      }).returning({ id: aiProviderConnections.id });
      if (!created) throw new Error('Speech connection unavailable.');
      return created;
    },
    async disable(id: string, actor: string, now = new Date()) {
      if (!actor || !z.uuid().safeParse(id).success) throw new Error('Speech connection unavailable.');
      const [row] = await database.select().from(aiProviderConnections).where(scope(id)).limit(1);
      if (!row) throw new Error('Speech connection unavailable.');
      await database.update(aiProviderConnections).set({ status: 'disabled', updatedAt: now,
        metadata: { ...row.metadata, disabledBy: actor, disabledAt: now.toISOString() } }).where(scope(id));
    },
    async list() {
      return database.select({ id: aiProviderConnections.id, status: aiProviderConnections.status,
        metadata: aiProviderConnections.metadata }).from(aiProviderConnections).where(scope());
    },
    async resolve(id: string) {
      if (!z.uuid().safeParse(id).success) throw new Error('Speech connection unavailable.');
      const [row] = await database.select().from(aiProviderConnections)
        .where(and(scope(id), eq(aiProviderConnections.status, 'active'))).limit(1);
      const parsed = metadata.safeParse(row?.metadata);
      if (!row?.secretRef || !parsed.success ||
        row.endpointUrl !== `https://${parsed.data.resource}.cognitiveservices.azure.com`) throw new Error('Speech connection unavailable.');
      const secret = await decryptConnectionSecret(row.secretRef);
      const key = connection.shape.apiKey.parse(secret.apiKey);
      return { id: row.id, ...parsed.data, apiKey: key };
    },
  };
}

export function createStudioSpeechConnections(database: Database) { return speechConnections(database, 'studio-speech'); }
export function createWorkspaceSpeechConnections(database: Database) { return speechConnections(database, 'workspace-speech'); }
