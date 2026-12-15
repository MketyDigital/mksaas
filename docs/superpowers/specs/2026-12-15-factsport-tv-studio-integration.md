# Factsport TV — integration with Mkety Studio (2026-12-15)

Status: owner-approved shared-system design, not an implementation or Factsport release approval.
Repository authority for this document: MKSaaS only. **Do not edit the Factsport repository as part of this documentation work.** Factsport retains its own product specifications, canonical sports data, release sequence, identity, database, main-system R2, rights/approval gates and publication controls. This is an integration contract for the new Mkety systems; later Factsport changes require separate authorization.
Companions: [AI Workspace](2026-12-14-mkety-ai-workspace-portable-architecture.md), [Mkety Studio](2026-12-15-mkety-studio-ai-video-architecture.md).

## Audited baseline
Read Factsport V2 branch at 4e8938a5c216f307ac7e8e054a2a0be61c96cd16:
- https://github.com/MketyDigital/Factsport/blob/4e8938a5c216f307ac7e8e054a2a0be61c96cd16/docs/product/FACTSPORT-TV-MEDIA-ENGINE-SPEC.md
- https://github.com/MketyDigital/Factsport/blob/4e8938a5c216f307ac7e8e054a2a0be61c96cd16/docs/implementation/TV-001-factsport-tv-engine.md
- https://github.com/MketyDigital/Factsport/blob/4e8938a5c216f307ac7e8e054a2a0be61c96cd16/docs/audit/handoffs/M78-FACTSPORT-TV-AND-PHASED-RELEASE.md
- lib/tv/match-story.ts, lib/tv/captions.ts, lib/tv/svg-scene-renderer.mjs, scripts/render-tv-preview.mjs, scripts/render-tv-blender-proof.py, app/admin/tv, TV migrations 0051–0054, existing YouTube/TikTok primitives.

Source and documented implementation evidence: private admin, deterministic Match Story planner, evidence-linked script editor/review, saved storyboard and 2D/2.5D preview, SVG renderer and short FFmpeg synthetic proof, documented procedural Blender proof, private GLB intake/resumable uploads (512 MiB planned/source support), rights review, episode/scene schema and publish approval guard, YouTube resumable and TikTok inbox-draft primitives. Complete 3–5 minute production renderer, audio/voice integration, integrated durable render orchestration, authorized publishing and full staging acceptance remain outstanding. No fresh runtime test or stadium/rights verification performed. Current audited spec says Media cutover -> TV completion/cutover -> Predict; preserve existing services, do not infer production release from branch code.

## Product boundaries
Factsport TV is an internal football production desk, not a standalone AI generator or live match broadcaster. Four show directors stay in Factsport:
| Show | Runtime | Inputs |
|---|---|---|
| Match Story (first) | 3–5 min, nominal 4 | Verified final match, events, lineups, stats, standings and cleared footage |
| Factsport Daily | 3–7 min | Reviewed news, fixtures, results |
| Weekend Football Review | 5–12 min | Multiple finalized matches and headlines |
| Monday Team of the Week/Table Changes | 4–8 min | Verified player performance and standings deltas; no unsupported rankings |

Three production modes share versioned EpisodePlan, provenance, QC, render/approval/outbox contracts:
A data-only complete fallback: frozen facts, original narration, exact 2D graphics and clearly illustrative 3D.
B licensed highlight-assisted PRIMARY: unchanged originals, approved clip ranges, synchronized match events, overlays/narration/captions, separate derivative. Indexer suggests moments; editor verifies match-time offset, event/player and clip rights. Do not generatively change actual match action.
C advanced reconstruction: licensed tracking coordinates preferred; otherwise sports-specific vision/calibration/tracking and human corrections. Separately gated; low confidence blocks or falls back to A/B. Clearly label reconstruction; never invent trajectories, identities or present as recorded replay.

## Shared services, not a separate AI video platform
| Requirement | Studio shared backend | Factsport responsibility |
|---|---|---|
| Original evidence-linked scripts | Central AI/AI SDK | Canonical frozen facts, editor review, no copied commentary |
| Cinematic intros, creative illustrations, animated artwork | LTX-2.5 on A100 | Approved brief, rights, truthful labels |
| Text/image/audio/video-conditioned creative clips | Same LTX family | Select appropriate mode, no fake match action |
| Footage analysis, speech/OCR/shot timestamps | Azure Video Indexer on demand | Candidate moment reconciliation, rights and actual football truth |
| Exact narration | Azure Speech TTS or human upload | Approved text, pronunciation, voice rights |
| Captions and audio assembly | FFmpeg/FFprobe, timestamped narration/Indexer | Evidence-linked captions, timing/QC |
| Accurate scores, charts, formations | Deterministic SVG/Three.js | Exact data, approved scene templates |
| Actual GLB stadium, controlled 3D | Blender CPU first, T4 if benchmarked | Approved assets/models, camera/scene instructions |
| Trim/join/resize/16:9 and 9:16 outputs | Shared FFmpeg worker | Editorial scene choices |
| Precise reconstruction | Future approved vision/tracking + Blender | Sports-specific calibration and correction, Mode C gate |
| Publishing | Private immutable artifact returned | Existing Factsport approvals, YouTube/TikTok/social credentials and outbox |

