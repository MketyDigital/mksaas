# Mkety Studio — AI video creation architecture (2026-12-15)

Status: owner-approved design direction; implementation, model/license, quota/billing and production acceptance pending.
Companion specifications: [AI Workspace](2026-12-14-mkety-ai-workspace-portable-architecture.md), [Factsport TV integration](2026-12-15-factsport-tv-studio-integration.md). Continue draft PR #551 on MKSaaS. No production cutover or resource provisioning authorized by this document.

## Product and scope
MKETY ENTERPRISE · AI VIDEO STUDIO, canonical proposed host studio.mkety.com. Standalone sister product to self-service Mkety AI Workspace (app.mkety.com); independently buildable, deployable and operable, connected via authorized shared services. Preserve contract-based engagement: creative brief, agreed capabilities/access/deliverables/limits/pricing/terms, provision under accepted agreement. Not an open signup generator or full Premiere/CapCut-style video editor. Existing videoai.mkety.com landing-page/domain disposition requires separate verification and authorized migration; no DNS changes now.

Primary interface: simple conversational creative assistant, four input modes (text, image, audio, video), reference media uploads, prompt, supported duration/resolution/aspect ratio, estimated cost, generate, progress, preview, regenerate/variation, private creations/media library and download. Shared AI Workspace text/image tools provide scripts, prompts, storyboards and reference images. Video analysis/explanation is an explicit feature. Supporting enhancements only: join clips, trim, captions, basic audio mixing, resize, compress, thumbnails, export. No complex timeline editor or professional editing suite. Internal structured rendering APIs serve Factsport without expanding the public Studio UI.

## Final resource selection
| Component | Selected day-one direction | Alternative/condition |
|---|---|---|
| Application | Separate Azure App Service application, shared suitable App Service Plan if capacity/isolation permits | Portable Node.js 22+ OCI image on Container Apps/VM/VPS/other clouds; Cloudflare Worker-compatible control plane with remote execution |
| Orchestration | Existing Vercel AI SDK + central Mkety AI | Use stable provider contracts; experimental SDK video API behind adapter only |
| Creative text/image/vision | Existing central AI, Foundry while eligible credits available | Approved providers/BYOK subject to product policy |
| Video creation | LTX-2.5 self-hosted model family | Wan family only if required capability fails; no second family deployed day one |
| GPU | Azure Container Apps, one A100 maximum across shared system | Portable GPU inference container |
| Deterministic media rendering | SVG/Three.js/Blender + FFmpeg/FFprobe | CPU-first; at most one T4 for measured acceleration |
| Video analysis | Azure AI Video Indexer on demand, central AI explanation | Sampled frames/transcript/vision where appropriate; Content Understanding not mandatory |
| Narration | Azure Speech TTS, approved voice, human upload fallback | Native LTX audio for creative sound, not exact narration |
| Storage | Azure Blob active for media and artifacts | R2 standby through shared storage interface; no automatic failover without replication/restore |
| Persistence | PostgreSQL shared infrastructure, separate Studio data scope | Portable PostgreSQL |
| Jobs | Azure Storage Queue + PostgreSQL authoritative job state | Portable dispatch adapter |
| Registry | Azure Container Registry where needed | OCI-compatible registry |
| Static hosting | Same shared Cloudflare Pages and Azure Static Web Apps providers as AI Workspace | Same Deploy implementation; SWA acceptance pending |
| Identity, commercial, audit | Existing ZITADEL, billing, contracts, encrypted connection infrastructure | Separate product client, scopes, budgets, ledger and operational controls |

No dedicated editing platform, permanent GPU VM, second video-model subscription, mandatory ComfyUI, Foundry Agent Service, Vercel hosting, separate image model or dedicated queue broker. Use ComfyUI optionally for internal experiments; prefer direct LTX Python inference with a small FastAPI service, PyTorch/CUDA, pinned model weights/adapters and minimal media utilities. CPU rendering can use ordinary dedicated VM/VPS or CPU Container Apps Jobs, not sensitive application processes. Review model/software/codec licenses and source asset rights.

