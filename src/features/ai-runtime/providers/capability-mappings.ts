import { z } from 'zod';

import type { CapabilityUsage, SharedCapabilityRequest, SourceCitation, TimedText } from './capability-contracts';

type RequestOf<C extends SharedCapabilityRequest['capability']> = Extract<SharedCapabilityRequest, { capability: C }>;
const nonnegative = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);
const nonempty = z.string().trim().min(1);
const safeUrl = z.string().url().refine((value) => {
  const url = new URL(value);
  return ['http:', 'https:'].includes(url.protocol) && !url.username && !url.password;
}, 'Invalid citation URL');

const usageSchema = z.object({
  input_tokens: nonnegative,
  output_tokens: nonnegative,
  input_tokens_details: z.object({ cached_tokens: nonnegative }).optional(),
});

export function mapFoundryLanguageRequest(request: RequestOf<'language'>, deployment: string) {
  if (!deployment.trim()) throw new Error('Missing approved deployment.');
  if (request.search === 'separate') throw new Error('Separate search must be orchestrated before language execution.');
  return {
    model: deployment,
    input: request.messages,
    max_output_tokens: request.maxOutputTokens,
    store: false,
    ...(request.search === 'native' ? {
      tools: [{ type: 'web_search' as const }],
      include: ['web_search_call.action.sources'],
    } : {}),
  };
}

export function mapFoundryLanguageResponse(value: unknown, nativeSearchEnabled: boolean) {
  const response = z.object({
    id: nonempty,
    status: z.literal('completed'),
    output: z.array(z.object({
      type: z.string(),
      content: z.array(z.object({
        type: z.string(),
        text: z.string().optional(),
        annotations: z.array(z.object({
          type: z.string(),
          url: safeUrl.optional(),
          title: z.string().optional(),
        })).optional(),
      })).optional(),
    })),
    usage: usageSchema.optional(),
    tool_usage: z.object({
      web_search: z.object({ num_requests: nonnegative }).optional(),
    }).optional(),
  }).parse(value);
  const texts: string[] = [];
  const citations = new Map<string, SourceCitation>();
  for (const item of response.output) {
    if (item.type !== 'message') continue;
    for (const content of item.content ?? []) {
      if (content.type !== 'output_text' || content.text === undefined) continue;
      texts.push(content.text);
      for (const annotation of content.annotations ?? []) {
        if (annotation.type === 'url_citation' && annotation.url) {
          citations.set(annotation.url, { url: annotation.url, title: annotation.title });
        }
      }
    }
  }
  if (!texts.length) throw new Error('No completed text output.');
  const searchCount = response.tool_usage?.web_search?.num_requests;
  let usage: CapabilityUsage = { status: 'unknown' };
  const tokens = response.usage;
  // Do not invent missing cache/search counters or mark incomplete usage as settled.
  if (tokens && tokens.input_tokens_details &&
      tokens.input_tokens_details.cached_tokens <= tokens.input_tokens &&
      (!nativeSearchEnabled || searchCount !== undefined)) {
    const units = [
      { meter: 'input-tokens', quantity: String(tokens.input_tokens - tokens.input_tokens_details.cached_tokens) },
      { meter: 'cached-input-tokens', quantity: String(tokens.input_tokens_details.cached_tokens) },
      { meter: 'output-tokens', quantity: String(tokens.output_tokens) },
    ];
    if (nativeSearchEnabled) units.push({ meter: 'web-search-requests', quantity: String(searchCount) });
    usage = { status: 'reported', units };
  }
  return { text: texts.join('\n'), citations: [...citations.values()], providerRequestId: response.id, usage };
}

