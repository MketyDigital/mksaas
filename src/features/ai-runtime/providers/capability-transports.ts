import {
  assertArtifactGrant,
  type PrivateArtifact,
  verifyArtifactBytes,
} from '@/shared/infrastructure/private-artifacts';
import { assertPublicHttpsUrl } from '@/shared/security/outbound-url';
import type { CapabilityRoute, CapabilityUsage, SharedCapabilityAdapter } from './capability-contracts';
import { readFoundryResponseStream } from './foundry-response-stream';
import { measuredSpeechDuration, standardSpeechCharacters, wholeSecondPcmWav } from './speech-metering';
import {
  mapCeramicRequest,
  mapCeramicResponse,
  mapFoundryImageRequest,
  mapFoundryImageResponse,
  mapFoundryLanguageRequest,
  mapFoundryLanguageResponse,
  mapSpeechSynthesisRequest,
  mapSpeechTranscriptionDefinition,
  mapSpeechTranscriptionResponse,
  mapWebIqRequest,
  mapWebIqResponse,
} from './capability-mappings';

type SearchCredentials =
  | { provider: 'web-iq'; apiKey: string }
  | { provider: 'ceramic'; accountId: string; apiToken: string; gatewayId: string };

/** One Responses request with an explicit ceiling on built-in tool calls. */
export function createFoundryLanguageCapability(
  route: CapabilityRoute,
  config: { resource: string; apiKey: string; maxSearchRequests?: number },
  fetcher: typeof fetch = fetch,
): SharedCapabilityAdapter {
  const { resource, apiKey, maxSearchRequests } = config;
  if (route.capability !== 'language' || route.provider !== 'azure-openai' || route.billingClass !== 'azure-direct' ||
    !/^[a-z0-9][a-z0-9-]{1,62}$/.test(resource) || !apiKey ||
    (route.nativeSearch && (!Number.isInteger(maxSearchRequests) || maxSearchRequests! < 1 || maxSearchRequests! > 10))) {
    throw new Error('Invalid Foundry language configuration.');
  }
  return {
    route,
    async execute(request, signal, progress) {
      if (request.capability !== 'language' || (request.search === 'native' && !route.nativeSearch)) {
        throw new Error('Foundry language request is not supported.');
      }
      const native = request.search === 'native';
      const response = await post(`https://${resource}.openai.azure.com/openai/v1/responses`, {
        'Content-Type': 'application/json', 'api-key': apiKey,
      }, JSON.stringify({
        ...mapFoundryLanguageRequest(request, route.deployment),
        ...(native ? { max_tool_calls: maxSearchRequests } : {}),
        ...(progress ? { stream: true } : {}),
      }), signal, fetcher);
      const { text, citations, usage, providerRequestId } = progress
        ? await readFoundryResponseStream(response, native, signal, progress)
        : mapFoundryLanguageResponse(JSON.parse(new TextDecoder().decode(await readBounded(response, 2_000_000))), native);
      return {
        output: { capability: 'language', text, citations },
        receipt: { routeId: route.id, provider: route.provider, deployment: route.deployment, version: route.version,
          providerRequestId, usage },
      };
    },
  };
}

async function post(url: string, headers: HeadersInit, body: BodyInit, signal: AbortSignal, fetcher: typeof fetch) {
  signal.throwIfAborted();
  const response = await fetcher(url, { method: 'POST', headers, body, signal, redirect: 'error' });
  if (!response.ok) {
    await response.body?.cancel().catch(() => {});
    throw new Error('Capability provider request failed.');
  }
  return response;
}

async function readBounded(response: Response, limit: number): Promise<Uint8Array<ArrayBuffer>> {
  if (!response.body) throw new Error('Provider response is empty.');
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const part = await reader.read();
      if (part.done) break;
      size += part.value.byteLength;
      if (size > limit) throw new Error('Provider response exceeds the limit.');
      chunks.push(part.value);
    }
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bytes;
}

