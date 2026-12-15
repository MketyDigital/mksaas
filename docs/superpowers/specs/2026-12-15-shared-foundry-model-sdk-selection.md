# Shared Foundry model and SDK selection — 2026-12-15

Status: design selection and public billing-policy verification; account deployment and meter acceptance pending. Applies to AI Workspace, Studio and authorized Factsport TV service calls. Existing live products untouched. Companion architecture specs and Phase 0 ledger apply.

## Latest stable SDK
AI SDK 7.1.5 verified as current stable Dec 15 from npm and upstream releases. Target this or newer verified stable at implementation, with matching latest stable compatible @ai-sdk/react, @ai-sdk/azure, @ai-sdk/openai, @ai-sdk/tool-bash, @ai-sdk/tool-web-fetch and optional just-bash adapter. Use the official v6-to-v7 migration guidance and pin accepted exact versions in lockfile. Existing 6.0.42 is not target. Retain central commercial admission, scoped credentials, cancellation, per-step cost settlement, BYOK fail-closed, no default Vercel Gateway. Test Worker/Node and all existing runtime paths before promotion. Use latest stable mutually compatible Azure SDKs, Node supported runtime, LTX/PyTorch/CUDA and media packages; experimental tools behind adapters. No package updates executed in this documentation change.

## Microsoft-billed shortlist
Microsoft startup policy explicitly covers Azure-direct model usage billed as standard Azure consumption; partner/Marketplace meters excluded. Catalog classification is public evidence, not proof of account credit balance, quota or receipt. Verify each deployment and actual meter on sponsorship subscription. Prefer Global Standard pay-per-token, avoid PTU commitments; choose Data Zone only when residency requires. No paid fallback without authorization.

| Role | Model | Billing evidence / acceptance |
|---|---|---|
| Economy chat / summaries / routine tools | gpt-6-luna (2026-09-22) | Direct Azure catalog; benchmark schema/tool reliability and actual rates |
| Smart coding / multimodal reasoning / creative planner | gpt-6.2-sol (2026-11-17) | Direct Azure, GA; Responses API for functions/tools |
| Advanced opt-in | gpt-6.2-astra (2026-11-17) | Direct Azure, GA; strict budget, Responses API |
| Alternative benchmark only | gpt-6.1-terra (2026-10-26) | Direct Azure GA; no mandatory extra deployment |
| Image draft / speed | gpt-image-2.6-flare | Azure OpenAI Global Standard rollout Dec 14, 2026; verify actual account availability |
| Image quality / consistent edits | gpt-image-2.6-sunburst | Same rollout/billing; verify account availability |
| Image fallback | gpt-image-2.5-flare / sunburst | Direct Azure catalog; only if 2.6 unavailable, confirm region |
| Semantic retrieval optional | text-embedding-3-small | Direct Azure catalog; not required day one |
| Video generation | LTX-2.5 | Self-hosted A100, not Foundry fal/Marketplace; compute meter |
| Video understanding | Azure Video Indexer + shared vision model | On-demand native service; verify meter |
| Exact narration | Azure Speech | Native service; verify meter |

Sol and Astra accept text/images and return text, not generated video. Native web search enabled only where supported, independently metered; direct URL/docs/registry tools first; universal Web IQ/CF standby as previously agreed. No Anthropic or unverified partner models on sponsored managed route. Use shared registry with explicit capabilities, billing class, deployment name, model version, rate, region, quota, status, product allowlist and cost caps. Do not hardcode model IDs in UI. Keep existing CF economy/smart routes as approved standby rather than replacing live routing.

Published Microsoft Global Standard short-context Sol $2 input/$10 output, Astra $8/$40 per million; long context Sol $4/$15, Astra $16/$60. Cached reads and cache writes separate. Image 2.6 both: text input $5, image input $8, image output $30 per million tokens; text/image cached input $1.25/$2. Flare not automatically cheaper per token; benchmark accepted asset. Example 100k input/10k output across short-context calls: Sol $0.30, Astra $1.20 before other tools. Luna chat meter to verify independently; Decisions API rate not interchangeable. Model rates subject to change; measure cost per completed task. Existing CF-based low-cost model estimates remain fallback scenarios, not Azure cost promises.

## Capacity
Screenshots confirm available quota but not provisioned capacity. One A100 at illustrative 90 sec/attempt, 1.5 attempts/accepted, 20% overhead = 162 allocated seconds per accepted 5s clip, ~22.2 accepted clips/hour, 1,000 clips ~45 allocated hours/$180 at assumed $4/hr. Example 100 Factsport episodes at four generated clips each = 400 accepted clips, ~18 hours, plus standalone Studio demand. 1000 Studio clips + 100 episodes ~63 A100 hours/month before other jobs. Burst queue and cold start matter; no SLA. At assumed 10 minutes T4 per episode, 100 episodes ~16.7 T4 hours, prefer CPU if cheaper. One each is sensible pilot; protect reserve, throttle/queue, reject over-budget. Actual 4-mode LTX and golden episode benchmarks required.

