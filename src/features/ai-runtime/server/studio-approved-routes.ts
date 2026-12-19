import type { Database } from '@/shared/db';

import type { createPrivateMediaCapabilities } from './private-media-capabilities';
import { createStudioImageRegistry } from './studio-image-registry';
import { createStudioLanguageRegistry } from './studio-language-registry';
import { createStudioSpeechRegistry } from './studio-speech-registry';
import type { createStudioPrivateMedia } from './studio-private-media';
import type { SharedCapabilityRequest } from '../providers/capability-contracts';

/** Trusted server resolver: one capability-specific versioned registry,
 * no fallback between capability, product, tariff or storage provider. */
export function createStudioApprovedRoutes(database: Database, media?: ReturnType<typeof createPrivateMediaCapabilities>['media'], storage?: ReturnType<typeof createStudioPrivateMedia>) {
  const language = createStudioLanguageRegistry(database);
  const image = createStudioImageRegistry(database, { media });
  const speech = createStudioSpeechRegistry(database, storage);
  return async (capability: SharedCapabilityRequest['capability'], scope: Omit<SharedCapabilityRequest['scope'], 'idempotencyKey'>,
    request: SharedCapabilityRequest, rateVersion: string) => {
    if (capability === 'language') return language.selectRoute(capability, scope, request, rateVersion);
    if (capability === 'image') return image.selectRoute(capability, scope, request, rateVersion);
    if (capability === 'speech-synthesis' || capability === 'transcription') return speech.selectRoute(capability, scope, request, rateVersion);
    return null;
  };
}