export function createSearchCapability(
  route: CapabilityRoute,
  credentials: SearchCredentials,
  fetcher: typeof fetch = fetch,
): SharedCapabilityAdapter {
  if (route.capability !== 'web-search' || route.provider !== credentials.provider) {
    throw new Error('Search route does not match the connection.');
  }
  if (
    credentials.provider === 'ceramic' &&
    (!/^[a-f0-9]{32}$/i.test(credentials.accountId) || !/^[a-z0-9_-]{1,64}$/i.test(credentials.gatewayId))
  ) {
    throw new Error('Invalid search account.');
  }
  return {
    route,
    async execute(request, signal) {
      if (request.capability !== 'web-search') throw new Error('Expected a search request.');
      const webIq = credentials.provider === 'web-iq';
      const url = webIq
        ? 'https://api.microsoft.ai/v3/search/web'
        : `https://api.cloudflare.com/client/v4/accounts/${credentials.accountId}/ai/websearch/`;
      const response = await post(
        url,
        {
          'Content-Type': 'application/json',
          ...(webIq ? { 'x-apikey': credentials.apiKey } : { Authorization: `Bearer ${credentials.apiToken}` }),
        },
        JSON.stringify(
          webIq
            ? mapWebIqRequest(request)
            : { ...mapCeramicRequest(request), options: { gateway: { id: credentials.gatewayId } } },
        ),
        signal,
        fetcher,
      );
      const payload = JSON.parse(new TextDecoder().decode(await readBounded(response, 512_000)));
      if (!webIq && payload?.success === false) throw new Error('Search provider rejected the request.');
      const mapped = webIq ? mapWebIqResponse(payload) : mapCeramicResponse(payload?.result ?? payload);
      return {
        output: { capability: 'web-search', results: mapped.results.slice(0, request.limit) },
        receipt: {
          routeId: route.id,
          provider: route.provider,
          deployment: route.deployment,
          version: route.version,
          providerRequestId: mapped.providerRequestId,
          usage: mapped.usage,
        },
      };
    },
  };
}

type MediaConfig =
  | {
      kind: 'image';
      endpoint: string;
      apiKey: string;
      sizes: Partial<Record<'1:1' | '3:2' | '2:3' | '16:9' | '9:16', string>>;
    }
  | { kind: 'speech-synthesis'; region: string; apiKey: string; voices: readonly string[]; metering?: 'standard-ascii-v1' };

type MediaRequest = Parameters<SharedCapabilityAdapter['execute']>[0];

export function createMediaCapability(
  route: CapabilityRoute,
  config: MediaConfig,
  store: (
    scope: MediaRequest['scope'],
    artifact: { bytes: Uint8Array; mimeType: string },
    signal: AbortSignal,
  ) => Promise<string>,
  fetcher: typeof fetch = fetch,
): SharedCapabilityAdapter {
  if (
    route.capability !== config.kind ||
    route.provider !== (config.kind === 'image' ? 'azure-openai' : 'azure-speech')
  ) {
    throw new Error('Media route does not match the connection.');
  }
  const imageUrl =
    config.kind === 'image'
      ? assertPublicHttpsUrl(config.endpoint, { label: 'Azure image endpoint', allowedSuffixes: ['.openai.azure.com'] })
      : null;
  if (imageUrl && (imageUrl.pathname !== '/' || imageUrl.search || imageUrl.hash || imageUrl.port)) {
    throw new Error('Expected an Azure image resource origin.');
  }
  if (config.kind === 'speech-synthesis') assertSpeechRegion(config.region);
  return {
    route,
    async execute(request, signal) {
      let artifact: { bytes: Uint8Array; mimeType: string };
      let response: Response;
      let usage: CapabilityUsage = { status: 'unknown' };
      if (config.kind === 'image' && request.capability === 'image' && imageUrl) {
        response = await post(
          `${imageUrl.origin}/openai/v1/images/generations`,
          {
            'api-key': config.apiKey,
            'Content-Type': 'application/json',
          },
          JSON.stringify(mapFoundryImageRequest(request, route.deployment, config.sizes)),
          signal,
          fetcher,
        );
        const mapped = mapFoundryImageResponse(
          JSON.parse(new TextDecoder().decode(await readBounded(response, 24_000_000))),
        );
        const bytes = Uint8Array.from(atob(mapped.base64), (char) => char.charCodeAt(0));
        if (![137, 80, 78, 71, 13, 10, 26, 10].every((byte, index) => bytes[index] === byte)) {
          throw new Error('Image provider did not return a PNG.');
        }
        artifact = { bytes, mimeType: mapped.mimeType };
        usage = mapped.usage;
      } else if (config.kind === 'speech-synthesis' && request.capability === 'speech-synthesis') {
        const characters = config.metering === 'standard-ascii-v1' ? standardSpeechCharacters(request.text) : undefined;
        const mapped = mapSpeechSynthesisRequest(request, config.voices);
        response = await post(
          `https://${config.region}.tts.speech.microsoft.com/cognitiveservices/v1`,
          {
            'Ocp-Apim-Subscription-Key': config.apiKey,
            'Content-Type': mapped.contentType,
            'X-Microsoft-OutputFormat': mapped.outputFormat,
          },
          mapped.body,
          signal,
          fetcher,
        );
        const bytes = await readBounded(response, 16_000_000);
        const mimeType = request.format === 'wav' ? 'audio/wav' : 'audio/mpeg';
        const receivedType = response.headers.get('content-type')?.split(';')[0];
        const wave =
          request.format === 'wav' &&
          ['audio/wav', 'audio/x-wav'].includes(receivedType ?? '') &&
          String.fromCharCode(...bytes.subarray(0, 4)) === 'RIFF' &&
          String.fromCharCode(...bytes.subarray(8, 12)) === 'WAVE';
        if (!bytes.length || (!wave && !(request.format === 'mp3' && receivedType === mimeType))) {
          throw new Error('Speech provider returned an invalid audio format.');
        }
        artifact = { bytes, mimeType };
        if (characters !== undefined && response.status === 200) usage = { status: 'reported', units: [{ meter: 'speech-characters', quantity: String(characters) }] };
      } else {
        throw new Error('Expected the configured media capability.');
      }
      signal.throwIfAborted();
      const artifactId = await store(request.scope, artifact, signal);
      if (!/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,199}$/.test(artifactId)) throw new Error('Invalid stored artifact reference.');
      return {
        output: { capability: request.capability, artifactIds: [artifactId] },
        receipt: {
          routeId: route.id,
          provider: route.provider,
          deployment: route.deployment,
          version: route.version,
          providerRequestId:
            response.headers.get('x-request-id') ?? response.headers.get('x-ms-request-id') ?? undefined,
          usage,
        },
      };
    },
  };
}

