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
  mapVideoIndexResponse,
  mapWebIqRequest,
  mapWebIqResponse,
} from './capability-mappings';

const scope = { product: 'ai-workspace' as const, tenantId: 'tenant-a', projectId: 'project-a', idempotencyKey: 'job-a' };
const language = { capability: 'language' as const, scope, messages: [{ role: 'user' as const, content: 'Research football.' }], maxOutputTokens: 300, search: 'native' as const };
const search = { capability: 'web-search' as const, scope, query: 'football', limit: 5 };
const image = { capability: 'image' as const, scope, prompt: 'A stadium', aspectRatio: '16:9' as const, referenceArtifactIds: [] };
const speech = { capability: 'speech-synthesis' as const, scope, text: 'A & B <goal>', voice: 'en-GB-Voice', locale: 'en-GB', format: 'wav' as const };
const transcription = { capability: 'transcription' as const, scope, artifactId: 'audio-a', locale: 'en-GB' };
const response = {
  id: 'response-a', status: 'completed',
  output: [{ type: 'web_search_call' }, { type: 'reasoning' }, { type: 'message', content: [{
    type: 'output_text', text: 'Verified result', annotations: [{ type: 'url_citation', url: 'https://example.org/report', title: 'Report' }],
  }] }],
  usage: { input_tokens: 100, output_tokens: 20, input_tokens_details: { cached_tokens: 25 } },
  tool_usage: { web_search: { num_requests: 3 } },
};

