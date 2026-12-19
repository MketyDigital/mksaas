# P0.04 — shared AI capability contracts (build-first)
Date 2026-12-16. Initial offline slice only; no service activation. Existing central runtime and all public/enterprise paths remain unchanged. The new typed contracts are a preflight boundary to integrate into central admission in P1.02, not a parallel public execution system.

| Capability | Primary documented provider path | Standby / note |
|---|---|---|
| Language | Azure OpenAI Responses API / AI SDK Azure adapter, deployment identifier | Existing approved central providers; stream/function/tool-result loop in P1.02 |
| Native search | Responses web_search tool, citations/results | Per-deployment verification required; no separate search call if native search used |
| Separate search | Microsoft Web IQ POST https://api.microsoft.ai/v3/search/web, resource/AppID auth | Cloudflare Web Search Ceramic; provider selection before request, no silent retry on uncertain charge |
| Image | Azure OpenAI image generation/edit APIs, approved deployment | Approved alternate adapter; validate size/quality/reference support, no implicit model equivalence |
| Speech synthesis | Azure Speech REST or SDK, approved voice/locale, escaped SSML, explicit audio format | Foundry audio model optional; SDK timing events where required |
| Transcription | Speech fast transcription multipart single-file API or supported streaming SDK | Approved Foundry transcription adapter; normalized millisecond segments |
| Video analysis | ARM account token scope, Video Indexer upload/index/poll/insights | Explicit on-demand; private artifact input, no arbitrary public URLs, store normalized insights separately |

Primary documentation reviewed:
- https://ai-sdk.dev/providers/ai-sdk-providers/azure
- https://learn.microsoft.com/en-us/azure/foundry/openai/how-to/web-search
- https://learn.microsoft.com/en-us/rest/api/aifoundry/azureopenai/responses
- https://learn.microsoft.com/en-us/azure/foundry/openai/reference-preview-latest
- https://learn.microsoft.com/en-us/web-iq/reference/web-search
- https://developers.cloudflare.com/web-search/
- https://learn.microsoft.com/en-us/azure/ai-services/speech-service/rest-text-to-speech
- https://learn.microsoft.com/en-us/azure/ai-services/speech-service/fast-transcription-create
- https://learn.microsoft.com/en-us/azure/azure-video-indexer/video-indexer-use-apis
- https://learn.microsoft.com/en-us/rest/api/videoindexer/generate/access-token

The SDK documentation and actual pinned package capabilities must both be tested when writing provider transports. Native search independently metered; Web IQ requires resource/AppID setup and eligibility verification. No assumption that all GPT deployments or image formats have identical capabilities. Search data handling and retention policies must be approved. Real model availability, exact metering, rate limits, supported voices, audio and image dimensions, service quotas and startup credit deductions remain P6.00.

Initial source: src/features/ai-runtime/providers/capability-contracts.ts and .test.ts. Discriminated request validation, product/route/capability/billing preflight, artifact identifiers (not URLs or secrets), normalized output/receipt, unknown usage distinct from zero, explicit provider swap fixture. The pure preflight does not enforce actual authorization or reserve funds; use only trusted server-resolved route/scope, add real tenant and artifact ownership checks, entitlement/rights, atomic reservation and cancellation/reconciliation before integration. Fixture transport exists only in tests. No live endpoints wired. Speech pronunciation, timed captions, native streamed tool/results, provider-specific capability and metering schemas, and transport mapping fixtures remain P0.04 follow-up/P1.02 as applicable. No provider model activation, storage write, or paid API call.

## Offline wire-mapping slice — 2026-12-16
Added capability-mappings.ts and fixture tests. Primary references reopened: https://learn.microsoft.com/en-us/azure/foundry/openai/how-to/web-search (current how-to supersedes stale REST reference note; bill tool_usage.web_search.num_requests, not output item counts; Azure indexed web access, not unrestricted live browsing); https://learn.microsoft.com/en-us/web-iq/reference/web-search (query 1000, maxResults, contentFormat passage, webResults.content); https://developers.cloudflare.com/web-search/how-to-use/ (query 1024, limit 10, items.description); https://learn.microsoft.com/en-us/azure/foundry/reference/rest/images-create-image (generation/PNG/base64, prompt 32000, model-specific dimensions; 2.6 arbitrary resolution must be explicitly accepted); https://learn.microsoft.com/en-us/azure/ai-services/speech-service/rest-text-to-speech ; https://learn.microsoft.com/en-us/rest/api/speechtotext/transcriptions/transcribe ; https://learn.microsoft.com/en-us/azure/azure-video-indexer/transcription-translation-lid-insight . Offline functions do not issue HTTP requests or authorize access. Separate search limits reject rather than truncate/reissue. Unknown counters never treated as free; normalized reported language token/search counts are not a final billing receipt. Image decoding/validation/persistence, edit multipart, richer token classes, complete tool/streaming handling, actual SSML voice timing, binary speech upload, Indexer token/upload/poll lifecycle, complete provider state/error handling and durable commercial reconciliation remain actual adapters in P1/P4/P6; no silent fake success. Image and speech binary data are not returned as public URLs. Fixture only accepts selected documented subset; live provider schemas/capabilities and all receipts required before activation. No model/credential/storage changes.