function assertSpeechRegion(region: string): void {
  if (!/^[a-z][a-z0-9]{1,40}$/.test(region)) throw new Error('Invalid Speech region.');
}

const MAX_TRANSCRIPTION_BYTES = 20_000_000;
const TRANSCRIPTION_EXTENSIONS = new Map([
  ['audio/wav', 'wav'],
  ['audio/mpeg', 'mp3'],
  ['audio/flac', 'flac'],
]);

type TranscriptionRequest = Extract<MediaRequest, { capability: 'transcription' }>;
type TranscriptionSource = {
  /** Resolve an authorized, ready revision for the provided project and artifact ID. */
  resolve(scope: TranscriptionRequest['scope'], artifactId: string, signal: AbortSignal): Promise<PrivateArtifact>;
  /** Read from the revision's configured private store, enforcing the byte limit during retrieval. */
  read(artifact: PrivateArtifact, byteLimit: number, signal: AbortSignal): Promise<ArrayBuffer>;
};

export function createTranscriptionCapability(
  route: CapabilityRoute,
  config: { endpoint: string; apiKey: string; metering?: 'whole-second-pcm-v1'; maxSeconds?: number },
  source: TranscriptionSource,
  fetcher: typeof fetch = fetch,
): SharedCapabilityAdapter {
  if (route.capability !== 'transcription' || route.provider !== 'azure-speech') {
    throw new Error('Transcription route does not match the connection.');
  }
  const endpoint = assertPublicHttpsUrl(config.endpoint, {
    label: 'Azure Speech endpoint',
    allowedSuffixes: ['.cognitiveservices.azure.com'],
  });
  if (endpoint.pathname !== '/' || endpoint.search || endpoint.hash || endpoint.port) {
    throw new Error('Expected an Azure Speech resource origin.');
  }
  return {
    route,
    async execute(request, signal) {
      if (request.capability !== 'transcription') throw new Error('Expected a transcription request.');
      if (request.locale && !/^[A-Za-z]{2,8}(?:-[A-Za-z0-9]{1,8})*$/.test(request.locale)) {
        throw new Error('Invalid transcription locale.');
      }
      signal.throwIfAborted();
      const artifact = await source.resolve(request.scope, request.artifactId, signal);
      assertArtifactGrant(request.scope, artifact.storage, { artifact, expiresInSeconds: 60 });
      const extension = TRANSCRIPTION_EXTENSIONS.get(artifact.contentType);
      if (
        artifact.revision.artifactId !== request.artifactId ||
        artifact.byteLength > MAX_TRANSCRIPTION_BYTES ||
        !extension
      ) {
        throw new Error('Transcription source is unavailable or unsupported.');
      }
      signal.throwIfAborted();
      const bytes = await source.read(artifact, artifact.byteLength, signal);
      await verifyArtifactBytes(artifact, bytes);
      const seconds = config.metering === 'whole-second-pcm-v1' ? wholeSecondPcmWav(bytes) : undefined;
      if (seconds !== undefined && (artifact.contentType !== 'audio/wav' || !Number.isInteger(config.maxSeconds) || seconds > config.maxSeconds!)) throw new Error('Approved PCM WAV unavailable.');
      const form = new FormData();
      form.set('audio', new Blob([bytes], { type: artifact.contentType }), `audio.${extension}`);
      form.set('definition', JSON.stringify(mapSpeechTranscriptionDefinition(request)));
      const response = await post(
        `${endpoint.origin}/speechtotext/transcriptions:transcribe?api-version=2025-10-15`,
        { 'Ocp-Apim-Subscription-Key': config.apiKey },
        form,
        signal,
        fetcher,
      );
      const mapped = mapSpeechTranscriptionResponse(
        JSON.parse(new TextDecoder().decode(await readBounded(response, 4_000_000))),
      );
      return {
        output: { capability: 'transcription', text: mapped.text, segments: mapped.segments },
        receipt: {
          routeId: route.id,
          provider: route.provider,
          deployment: route.deployment,
          version: route.version,
          providerRequestId: response.headers.get('x-ms-request-id') ?? undefined,
          usage: seconds === undefined ? mapped.usage : measuredSpeechDuration(seconds, mapped.sourceDurationMs),
        },
      };
    },
  };
}

