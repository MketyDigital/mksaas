# Mkety AI Workspace — agreed portable architecture (2026-12-14)

Status: owner-approved design direction; implementation and provider acceptance pending. This supersedes conflicting scope in the December 10 first-slice spec, not existing production safety gates. Continue draft PR #551; no production cutover authorized.

## Product boundaries
AI Workspace is a simple self-service server-side conversational assistant and application builder: chat about anything, research, upload/analyze files, build websites/apps/games, import/audit/debug/rebuild repositories, edit, test, preview, download, and synchronize GitHub. One conversational interface with automatically selected tools, persistent chats and projects, code/preview/diff/log views. Not another heavyweight ChatGPT/Codex clone. Enterprise AI owns Agent Builder, customer agents, knowledge and managed enterprise workflows; preserve existing agent data and access. Deploy owns hosting, domains, releases and rollback; entitled owner/manager explicitly publishes supported static builds without extra operator approval. Complex infrastructure remains separate. Public AI and Assist are live; leave them and Mail untouched. Enterprise inference remains OFF pending separate acceptance.

## Final stack — owner amendments included
| Component | Day one | Standby / alternative |
|---|---|---|
| Application | Existing MKSaaS, Azure App Service preferred | Cloudflare Workers/Vinext, Container Apps, VM/VPS, other OCI hosts |
| Runtime | Node.js 22+ and portable Docker/OCI build | Existing Cloudflare build |
| AI orchestration | Vercel AI SDK + AI SDK React | Same SDK on both runtimes |
| AI providers | Existing central Mkety AI, Azure Foundry while eligible credits available | Workers AI, approved external providers and BYOK |
| Object storage: files, code, artifacts | **Azure Blob Storage active day one** | **Cloudflare R2 supported standby via S3** |
| Database | Existing PostgreSQL | Portable PostgreSQL |
| File tools | Structured list/read/search/write/patch tools | just-bash only where runtime and security testing passes |
| Real execution | Azure Container Apps Sandboxes, subject to account acceptance | Cloudflare Sandbox or self-hosted OpenSandbox behind common API |
| Web research | Supported native Foundry tools / Azure Web IQ | Cloudflare Web Search Ceramic, subject to quality/access |
| Direct retrieval | HTTP, GitHub, npm, PyPI, known official docs | Same |
| Editor / GitHub | Existing Monaco / Octokit, scoped GitHub App | Same |
| Static publishing | Existing Cloudflare Pages; add Azure Static Web Apps | Deploy provider abstraction |
| Identity / commercial | Existing ZITADEL, billing, credits and entitlements | Same |
| Background jobs | Durable PostgreSQL job state and runtime-specific dispatch | Provider adapters |
| Browser / document tools | Playwright in isolated execution when needed; existing PDF/CSV libraries; add Word/spreadsheet/ZIP libraries as necessary | Managed services only when justified |

Blob and R2 share an object-storage contract (put/get/delete/list, signed upload/download, metadata, checksums). No mandatory duplication; standby is not automatic failover without replication/backups and a tested restore procedure. Prefer Azure credits, but validate covered meters. Preserve separate runtime entrypoints, no mandatory Cloudflare bindings in core logic; direct PostgreSQL for Node, existing Hyperdrive adapter for Workers. No mandatory Vercel hosting/Gateway/Sandbox, DeerFlow, OpenHands, Foundry Agent Service, WebContainers, Kubernetes, separate vector DB or always-on per-user VM.

## Execution and search policy
1. Chat and API tools: ordinary answers, direct document parsing, GitHub tree/files/issues/CI, file edits, static code generation; no sandbox by default.
2. Lightweight server-side virtual filesystem and shell: just-bash only after compatibility, CPU/memory/timeout, filesystem, network and adversarial testing; structured file tools always available. It is not full Linux or npm execution.
3. Actual builds/tests/dependency installs/backend previews: isolated on-demand sandbox; save immutable source/artifacts to Blob, suspend/delete on idle. No platform secrets, scoped short-lived credentials, bounded network, CPU/RAM/time/concurrency. Preview on isolated origin. Never execute customer code in authenticated platform Worker or sensitive platform process.

Models know how to write code without search; model API access does not automatically include internet access. Enable supported native provider search when appropriate (Foundry Responses API, Gemini grounding etc. subject to actual model/region compatibility); universal AI SDK search tools work with compatible models. Native search is metered, not inherently included/free. Prefer known documentation URL fetch, npm/PyPI metadata, GitHub files/search and project context before paid discovery. Use paid search for current/unknown information when useful; do not call native and universal search redundantly. Cite retrieved sources. Enforce SSRF protections, response limits, URL policy and treat retrieved material as untrusted data. No standalone third-party search subscription. Search routing/configuration and credentials follow central encrypted connection rules.