## References
- https://learn.microsoft.com/en-us/startups/build/getting-started/foundry-model-sponsorship-coverage
- https://learn.microsoft.com/en-us/startups/benefits/use-azure-credits
- https://learn.microsoft.com/en-us/azure/foundry/foundry-models/concepts/models-sold-directly-by-azure
- https://learn.microsoft.com/en-us/azure/foundry/foundry-models/concepts/models-sold-directly-by-azure-region-availability
- https://techcommunity.microsoft.com/blog/azure-ai-foundry-blog/gpt-6-2-astra-and-gpt-6-2-sol-now-generally-available-in-microsoft-foundry/4574122
- https://techcommunity.microsoft.com/blog/azure-ai-foundry-blog/introducing-gpt-image-2-6-flare-and-sunburst-in-microsoft-foundry/4582107
- https://vercel.com/blog/ai-sdk-7-1
- https://github.com/vercel/ai/releases
- https://www.npmjs.com/package/ai

Next: read-only list existing Foundry deployments and available models/versions/SKUs on hello-3399-resource; confirm sponsorship balance and model meter classification in portal; inspect GPU available profiles, storage SKU, queue/container inventory using existing RBAC. Then scoped disposable tests under explicit budget. No secrets, resource provisioning, Factsport repository changes or production changes in this task.

## 2026-12-15 — owner Cloud Shell second inventory and shared service correction
Screenshots (owner supplied, read-only CLI) list successful existing deployments: gpt-5.6-sol-1 / gpt-5.6-sol version 2026-07-09 GlobalStandard capacity 150; gpt-6-luna-1 / gpt-6-luna 2026-09-22 GlobalStandard capacity 1000; text-embedding-3-large v1 Standard capacity 120. Preserve existing deployments and their consumers; capacity values are SKU units, not measured throughput.
Account catalog confirms OpenAI format and GlobalStandard availability: gpt-6-luna 2026-09-22, gpt-6.1-terra 2026-10-26, gpt-6.2-sol and gpt-6.2-astra 2026-11-17, gpt-image-2.6-flare and gpt-image-2.6-sunburst 2026-11-04; text-embedding-3-small v1; gpt-image-2 and 2.5 alternatives also listed. Catalog listing does not prove quota or successful new deployment/inference/credit deduction. Reuse Luna where scoped and capacity permits, preserve legacy Sol/embedding. Next minimal new deployments proposed Sol 6.2 and Image 2.6 Flare; Sunburst optional quality benchmark/third candidate, Astra/Terra optional later. No provisioned throughput or unauthorized replacement. Actual cost/rate/eligibility receipts pending.
Storage mketystorage West US 2 Standard_ZRS StorageV2, public blob access false. Shared TV media Blob (not main Factsport R2). Test RBAC, signed URLs, per-product containers/queues and actual operations. GPU profiles listed supported in West US 3: Consumption-GPU-NC24-A100, Consumption-GPU-NC8as-T4; dedicated profiles also listed but not selected. Existing environment has Consumption profile only per earlier screenshot. No GPU provisioning or actual inference yet.
Owner clarifies existing Function App/Logic App resources are general Mkety resources, not exclusive Factsport; supersedes earlier blanket 'do not reuse' wording. Reuse suitable shared resources subject to plan/runtime/identity/network/capacity/cost inspection. Existing FC1 Functions Flex Consumption and WS1 Logic Apps Standard are specialized plans, not interchangeable generic web app hosting. Add isolated functions/workflows/queues only if supported, independently deployed and scoped; do not modify existing schedules/triggers, credentials, connections, code or production behavior; deployment package replacement can affect all functions/workflows, so prefer separate app boundary if isolation cannot be proven. Durable PostgreSQL state and portable queue contracts remain authoritative; Functions/Logic Apps optional dispatch, webhook, scheduled job or notification adapters, not long-running GPU/code/render hosts. No new App Service plan until host reuse assessment; no additional resource created.
Factsport initial formats clarified: source-duration original highlight to 3D-style animation with source/fact QC, ~3min data-only professional 2D/3D Match Story, weekend roundup. Earlier four-minute example historical; see updated Factsport integration spec for current acceptance and full-duration V2V cost. No Factsport repository changes.