LTX cannot guarantee exact scores, names, formations, geometry or player/ball trajectories. It does not consume GLB as an exact 3D renderer. Use deterministic scene data and render Blender/Three.js/SVG instead. Indexer does not establish goal/scorer identity or calibrated trajectories. Advanced future candidates OpenCV, commercially eligible detector, ByteTrack, optional SAM 2 and CVAT; no mandatory deployment before Mode C benchmark. Keep existing Factsport renderer/planner assets and adapt their contracts, do not recreate show directors in Studio.

## GPU and CPU allocation — binding owner limit
Shared AI Workspace + Studio + Factsport TV system may use maximum ONE A100 and ONE T4 total, both scale-to-zero; no additional GPU capacity or automatic overflow. Other A100/T4 instances reserved for unrelated enterprise managed infrastructure. One LTX generation per A100 initially; queue under load. CPU-first for SVG, FFmpeg, audio, preprocessing, simple Blender scenes and other suitable work. Ordinary dedicated VM/VPS or CPU Container Apps Jobs preferred where adequate. T4 only for benchmarked GPU acceleration (complex Blender/optional vision), one replica maximum, no GPU reservation for CPU work. Aggregate cap across apps/jobs/revisions; prevent overlap during rollout and enforce fair product scheduling and cost admission.

## Golden Match Story production example (nominal 4:00)
| Time | Scene | Shared production engine |
|---|---|---|
| 0:00–0:15 | Cinematic opening, verified score | LTX creative atmosphere + Blender/SVG exact branding |
| 0:15–0:45 | Starting lineups | Three.js/Blender/SVG, omit missing facts |
| 0:45–1:10 | First half | Cleared highlights + FFmpeg or labelled Mode A illustrations |
| 1:10–1:25 | Half-time | Exact SVG graphics |
| 1:25–2:35 | Second half | Cleared clips, Indexer suggestions, verified event ordering |
| 2:35–3:15 | Full-time stats | Deterministic graphics |
| 3:15–3:45 | What decided match | Evidence-backed AI draft, reviewed tactical illustration |
| 3:45–4:00 | Closing | Verified result/table implications, branding |
Continuous approved narration, synchronized captions, QC and 16:9 plus 9:16 derivative. Adapt duration to facts; do not pad or invent action. Mode A/B golden fixture from same match; C independent acceptance.

Illustrative mix: 20s generative, 60s controlled 3D, 90s cleared footage, 70s graphics. At assumed $4/A100-hour, four 5s clips × 90s × 1.5 attempts × 1.2 overhead = $0.72; assumed 10 minutes T4 at $1/hour = $0.167 (CPU alternative benchmark); 5 input minutes standard Indexer at $0.09 = $0.45; assumed other AI/narration/CPU $0.20. Total ~$1.54/episode, ~$154/100 before storage/network/rights/human effort/hosting/tax/credits. Not measured; indexing long source footage can dominate (47 input min alone $4.23 at reference rate). Do not index unnecessarily; cache by source/preset/version/rights. Generate only creative portions, never all 240 seconds by default. Benchmark actual four-minute 1080p output and resource cost with one GPU of each type, CPU-first.

## Integration API and ownership
Factsport sends authorized immutable production manifest to Studio API (service identity, tenant/product, episode/revision/idempotency, canonical snapshot digest, approved scene plan, fact/source references, rights grants, visual-truth labels, source clip timecodes/offsets, approved narration, scene assets, output sizes, budget). Studio validates service authorization, asset grant/vendor data handling, contract/internal allocation, job limits and cost, then schedules shared engines; returns job ID, status/progress, QC, immutable artifact digest, signed retrieval, model/render versions, provenance and usage receipt. Never let Studio scrape ESPN, query legacy Supabase or mutate sports data. Factsport remains canonical for corrections and editorial approval. Preserve private originals, source lineage, separate derivative; no unlicensed highlights or identifiable player/voice impersonation. Synthetic/illustrative labels required where appropriate.