export function mapWebIqRequest(request: RequestOf<'web-search'>) {
  if (request.query.length > 1000) throw new Error('Web IQ query exceeds supported length.');
  return { query: request.query, maxResults: request.limit, contentFormat: 'passage', maxLength: 3000, safeSearch: 'strict' };
}
export function mapCeramicRequest(request: RequestOf<'web-search'>) {
  if (request.query.length > 1024 || request.limit > 10) throw new Error('Ceramic request exceeds supported limits.');
  return { query: request.query, limit: request.limit, provider: 'ceramic' };
}
export function mapWebIqResponse(value: unknown) {
  const response = z.object({
    webResults: z.array(z.object({ url: safeUrl, title: z.string(), content: z.string().optional() })),
    traceId: z.string().optional(),
    scopeApplied: z.boolean().optional(),
  }).parse(value);
  if (response.scopeApplied === false) throw new Error('Requested search scope was not applied.');
  return {
    results: response.webResults.map(({ url, title, content }) => ({ url, title, snippet: content })),
    providerRequestId: response.traceId,
    usage: { status: 'unknown' as const },
  };
}
export function mapCeramicResponse(value: unknown) {
  const response = z.object({
    items: z.array(z.object({ url: safeUrl, title: z.string().optional(), description: z.string().optional() })),
    metadata: z.object({ requestId: z.string().optional() }).optional(),
  }).parse(value);
  return {
    results: response.items.map(({ url, title, description }) => ({ url, title, snippet: description })),
    providerRequestId: response.metadata?.requestId,
    usage: { status: 'unknown' as const },
  };
}

// Size support is server-verified per deployment. Do not silently crop or swap.
export function mapFoundryImageRequest(
  request: RequestOf<'image'>,
  deployment: string,
  approvedSizes: Partial<Record<RequestOf<'image'>['aspectRatio'], string>>,
) {
  if (!deployment.trim()) throw new Error('Missing approved deployment.');
  if (request.referenceArtifactIds.length) throw new Error('Reference images require the separately admitted image-edit transport.');
  if (request.prompt.length > 32000) throw new Error('Image prompt exceeds supported length.');
  const size = approvedSizes[request.aspectRatio];
  if (!size || !/^[1-9]\d*x[1-9]\d*$/.test(size)) throw new Error('Image size not approved for this deployment.');
  const [width, height] = size.split('x').map(Number);
  const [a, b] = request.aspectRatio.split(':').map(Number);
  if (width * b !== height * a) throw new Error('Approved image size has the wrong aspect ratio.');
  return { model: deployment, prompt: request.prompt, n: 1, size, output_format: 'png' };
}
const imageUsageSchema = z.object({
  input_tokens: nonnegative, output_tokens: nonnegative, total_tokens: nonnegative,
  input_tokens_details: z.object({
    text_tokens: nonnegative, image_tokens: nonnegative,
    cached_tokens: nonnegative,
    cached_tokens_details: z.object({ cached_text_tokens: nonnegative, cached_image_tokens: nonnegative }),
  }),
  output_tokens_details: z.object({ image_tokens: nonnegative, text_tokens: nonnegative }).optional(),
});

// This is a deliberately strict cache-aware profile. Do not infer a zero
// cache count from its absence or treat an aggregate as a discounted meter.
// Other SKU-specific profiles must be separately reviewed before routing.
export function mapFoundryImageUsage(value: unknown): CapabilityUsage {
  const parsed = imageUsageSchema.safeParse(value);
  if (!parsed.success) return { status: 'unknown' };
  const { input_tokens, output_tokens, total_tokens, input_tokens_details: detail, output_tokens_details: output } = parsed.data;
  const { text_tokens, image_tokens, cached_tokens, cached_tokens_details: cached } = detail;
  if (BigInt(text_tokens) + BigInt(image_tokens) !== BigInt(input_tokens) ||
      BigInt(input_tokens) + BigInt(output_tokens) !== BigInt(total_tokens) ||
      BigInt(cached.cached_text_tokens) + BigInt(cached.cached_image_tokens) !== BigInt(cached_tokens) ||
      cached.cached_text_tokens > text_tokens || cached.cached_image_tokens > image_tokens ||
      (output && (output.text_tokens !== 0 || output.image_tokens !== output_tokens))) {
    return { status: 'unknown' };
  }
  return { status: 'reported', units: [
    { meter: 'input-text-tokens', quantity: String(text_tokens - cached.cached_text_tokens) },
    { meter: 'cached-input-text-tokens', quantity: String(cached.cached_text_tokens) },
    { meter: 'input-image-tokens', quantity: String(image_tokens - cached.cached_image_tokens) },
    { meter: 'cached-input-image-tokens', quantity: String(cached.cached_image_tokens) },
    { meter: 'output-image-tokens', quantity: String(output_tokens) },
  ] };
}

