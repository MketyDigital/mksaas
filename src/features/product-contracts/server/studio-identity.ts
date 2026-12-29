import { and, eq } from 'drizzle-orm';

import { withRequestDatabase } from '@/shared/db/request';
import { externalIdentities } from '@/shared/db/schema';
import { generateOpaqueToken } from '@/shared/lib/auth/crypto';
import { createPkcePair } from '@/shared/lib/auth/oidc';
import { createZitadelAdapter } from '@/shared/lib/auth/providers/zitadel';
import { consumeLoginTransaction, createLoginTransaction, createSession, findUserByExternalIdentity } from '@/shared/lib/auth/repository';
import { env } from '@/shared/lib/env';

export const studioOrigin = 'https://studio.mkety.com';
const callback = `${studioOrigin}/api/studio/auth/callback`;
export const studioCookie = '__Host-mkety_studio';
export const studioStateCookie = '__Host-mkety_studio_state';

function configuration() {
  const clientId = process.env.MKETY_STUDIO_AUTH_CLIENT_ID;
  if (process.env.MKETY_STUDIO_AUTH_ENABLED !== 'true' || !clientId || clientId === env.MKETY_AUTH_CLIENT_ID) {
    throw new Error('Studio identity is unavailable.');
  }
  return { clientId, provider: createZitadelAdapter({ issuer: env.MKETY_AUTH_ISSUER, clientId,
    clientSecret: process.env.MKETY_STUDIO_AUTH_CLIENT_SECRET, redirectUri: callback, postLogoutRedirectUri: studioOrigin }) };
}

export async function beginStudioLogin() {
  const { clientId, provider } = configuration();
  const state = generateOpaqueToken();
  const nonce = generateOpaqueToken();
  const pkce = await createPkcePair();
  await withRequestDatabase((database) => createLoginTransaction({ state, provider: `studio:${clientId}`,
    verifier: pkce.verifier, nonce, returnTo: '/', expiresAt: new Date(Date.now() + 600_000) }, database));
  const url = await provider.createAuthorizationUrl({ state, nonce, codeChallenge: pkce.challenge,
    redirectUri: callback, returnTo: '/', prompt: 'login' });
  return { state, url };
}

export async function completeStudioLogin(code: string, state: string) {
  const { clientId, provider } = configuration();
  const transaction = await withRequestDatabase((database) => consumeLoginTransaction(state, database));
  if (!transaction || transaction.provider !== `studio:${clientId}`) throw new Error('Invalid Studio login.');
  const identity = await provider.exchangeCode({ code, verifier: transaction.verifier, nonce: transaction.nonce, redirectUri: callback });
  return withRequestDatabase(async (database) => {
    const user = await findUserByExternalIdentity(identity.provider, identity.subject, database);
    if (!user) throw new Error('Studio access requires an existing Mkety identity.');
    const subjects = await database.select({ subject: externalIdentities.subject }).from(externalIdentities).where(and(
      eq(externalIdentities.userId, user.id), eq(externalIdentities.provider, 'zitadel'),
    )).limit(2);
    if (subjects.length !== 1 || subjects[0].subject !== identity.subject) throw new Error('Studio identity must be unambiguous.');
    return createSession(user.id, new Date(Date.now() + 8 * 3_600_000), database, 'studio');
  });
}