## Binding GPU allocation — owner decision
Owner reports existing Container Apps GPU environment quota of two A100 and two T4 GPU quotas, with separate general-purpose and memory-optimized quotas of 200 cores each and consumption quota of 100 cores, confirmed in owner screenshots. Actual region/capacity/billing not independently verified. Across AI Workspace, Studio and Factsport TV combined, allocate at most **one A100 (80 GB profile) and one T4 (16 GB profile)**. Remaining one A100 and one T4 stay reserved for unrelated enterprise products/customer managed infrastructure. Never automatically use them for shared-system overflow.

A100 runs LTX only when needed; one concurrent generation initially, min 0/max 1. T4 min 0/max 1, optional Blender/vision acceleration only if CPU benchmark justifies it. No T4 required for ordinary generation; no model sharding across GPUs. CPU first for FFmpeg, SVG, charts, simple Blender scenes, audio, preprocessing, code builds and application services. Use normal VM/VPS where more economical. Implement aggregate quota admission across all jobs, apps, revisions and deployments; a per-app max alone is insufficient. Avoid overlapping GPU rollout, reconcile active replicas/leases, queue jobs under load and apply product-specific fairness. Do not promise two-replica throughput. Changing cap requires explicit owner approval.

## Model and pipeline selection
LTX-2.5 is selected as primary candidate based on documented multimodal pipelines, not yet production-certified. One model family, not one weight file; text encoder, VAE, LoRA/control adapters, audio components and upscaler as required. Pin exact versions and hashes.
| Mode | Pipeline candidate | Acceptance |
|---|---|---|
| Text to video | DistilledPipeline / DFRPipeline | Coherent prompt-based audiovisual clip |
| Image to video | DistilledPipeline with image conditioning | Preserve approved subject/reference |
| Audio to video | A2VidPipelineTwoStage | Verify uploaded audio alone (plus optional prompt), synchronization and output audio |
| Video to video | ICLoraPipeline / RetakePipeline | Verify reference-conditioned transformation/partial regeneration; no claim of unrestricted editing |
| Dubbing/keyframes | DubItPipeline / supported conditioning | Optional after quality and rights tests |

LTX software Apache 2.0, weights separate community license with revenue/hosted-service conditions (previously researched $10m threshold); review actual current complete license before commercial access. Wan 2.2 modular fallback: TI2V/A14B, S2V, Animate, compatible VACE/control workflows; multiple weights and acceptance complexity. MiniMax H3 managed reference modes are promising but audio requires visual reference in documented workflow and open-weight geographic/commercial restrictions make it less suitable. Foundry fal third-party models must not be assumed credit-covered. No verified directly Azure-billed managed video model satisfying all four modes was established; prior Sora retirement/catalog inconsistency makes it unsuitable as a dependency. Verify current availability and sponsorship before any managed fallback.

## Performance and economics
Independent reported LTX results previously reviewed: optimized RTX 5090 warm 5s 1280x704 ~18–27s; RTX 4090 5s 1536x1024 ~113s; L40S similar resolution ~63–66s; other community 720p 121-frame reports ~110–190s. Configurations differ, not controlled comparisons or Azure A100 measurements. A100 lacks native FP8 tensor-core acceleration; start with distilled BF16 and benchmark quality/precision/memory. Planning targets only: 5s 720p draft 30–90s; higher quality 60–180s; 10s 60–180s; 20s 2–6min. Benchmark audio/video modes separately. No public SLA before measured evidence.