export function mapFoundryImageResponse(value: unknown) {
  const response = z.object({
    data: z.array(z.object({ b64_json: z.string().min(4).max(64_000_000).regex(/^[A-Za-z0-9+/]+={0,2}$/) })).length(1),
    output_format: z.literal('png').optional(),
    usage: z.unknown().optional(),
  }).parse(value);
  // Intermediate bytes only; transport must decode, validate PNG and persist privately.
  return { base64: response.data[0].b64_json, mimeType: 'image/png' as const, usage: mapFoundryImageUsage(response.usage) };
}

function escapeXml(value: string): string {
  if (/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/.test(value)) throw new Error('Invalid XML control character.');
  return value.replace(/[&<>"']/g, (character) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;',
  })[character]!);
}
export function mapSpeechSynthesisRequest(request: RequestOf<'speech-synthesis'>, approvedVoices: readonly string[]) {
  if (!approvedVoices.includes(request.voice)) throw new Error('Voice not approved for this deployment.');
  if (!/^[A-Za-z]{2,8}(?:-[A-Za-z0-9]{1,8})*$/.test(request.locale)) throw new Error('Invalid speech locale.');
  return {
    contentType: 'application/ssml+xml',
    outputFormat: request.format === 'wav' ? 'riff-24khz-16bit-mono-pcm' : 'audio-16khz-128kbitrate-mono-mp3',
    body: '<speak version="1.0" xmlns="http://www.w3.org/2001/10/synthesis" xml:lang="' +
      escapeXml(request.locale) + '"><voice name="' + escapeXml(request.voice) + '">' +
      escapeXml(request.text) + '</voice></speak>',
  };
}
export function mapSpeechTranscriptionDefinition(request: RequestOf<'transcription'>) {
  return request.locale ? { locales: [request.locale] } : {};
}
export function mapSpeechTranscriptionResponse(value: unknown) {
  const response = z.object({
    durationMilliseconds: nonnegative,
    combinedPhrases: z.array(z.object({ text: z.string() })),
    phrases: z.array(z.object({ text: z.string(), offsetMilliseconds: nonnegative, durationMilliseconds: nonnegative })),
  }).parse(value);
  const segments = response.phrases.map((phrase) => {
    const endMs = phrase.offsetMilliseconds + phrase.durationMilliseconds;
    if (endMs > response.durationMilliseconds) throw new Error('Transcript timestamp exceeds media duration.');
    return { text: phrase.text, startMs: phrase.offsetMilliseconds, endMs };
  });
  return { text: response.combinedPhrases.map((phrase) => phrase.text).join('\n'), segments,
    sourceDurationMs: response.durationMilliseconds, usage: { status: 'unknown' as const } };
}

function timestampMs(value: string): number {
  const match = /^(\d{1,6}):([0-5]\d):([0-5]\d)(?:\.(\d{1,7}))?$/.exec(value);
  if (!match) throw new Error('Invalid Video Indexer timestamp.');
  return (Number(match[1]) * 3600 + Number(match[2]) * 60 + Number(match[3])) * 1000 +
    Math.floor(Number('0.' + (match[4] ?? '0')) * 1000);
}
export function mapVideoIndexResponse(value: unknown) {
  const response = z.object({
    state: z.enum(['Uploaded', 'Processing', 'Processed', 'Failed']),
    id: nonempty,
    videos: z.array(z.object({
      insights: z.object({
        transcript: z.array(z.object({
          text: z.string(),
          instances: z.array(z.object({ start: z.string(), end: z.string() })),
        })).optional(),
      }),
    })).optional(),
  }).parse(value);
  if (response.state === 'Failed') return { state: 'failed' as const, providerRequestId: response.id };
  if (response.state !== 'Processed') return { state: 'pending' as const, providerRequestId: response.id };
  if (response.videos?.length !== 1) throw new Error('Expected exactly one indexed media item.');
  const transcript: TimedText[] = [];
  for (const phrase of response.videos[0].insights.transcript ?? []) {
    for (const instance of phrase.instances) {
      const startMs = timestampMs(instance.start), endMs = timestampMs(instance.end);
      if (endMs < startMs) throw new Error('Invalid transcript interval.');
      transcript.push({ text: phrase.text, startMs, endMs });
    }
  }
  return { state: 'completed' as const, providerRequestId: response.id, transcript,
    usage: { status: 'unknown' as const } };
}