Factsport TV video storage uses the shared Studio media infrastructure: Azure Blob active, R2 standby, including video originals, reference footage, TV-specific 3D/media assets, narration, intermediates, and final episodes. Factsport main-system R2 remains active and unchanged for non-TV data. Existing TV R2 intake code is historical implementation evidence, not the target storage architecture; later authorized adapter work must migrate/relink any existing TV assets safely with integrity and rights checks, no main-system migration. Prefer scoped shared artifact references; signed authorized import/export only as necessary (short-lived, size/digest validated, restricted origin); no public buckets or unrestricted cross-product credentials. Separate product data scopes, internal budget ledger and least privilege. No Studio access to social publishing credentials; Factsport retains existing review, QC, approval/outbox, private/unlisted initial upload and explicit public release. Corrections/revocation invalidate derivative access and trigger Factsport correction workflow. No automatic public posting or bypassing legal/platform gates.

## Joint implementation and acceptance
Shared foundation once: AI SDK central runtime, Blob/R2, job state/queue, identity/contracts/usage, static provider implementation (Cloudflare Pages and Azure SWA identical for AI Workspace/Studio), portable OCI/Node and Worker control plane. Parallel AI Workspace and Studio product tracks. Add shared speech, Indexer and deterministic rendering service, not separate Factsport GPU/AI platform.

Phase 0: confirm sponsorship/region rates, GPU caps, LTX four-mode and license, CPU vs T4 Blender, Indexer/Speech, existing renderer contract. Phase 1–5 shared foundation and production capabilities as Studio spec. Phase 6 synthetic/cleared golden episode API acceptance in isolated test harness; actual Factsport adapter work only when separately authorized. Phase 7 independent product and Factsport acceptance, no release until rights, editorial, platform and commercial controls pass.

Acceptance: verified frozen match, A/B fixtures including sparse stats, VAR/revisions, extra time, penalties and missing lineups; rights-cleared footage and GLB, independent review, exact score/names/stats, no invented action, original narration, accurate caption sync, no black frames/clipped titles, loudness, 1080p landscape and 9:16 derivative, failure/retry/idempotency, private signed assets, revoke/correction, one-A100/one-T4 aggregate limit, CPU fallback, cost/throughput/cold-start evidence, cross-product identity and separate usage. Mode C accuracy/calibration/tracking/rights separately gated. Preserve Factsport Media/Predict and existing production boundaries.

No Factsport repository edits, production changes, deployments, GPU provisioning or publishing authorized/performed by this specification.

### 2026-12-15 storage clarification (owner)
All three new-system media/artifact workloads use Azure Blob active with R2 standby; Factsport TV uses Studio's shared media storage, while the main Factsport system keeps its existing R2. Separate product/tenant authorization, retention and cost attribution remain mandatory. No Factsport repo or infrastructure changes authorized here.

## 2026-12-15 — latest stable dependencies, confirmed quota and Foundry selection
Owner requires latest stable SDK and compatible dependencies from day one of new systems, not SDK 6 as target. Existing locked SDK 6.0.42 is historical baseline only. Target AI SDK 7.1.5 (verified npm/upstream Dec 15) or newer stable at implementation, matching React/Azure/OpenAI adapter versions, tool-bash/web-fetch and just-bash where secure and compatible. Pin exact accepted versions; coordinate migration, test Node and Workers, preserve live Public AI/Assist/Mail and commercial gates. Latest compatible stable Blob/Queue SDKs, LTX/PyTorch/CUDA, Blender/FFmpeg; no blind upgrades or experimental API dependency without adapter and acceptance.
Azure Cloud Shell screenshots supplied by owner Dec 15 confirm enabled subscription, mkety-ai-gpu-env in mkety-ai-gpu-rg West US 3, Consumption profile listed, no Container Apps listed. Environment usage zero: A100 0/2, T4 0/2, general purpose cores 0/200, memory optimized cores 0/200, consumption cores 0/100. These are independent quota categories, not 200 cores per GPU. One A100 and one T4 aggregate maximum remains binding; reserve other slots for enterprise. Actual capacity/profile deployment and billing not proven. CPU-first, queue and scale-to-zero. Existing Foundry hello-3399-resource/project hello-3399 West US 3, mketystorage West US 2, mketypostgres West US, mkety-landing-pages West US 2. Existing FC1/WS1 plans belong to Factsport staging; do not reuse. Microsoft.App/Web/Storage/CognitiveServices registered; ContainerRegistry and VideoIndexer not registered. No dedicated new-product App Service plan shown. No new Azure resource created.
Shared model shortlist and billing policy: see [Foundry model and SDK selection](2026-12-15-shared-foundry-model-sdk-selection.md). Azure directly sold models only by default for sponsored managed routes; no silent paid partner fallback. Existing external/BYOK and CF standby policies preserved. Video generation remains self-hosted LTX-2.5. One A100 is a pilot capacity choice, not a proved SLA; benchmark all four modes and actual queue throughput. T4 optional only after CPU rendering benchmark.