Planning complete A100 rate $4/hour, T4 $1/hour (assumptions, not regional quote). GPU cost = allocated seconds / 3600 × complete hourly rate, including cold starts, idle time and retries. 5s clip at 90s compute, 1.5 attempts, 20% overhead = $0.18/accepted clip; 1000 clips = 45 allocated hours/$180. One A100 at 90s per attempt has theoretical 40 attempts/hour before overhead; about 22 accepted clips/hour under those assumptions. Queue, do not use reserved GPU. Benchmark cost per accepted clip, not per attempt. Previous $0.05/output-second managed comparison breaks even at 225s per 5s clip at $4/hour before overhead; quality and actual billing vary.

Video Indexer reference rates per input minute: basic audio $0.0126, standard audio $0.024, advanced audio $0.04, standard video $0.09, advanced video $0.15; verify regional meter and combined audio/video charges. Index only when analysis is requested, cache results by source digest/preset/version/authorization; repeated questions reuse existing insights. 1000 x 30s standard-video analyses = $45 before other meters. Indexer provides scenes/shots, speech/timestamps, OCR and structured insights; central AI explains them. Not a player/ball tracker or sports truth authority.

Azure sponsorship: eligible first-party compute/storage/services may be covered; confirm actual GPU, CPU/RAM, Blob, registry, Speech, Indexer, Foundry and search meters individually. Third-party Marketplace/fal models may not be covered. Quota is not free credits or guaranteed capacity. Track resource costs independently of cash after credits. Storage/network, host, database, support, retries, licensing, tax and human work excluded from illustrative compute costs.

## Durable execution and media contracts
Admission validates active contract, approved mode/model, resolution/duration, input type/size, rights/consent, moderation, budget and concurrency. Reserve conservative cost before dispatch. PostgreSQL job state, immutable input manifest/digest, idempotency key, queue delivery with leases/heartbeat/fencing, deduplicated completion, bounded retries, cancellation, reconcile uncertain outcomes; never double charge or dispatch. Use queue-triggered scale-to-zero A100 worker, process consecutive jobs without reload where safe; measure cold start/cache/download/cooldown and avoid baking mutable secrets into images. Store pinned model files/cache on compatible persistent storage; Blob for customer media, cache mount separately tested. GPU worker only receives authorized assets and short-lived scoped access; no platform secrets.

Service API: create generation/render/analysis/speech job, status/progress, cancel, retrieve immutable artifact/receipt, signed asset import/export. Manifest records tenant/product/contract, source digests, rights/consent, operation, model/pipeline/version, limits, output format, safety and provenance metadata. Separate queues or job classes; enforce shared GPU cap and fair scheduling. Store originals privately unchanged; output versioned derivative with checksums and lineage; signed access, retention/revocation, isolated playback. Validate codecs, sizes, malware/archive risks and URL/SSRF boundaries. No arbitrary user-supplied Blender Python/shell on trusted renderer; allowlisted structured scenes and isolated workers. Audit access and data handling; synthetic disclosures, likeness/voice consent and lawful asset reuse. Contract-specific generation seconds, processing, storage, analysis and concurrency; no ordinary AI Workspace allowance charged without authorization.

## Cross-product shared foundation and implementation
AI Workspace may send script/image/reference or request video through authorized Studio API only with active entitlement/contract and separate cost admission. Return artifact reference to builder; Deploy handles authorized static publishing. Factsport TV consumes shared creation, analysis, narration and deterministic rendering without duplicating GPUs/models; retain its editorial and publication authority. Its TV video originals, media assets, narration, intermediate and final artifacts use the same shared Studio Azure Blob storage (R2 standby), with separate authorization scopes; main Factsport system R2 stays unchanged. See companion integration spec.