/** Request-local PCM dictation. No persistent artifact or storage grant is
 * fabricated; the input ID identifies only the validated request bytes. */
export function createWorkspaceDictationCapability(
  route: CapabilityRoute,
  config: { endpoint: string; apiKey: string; maxSeconds: number; inputId: string; bytes: ArrayBuffer },
  fetcher: typeof fetch = fetch,
): SharedCapabilityAdapter {
  if (route.capability !== 'transcription' || route.provider !== 'azure-speech' ||
      route.allowedProducts.length !== 1 || route.allowedProducts[0] !== 'ai-workspace') throw new Error('Workspace Speech route unavailable.');
  const endpoint = assertPublicHttpsUrl(config.endpoint, { label: 'Azure Speech endpoint', allowedSuffixes: ['.cognitiveservices.azure.com'] });
  if (endpoint.pathname !== '/' || endpoint.search || endpoint.hash || endpoint.port) throw new Error('Expected a Speech resource origin.');
  const seconds = wholeSecondPcmWav(config.bytes);
  if (seconds > config.maxSeconds) throw new Error('Approved dictation duration exceeded.');
  return {
    route,
    async execute(request, signal) {
      if (request.capability !== 'transcription' || request.scope.product !== 'ai-workspace' ||
        request.artifactId !== config.inputId || request.locale !== 'en-US') throw new Error('Workspace dictation input unavailable.');
      const form = new FormData();
      form.set('audio', new Blob([config.bytes], { type: 'audio/wav' }), 'dictation.wav');
      form.set('definition', JSON.stringify(mapSpeechTranscriptionDefinition(request)));
      const response = await post(`${endpoint.origin}/speechtotext/transcriptions:transcribe?api-version=2025-10-15`,
        { 'Ocp-Apim-Subscription-Key': config.apiKey }, form, signal, fetcher);
      const mapped = mapSpeechTranscriptionResponse(JSON.parse(new TextDecoder().decode(await readBounded(response, 4_000_000))));
      return { output: { capability: 'transcription', text: mapped.text, segments: mapped.segments },
        receipt: { routeId: route.id, provider: route.provider, deployment: route.deployment, version: route.version,
          providerRequestId: response.headers.get('x-ms-request-id') ?? undefined,
          usage: measuredSpeechDuration(seconds, mapped.sourceDurationMs) } };
    },
  };
}