## Existing evidence and technical gaps
PR #551 branch codex/workspace-ai-builder-v1 already has ai ^6.0.42, @ai-sdk/react ^3.0.44, @ai-sdk/openai ^3.0.12, Octokit, Monaco, S3 SDK, PDF/CSV parsers, Zod, Drizzle/Postgres. Inspect lockfile; use compatible existing SDK first, coordinated newer SDK upgrade only after testing. Do not assert just-bash or SDK newer tools work on Workers until smoke passes. Current runCentralAi returns complete responses, supports Workers AI tools, explicitly rejects external managed and BYOK tools. Extend message/tool-result/stream contracts and provider capabilities without bypassing commercial admission. Every model step/tool cost must be reserved/metered/settled idempotently; uncertain outcomes reconciled, BYOK fail-closed, no silent paid fallback. Persist conversation, project revisions, jobs, artifact hashes and usage with tenant/user authorization. Scoped GitHub App selected repos; explicit authorization for external writes, branch/PR by default; no automatic production merges. Deploy consumes immutable verified build artifact and unique application identity, not client-supplied JSON.

Pages provider smoke #48954945490 passed disposable project creation/upload/fetch/delete using existing second token; no new secret required. Candidate #48954949819 passed staging/build/routing/payment/privacy checks, managed commercial acceptance skipped. PR draft, not production. Existing contract/payment issues and Azure SWA provider outstanding. No broad mkety.app wildcard or DNS/Mail/Assist changes.

## Cost planning (USD; estimates, not guarantees)
SDK/open source software has no mandatory license subscription subject to license review. Inference benchmark rates previously discussed: economy $0.10/$0.30, smart $0.15/$0.50, advanced coding $0.95/$4 per million input/output tokens; verify current model availability/rates and benchmark actual completed tasks. Example 300 chats (2k/500 tokens), 30 docs (10k/1.5k), 50 complex (15k/3k), 10 audits (100k/10k), 10 builds (150k/30k) = $0.911 per user in illustrative inference. Ten advanced tasks at 200k/40k add $3.50. Azure sandbox planning rates $0.000024/vCPU-sec + $0.000003/GiB-sec: 1 CPU/2 GiB ten minutes $0.018 before allowances; 10 sessions/user $0.18. CF sandbox requires Workers Paid; verify current rates/allowances. Search planning rates Azure Web IQ $7/1000; CF Ceramic $0.25/1000 plus 5% credit purchase fee; validate current availability/prices, sponsorship and native search rates separately. 50 searches/user cost $0.35 Azure or $0.013125 CF. Thus example inference+Azure execution+Azure search = $1.441/user before storage, app hosting, DB, networking, retries, fees and other overhead; CF search reduces this subtotal to $1.104125. Blob day-one costs depend on region/tier/operations/egress and credit coverage, not R2 pricing. No firm $5/$10 plan promise; target $1–1.50 variable resource envelope on $5 entry plan, measured before pricing. Credits reserve hard cost limits, no unlimited premium inference. Actual spend and credit-funded resource cost tracked independently.

## Implementation sequence
0. Verify SDK lockfile and runtime builds, actual Foundry tool/stream support, model quality and unit cost, just-bash safe subset, Blob/R2 adapter, actual Azure Sandbox create/execute/preview/destroy, search access/price/credit eligibility. Use disposable resources and exact-head tests; no production mutations.
1. Reconcile AGENTS and spec/handoffs; move Agent Builder ownership to Enterprise without deleting data; update existing PR. 
2. Central runtime streaming and tool loops, per-step accounting, persistent conversations, user ownership, cancellation, bounded tool steps.
3. Blob file uploads, document extraction, direct fetch and native/universal search, scoped GitHub import/tree/read/diff/write/branch/PR/CI.
4. Multi-file builder, revision manifests, Monaco, static isolated previews, downloads, structured patches.
5. Azure isolated execution, builds/tests/logs/preview, restore from Blob, quotas/cleanup; provider interface for CF/VM.
6. Immutable artifacts through Deploy, Pages/SWA, rollback; portable Node OCI and Worker builds; App Service candidate acceptance.
7. End-to-end customer journeys, tenant isolation, real accounting/payment gates and production release only by explicit promotion.

Suggested configurable defaults: 8 interactive steps, 20 extended steps subject to budget; 1 CPU/2 GiB normal sandbox, 2 CPU/4 GiB heavier, 2 min idle timeout, 10 min default/30 min extended, one concurrent execution/user, 20 MB document/50 MB compressed ZIP/200 MB extracted, 5 searches per interactive task. Validate and tune, not guaranteed plan entitlements. Use separate job state, leases and idempotency for longer tasks, not an indefinitely held HTTP request.

## Verification resources
- https://ai-sdk.dev/ and https://github.com/vercel/ai
- https://github.com/vercel-labs/just-bash
- https://learn.microsoft.com/en-us/azure/container-apps/sandboxes-overview
- https://developers.cloudflare.com/sandbox/
- https://developers.cloudflare.com/web-search/
- https://learn.microsoft.com/en-us/web-iq/resources/pricing
- https://developers.cloudflare.com/ai-gateway/integrations/vercel-ai-sdk/
- https://github.com/MketyDigital/mksaas/pull/551

All provider availability, prices, credit eligibility and compatibility are to be verified during Phase 0; documentation is a design decision, not evidence of production readiness.