Phase 0: verify exact SDK versions, Blob/R2, Foundry/native tools, Azure Sandbox, GPU quotas/credits, model license, disposable one-A100 generation of all four modes, cold/warm/caching/scale-zero, one-T4 vs CPU Blender, Indexer and Speech receipts. No production changes.
Phase 1: shared runtime/model registry, storage adapters, durable jobs, identity, contracts/usage, portable Node/Worker builds, shared static providers.
Phase 2: independent Studio application, contract provisioning, media library and safe uploads; parallel AI chat/files.
Phase 3: LTX portable inference service, queue, budget and cap enforcement; parallel AI GitHub/research.
Phase 4: four creation modes, preview, variations, versioned outputs; parallel AI builder.
Phase 5: Indexer + shared AI explanation, Speech, minimal FFmpeg, deterministic render backend; parallel AI Sandbox.
Phase 6: downloads/format variants, shared static hosting, cross-product artifact APIs; Factsport synthetic golden episode and authorized integration candidate.
Phase 7: independent product acceptance, security/rights, real costs, contract/payment, rollback and intentional release. Factsport release separately authorized, no edit to its repository in this documentation task.

## References and verification
- https://github.com/Lightricks/LTX-2 ; https://huggingface.co/Lightricks/LTX-2.5
- https://github.com/Wan-Video/Wan2.2
- https://learn.microsoft.com/en-us/azure/container-apps/gpu-serverless-overview
- https://learn.microsoft.com/en-us/azure/foundry/how-to/fal-ai-models/enable-fal-models
- https://azure.microsoft.com/en-us/pricing/details/ai-video-indexer/
- https://ai-sdk.dev/
No model deployment, benchmark, billing eligibility, production access or GPU provisioning has been performed by saving this specification.

### 2026-12-15 storage clarification (owner)
All three new-system media/artifact workloads use Azure Blob active with R2 standby; Factsport TV uses Studio's shared media storage, while the main Factsport system keeps its existing R2. Separate product/tenant authorization, retention and cost attribution remain mandatory. No Factsport repo or infrastructure changes authorized here.

## 2026-12-15 — latest stable dependencies, confirmed quota and Foundry selection
Owner requires latest stable SDK and compatible dependencies from day one of new systems, not SDK 6 as target. Existing locked SDK 6.0.42 is historical baseline only. Target AI SDK 7.1.5 (verified npm/upstream Dec 15) or newer stable at implementation, matching React/Azure/OpenAI adapter versions, tool-bash/web-fetch and just-bash where secure and compatible. Pin exact accepted versions; coordinate migration, test Node and Workers, preserve live Public AI/Assist/Mail and commercial gates. Latest compatible stable Blob/Queue SDKs, LTX/PyTorch/CUDA, Blender/FFmpeg; no blind upgrades or experimental API dependency without adapter and acceptance.
Azure Cloud Shell screenshots supplied by owner Dec 15 confirm enabled subscription, mkety-ai-gpu-env in mkety-ai-gpu-rg West US 3, Consumption profile listed, no Container Apps listed. Environment usage zero: A100 0/2, T4 0/2, general purpose cores 0/200, memory optimized cores 0/200, consumption cores 0/100. These are independent quota categories, not 200 cores per GPU. One A100 and one T4 aggregate maximum remains binding; reserve other slots for enterprise. Actual capacity/profile deployment and billing not proven. CPU-first, queue and scale-to-zero. Existing Foundry hello-3399-resource/project hello-3399 West US 3, mketystorage West US 2, mketypostgres West US, mkety-landing-pages West US 2. Existing FC1/WS1 plans belong to Factsport staging; do not reuse. Microsoft.App/Web/Storage/CognitiveServices registered; ContainerRegistry and VideoIndexer not registered. No dedicated new-product App Service plan shown. No new Azure resource created.
Shared model shortlist and billing policy: see [Foundry model and SDK selection](2026-12-15-shared-foundry-model-sdk-selection.md). Azure directly sold models only by default for sponsored managed routes; no silent paid partner fallback. Existing external/BYOK and CF standby policies preserved. Video generation remains self-hosted LTX-2.5. One A100 is a pilot capacity choice, not a proved SLA; benchmark all four modes and actual queue throughput. T4 optional only after CPU rendering benchmark.