describe('Offline provider wire mappings', () => {
  it('maps Foundry native search and respects actual usage counters', () => {
    expect(mapFoundryLanguageRequest(language, 'sol-a')).toMatchObject({ model: 'sol-a', store: false, tools: [{ type: 'web_search' }] });
    expect(mapFoundryLanguageRequest({ ...language, search: 'off' }, 'sol-a')).not.toHaveProperty('tools');
    expect(() => mapFoundryLanguageRequest({ ...language, search: 'separate' }, 'sol-a')).toThrow();
    expect(mapFoundryLanguageResponse(response, true)).toMatchObject({
      text: 'Verified result', providerRequestId: 'response-a',
      citations: [{ url: 'https://example.org/report', title: 'Report' }],
      usage: { status: 'reported', units: [
        { meter: 'input-tokens', quantity: '75' }, { meter: 'cached-input-tokens', quantity: '25' },
        { meter: 'output-tokens', quantity: '20' }, { meter: 'web-search-requests', quantity: '3' },
      ] },
    });
    expect(mapFoundryLanguageResponse({ ...response, tool_usage: undefined }, true).usage).toEqual({ status: 'unknown' });
    expect(() => mapFoundryLanguageResponse({ ...response, status: 'incomplete' }, true)).toThrow();
  });

  it('normalizes separate search results and enforces provider-specific limits', () => {
    expect(mapWebIqRequest(search)).toMatchObject({ maxResults: 5, contentFormat: 'passage' });
    expect(mapCeramicRequest(search)).toEqual({ query: 'football', limit: 5, provider: 'ceramic' });
    expect(() => mapWebIqRequest({ ...search, query: 'a'.repeat(1001) })).toThrow();
    expect(() => mapCeramicRequest({ ...search, limit: 11 })).toThrow();
    const url = 'https://example.org/report';
    const expected = [{ url, title: 'Report', snippet: 'Grounding' }];
    expect(mapWebIqResponse({ webResults: [{ url, title: 'Report', content: 'Grounding' }] }).results).toEqual(expected);
    expect(mapCeramicResponse({ items: [{ url, title: 'Report', description: 'Grounding' }] }).results).toEqual(expected);
    expect(() => mapWebIqResponse({ webResults: [], scopeApplied: false })).toThrow();
    expect(() => mapCeramicResponse({ items: [{ url: 'javascript:alert(1)' }] })).toThrow();
  });

  it('rejects unapproved image sizes and requires a separate edit path', () => {
    expect(mapFoundryImageRequest(image, 'image-a', { '16:9': '1536x864' })).toMatchObject({ size: '1536x864', n: 1, output_format: 'png' });
    expect(() => mapFoundryImageRequest(image, 'image-a', {})).toThrow();
    expect(() => mapFoundryImageRequest(image, 'image-a', { '16:9': '1024x1024' })).toThrow();
    expect(() => mapFoundryImageRequest({ ...image, referenceArtifactIds: ['ref-a'] }, 'image-a', { '16:9': '1536x864' })).toThrow();
    expect(mapFoundryImageResponse({ data: [{ b64_json: 'YWJj' }] })).toMatchObject({ base64: 'YWJj', mimeType: 'image/png', usage: { status: 'unknown' } });
    expect(() => mapFoundryImageResponse({ data: [{ url: 'https://example.org/image.png' }] })).toThrow();
  });

  it('accepts only complete internally consistent cache-aware image usage', () => {
    const usage = { input_tokens: 10, output_tokens: 20, total_tokens: 30,
      input_tokens_details: { text_tokens: 8, image_tokens: 2, cached_tokens: 3,
        cached_tokens_details: { cached_text_tokens: 2, cached_image_tokens: 1 } },
      output_tokens_details: { text_tokens: 0, image_tokens: 20 } };
    const data = [{ b64_json: 'YWJj' }];
    expect(mapFoundryImageResponse({ data, usage }).usage).toEqual({ status: 'reported', units: [
      { meter: 'input-text-tokens', quantity: '6' }, { meter: 'cached-input-text-tokens', quantity: '2' },
      { meter: 'input-image-tokens', quantity: '1' }, { meter: 'cached-input-image-tokens', quantity: '1' },
      { meter: 'output-image-tokens', quantity: '20' },
    ] });
    for (const invalid of [undefined, { ...usage, total_tokens: 31 },
      { ...usage, input_tokens_details: { text_tokens: 8, image_tokens: 2 } },
      { ...usage, input_tokens_details: { ...usage.input_tokens_details, cached_tokens: 4 } },
      { ...usage, output_tokens_details: { text_tokens: 1, image_tokens: 19 } },
      { ...usage, output_tokens: -1 }]) {
      expect(mapFoundryImageResponse({ data, usage: invalid }).usage).toEqual({ status: 'unknown' });
    }
  });

  it('escapes SSML, chooses approved voices and normalizes speech timestamps', () => {
    const result = mapSpeechSynthesisRequest(speech, ['en-GB-Voice']);
    expect(result.body).toContain('A &amp; B &lt;goal&gt;');
    expect(result.outputFormat).toBe('riff-24khz-16bit-mono-pcm');
    expect(() => mapSpeechSynthesisRequest(speech, [])).toThrow();
    expect(mapSpeechTranscriptionDefinition(transcription)).toEqual({ locales: ['en-GB'] });
    const payload = { durationMilliseconds: 5000, combinedPhrases: [{ text: 'Goal' }], phrases: [{ text: 'Goal', offsetMilliseconds: 1000, durationMilliseconds: 700 }] };
    expect(mapSpeechTranscriptionResponse(payload)).toMatchObject({ text: 'Goal', segments: [{ text: 'Goal', startMs: 1000, endMs: 1700 }] });
    expect(() => mapSpeechTranscriptionResponse({ ...payload, durationMilliseconds: 100 })).toThrow();
  });

  it('distinguishes incomplete indexing from completed source timestamps', () => {
    expect(mapVideoIndexResponse({ id: 'video-a', state: 'Processing' })).toEqual({ state: 'pending', providerRequestId: 'video-a' });
    expect(mapVideoIndexResponse({ id: 'video-a', state: 'Failed' })).toMatchObject({ state: 'failed' });
    expect(mapVideoIndexResponse({ id: 'video-a', state: 'Processed', videos: [{ insights: { transcript: [{
      text: 'Goal', instances: [{ start: '0:00:01.25', end: '0:00:02.75', adjustedStart: '0:00:10' }],
    }] } }] })).toMatchObject({ state: 'completed', transcript: [{ text: 'Goal', startMs: 1250, endMs: 2750 }] });
    expect(() => mapVideoIndexResponse({ id: 'video-a', state: 'Processed' })).toThrow();
  });
});
