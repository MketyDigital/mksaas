# P6 permanent provisioning â€” owner Cloud Shell

Use the exact accepted candidate revision; existing main app, Factsport, database and protected Azure workloads stay unchanged. First run `bash ops/p6/azure-inventory.sh` in Azure Cloud Shell. This is a read-only command sequence: no account default change, keys, deployment, provider registration or resource creation. Verify account ID/state, profiles, regional quota separately, current models, actual storage key exposure, registry/identity inventory, and current sandbox/Indexer presence. The resource list may disclose infrastructure names; share only with authorized operators. If a CLI command is unavailable, preserve its error and do not interpret it as missing resources.

## Permanent resource sequence (after green candidate and inventory)

1. Reuse mkety-ai-gpu-env in westus3 if network and independent workload boundaries are accepted. Reuse existing Foundry hello-3399-resource, existing Luna/Sol/embedding deployments without changing their capacity or route. Deploy only missing approved models after exact quota/rate checks. Do not use the Enterprise deployments as silent fallback.
2. Reuse an existing independently scoped registry/private storage if safe. Otherwise permanent names previously proposed: mkety-shared-prod-rg, mketyprodacr (Basic, admin disabled), mketysharedprod (private StorageV2, no public blob, shared key disabled), mketyjobsprod (dedicated Functions host storage if needed). Names are candidates, not confirmed availability. No mutation to mketystorage campaign backup or Factsport storage.
3. Create distinct scoped identities only where absent. Separate app media, workspace originals, purge, job queue/worker, video controller/reviewer and sandbox execution/cleanup/preview. No subscription Contributor; verify actual operations, narrow resource scope and no guest identity. No raw key dump.
4. Build reviewed immutable images/guest disk once; accept actual upstream digest, license and independent evaluator/meter evidence before GPU activation. Do not start A100 job to test image packaging. Controller journal, control volume and runner volume are separate. One A100, no retries, no overlapping versions; optional T4 only if measured need. No new dedicated CPU plan or GPU environment by default.
5. Configure permanent queue/Functions, private media, speech/Indexer and native sandbox/preview. Exact production names, scopes, TLS, ingress and quota verified before create/update commands. All public admission flags stay false. Configure the existing OCI PostgreSQL as sole primary and verify cache-disabled Hyperdrive; no duplicate writable ledger. No public DNS cutover.
6. Deploy disabled independent Studio package, worker, preview host and portable application candidate. Run the one consolidated private acceptance matrix in ops/portable-app/P6-HOST-SWITCH.md, reuse expensive fixture outputs, record full unsponsored cost and cleanup. P6.01 and P6.02 must also pass before P7 promotion.

## Cost evidence
Run `python3 ops/p6/supplier_cost_report.py EXPORT.csv --resources approved-resource-ids.json --start YYYY-MM-DD --end YYYY-MM-DD` on an authorized **Actual Cost** export for a complete period (end exclusive). This parser expects the listed Cost Details columns, ISO dates (YYYY-MM-DD), and plain decimal values; explicitly normalize unsupported export formats into a separately preserved input before use, never round or drop rows to satisfy parsing. The allowlist is a JSON array of exact resource IDs. Report source SHA, selected resource/meter/unit/currency/charge-type quantities and signed cost totals, with no row reattribution or currency conversion. Process each export snapshot independently; never sum overlapping revised exports. This is an Ops reconciliation input, not a supplier invoice per job, customer charge, or production meter adapter. Keep original export securely; compare aggregate supplier data to measured runtime ledger and explicitly attribute shared/unallocated overhead. Missing evidence is not zero. No credentials or raw customer data sent to the app.

## Still open
Actual allocation meter and independent video content evaluator are not supplied by Azure status APIs. The provider-specific accepted evidence source must be selected and tested; unknown/allocated cancellation stays held. Private MP4 delivery and analysis have separate limits and acceptance gates; see the correction candidate and direct-upload updates below. Native sandbox supports opt-in locked npm/PyPI installs; unrestricted network access remains prohibited. P6.01 Shared Deploy and P6.02 Factsport harness are not complete. Do not label the application fully ready or release on the basis of this runbook.

## Latest candidate flags and evidence setup
Large transfers: after 0090 migration acceptance, MKETY_STUDIO_LARGE_TRANSFERS_ENABLED with existing extended+resumable flags and a separately accepted maxFileBytes agreement allows up to 96 MB MP4 library delivery. Verify length/digest/ETag conditional read, memory, timing, revocation, cancellation and rights before activation. Do not use for inference/analysis/render until those consumers support the size. Registry-only sandbox: verify accepted group/disk and exact three-host policy, immutable Python-enabled image, npm/pip fixtures and egress isolation. Video: choose actual independent allocation telemetry source and review producer; signed evidence adapters are now implemented but require real reviewed evidence (see ops/studio-ltx/README.md). Terminal proof recovery requires MKETY_STUDIO_VIDEO_NON_DISPATCH_RECOVERY_ENABLED and MKETY_STUDIO_VIDEO_TERMINAL_RECOVERY_ENABLED with accepted private launcher version and independent key. No fabricated evidence, no GPU job started by CI, no general internet access. P6.00 cannot be marked complete from offline checks alone.

Late output recovery: with accepted independent evidence producers, enable MKETY_STUDIO_VIDEO_OUTPUT_RECOVERY_ENABLED together with the existing video recovery and non-dispatch lookup gates on the worker only. Recovery reads existing output, repeats independent review and stores a receipt, then normal reconciliation settles it on the next pass. Cancellation, expired rights or unknown execution identity still require explicit reconciliation. No inference replay. Test the private review inbox, evidence volume isolation and cleanup before enabling.


## Consolidated correction candidate

The TypeScript artifact constraint now matches migration 0090. The 96 MB
Studio transfer remains in place. Large MP4 analysis is separately gated by
`MKETY_STUDIO_LARGE_ANALYSIS_ENABLED` and still requires the accepted transfer,
storage identity, private worker and Indexer configuration. The probe spools a
bounded verified stream and Indexer receives a verified multipart stream.
The optional `MKETY_STUDIO_SEEKABLE_PROBE_ENABLED` CPU-worker gate selects a
verified, bounded loopback reader instead of the spool; failures do not fall back.
Keep it off pending native FFprobe and process/egress isolation acceptance. It
does not by itself raise the analysis ceiling or enable Indexer URL ingestion.
The separate 30 GB MP4 analysis candidate requires the large-analysis,
seekable-probe and managed-Indexer-source flags **and** a registered durable
alias-proof resolver. Migration 0096 records the separate alias capacity and the
verified Azure version; unresolved attempts retain capacity and must not be
replayed or cleaned up on lease expiry. Production does not yet register the
preparation worker or proof resolver. The legacy multipart/spool ceiling stays at 96 MB; duration and
commercial limits do not change. See the [Azure support matrix](https://learn.microsoft.com/en-us/azure/azure-video-indexer/avi-support-matrix)
for the supplier URL limit, and verify the exact private versioned URL in P6.00.

The independent reviewer now decodes bounded samples and checks stream and
timing constraints before requiring the existing independently signed content
verdict. Sample decoding cannot establish semantic safety or factual fidelity.
The locked-install guest additionally checks the installed dependency tree.
These checks need verification in the provisioned sandbox.

`ops/p6/collect_aca_execution.py` collects read-only ARM execution and Azure
Monitor observations for an exact execution and bounded time window. Requested
resources and execution counts are not billable GPU seconds. An accepted
independent allocation receipt remains necessary. Late signed allocation
receipts exceeding the pinned limit terminate without delivery and preserve
supplier-cost accounting. Validate completed-output recovery, termination and
overruns with real provider evidence before enabling production routes.

No resources were provisioned or deployed by this change. P6 acceptance remains
open until CI and the separately authorized Azure and sandbox acceptance checks
have passed. Do not infer a signed allocation receipt from the observation file.

## GB-scale media foundation (not activated)
Migration 0091 changes only the artifact byte-length representation to bigint; the existing 0090 size constraint remains intact. Review the table rewrite/lock on an isolated database before applying. Existing JavaScript consumers retain safe integer numbers. The legacy browser uploader now hashes incrementally without loading an entire file. A separate v2 manifest supports MP4 up to 30 GB using 8 MB slices, bounded JSON bodies, exact block geometry and bigint allowance arithmetic. Proposed plan caps are 500 MB / 5 GB / 30 GB and 5 GB exports; they are not active entitlements. No v2 route or grant is issued yet. Still required: transactional session persistence, scoped quarantine upload credentials, direct block upload, asynchronous immutable finalization, quota and abandoned-session cleanup, range/proxy delivery, URL ingestion, export workers and accepted independent GPU/review evidence. Do not loosen the legacy constraint or turn on flags before those consumers and live acceptance are complete.

## Direct large-media staging candidate (disabled)

The v2 browser uploader stages 8 MB blocks directly to a single private Azure staging blob using a short-lived, write-only user-delegation SAS. The server persists the grant expiry under the agreement lock before returning a URL. Leased reservations cannot be released by the reservation-only release function.

The worker verifies the staging ETag, block hashes, whole-file SHA-256, size and MP4 signature. Promotion reads with If-Match, stages verified blocks into a separate private artifact container, conditionally commits only when absent, and verifies the destination. A staged upload is never a ready artifact. The worker must still atomically transfer the quota claim, record the immutable revision and recheck rights before delivery.

Before enabling, provision a dedicated private staging container, narrowly scoped data permissions and account-level delegation-key permission, exact-origin CORS for PUT and required Azure headers, bounded grant issuance and staging lifecycle cleanup. SAS write permission does not enforce a byte limit at Azure; monitor staging costs and validate sizes before promotion. Never log SAS URLs. Verify expired grants, abandoned uploads, cleanup and quota reconciliation with real Azure fixtures. No public route, finalization queue, cleanup worker or production flag is enabled by this candidate.


## P6 greenfield media lifecycle â€” current implementation authority
The owner requires the new Studio/workspace system to be built as one intended system, not a permanent compatibility stack. One negotiated `studioUploads` allowance (up to 30 GB per MP4; proposed plan caps 500 MB / 5 GB / 30 GB), one engagement lock and one immutable artifact ledger. Remove the duplicate large-media allowance. Older dated size statements describe development checkpoints, not target release limits. Existing production Mkety/Factsport remain outside the new-system rewrite.
Migration 0094 adds sealed/promoted states, immutable claim transfer, uploader identity and bounded promotion leases. Sealing transfers the allowance claim atomically but never marks ready. The worker composition reauthorizes before and after verified promotion, with at most three attempts and a 15-minute lease. No runtime route or worker is activated by this batch. Browser integration, direct route and worker registration, grant renewal, staging cleanup, secure range delivery, large Indexer URL ingestion, GB exports and actual independent allocation/semantic review remain mandatory for P6 closure. Do not apply or activate without isolated DB, Azure abuse/cleanup, throughput and authorization acceptance. No P6 completion claim.

### Direct media composition candidate
The 0094 TypeScript schema is repaired against the exact SQL constraint; no migration history is rewritten. The authenticated `/api/studio/uploads/direct` route now composes reserve/grant/seal; the portal selects direct MP4 when both `MKETY_STUDIO_DIRECT_MEDIA_ENABLED` and `MKETY_STUDIO_LARGE_UPLOAD_SESSIONS_ENABLED` are true. Existing small-object paths do not accept MP4 under that gate. The browser rehashes exact bytes, persists only scoped operation/block checkpoints and renews ten-minute grants before expiry. The separately gated `MKETY_STUDIO_DIRECT_MEDIA_WORKER_ENABLED` timer uses `MKETY_STUDIO_STAGING_CONTAINER`, `MKETY_STUDIO_STAGING_*` and `MKETY_STUDIO_PROMOTION_*` scoped identities, same Blob account and separate final container; verifies the staged ETag and promotes independently. Initial 10-minute processing deadline / 15-minute lease are not throughput acceptance for 30 GB. Keep all flags false until CI, real storage grants/CORS, abuse bounds, expiry/cleanup, rights, range delivery, analysis, exports and full P6 acceptance. No paid or production activity. Staging cleanup and failed-session reconciliation remain open; no premature quota release.

### P6 private playback and staging cleanup candidate

The greenfield worker uses `MKETY_STUDIO_PROMOTION_*` for read-only staging/final access and `MKETY_STUDIO_PROMOTION_SIGNER_*` for user-delegation key issuance and final-blob write authorization. Both require distinct managed identity client IDs; enabled cleanup and sealed recovery also require their own IDs. Promotion sends an HTTPS-only, write-only SAS for the exact final blob, expiring at the persisted claim deadline. Before enabling, verify actual Azure grants, direct final-write permissions across all identities, expiry, request drain, and logging redaction. Do not infer that the shared artifact container is fenced or release quota on an absence observation.
Migration 0095 records staging cleanup separately from artifact readiness. Expired reserved sessions and promoted staging data are eligible only after the grant expires and a one-hour drain interval; reservations without a grant can be released after session expiry plus drain. Dedicated cleanup identity (`MKETY_STUDIO_STAGING_CLEANUP_*`) deletes only the staging key and verifies both block lists are absent; 404 ContainerNotFound, authorization failures, or remaining blocks never release quota. Azure active absence is not proof of physical deletion under soft-delete/version retention. Verify account retention and cost separately. Failed sealed sessions remain held for operator reconciliation; no final artifact deletion. `MKETY_STUDIO_STAGING_CLEANUP_ENABLED` remains off until storage acceptance.
`MKETY_STUDIO_RANGE_MEDIA_ENABLED` adds a same-origin authenticated, rights-checked GET range endpoint for promoted direct MP4s. Each request retrieves at most one aligned 8 MB block and verifies its persisted SHA-256 before returning a 206 subset; authorization is checked again before response. No bearer download URL or whole-file browser buffer for this preview. Browser seek/codec compatibility, open-ended and suffix range behavior, revocation, latency, per-range provider cost and throttling require real host acceptance.

`MKETY_STUDIO_STREAM_DOWNLOAD_ENABLED` separately gates a same-origin native attachment download for promoted direct MP4s, without a bearer URL or a browser Blob buffer. The endpoint supports full responses and single HTTP byte ranges, uses a content digest for `If-Range`, verifies each aligned block before delivery, and checks current rights and revision on fresh database connections before fetch and again before emission. Client cancellation stops further storage reads. Before enabling, verify real browser download and resume, denial after revocation, proxy buffering and timeout behavior, usable throughput, concurrency, DB connection churn, provider limits and egress at approved sizes up to 30 GB. Offline tests are not evidence of host capacity. Indexer URL ingestion and GB export remain outstanding. All production gates remain disabled. No P6 completion claim.

`MKETY_STUDIO_SEALED_RECOVERY_ENABLED` is a separate, default-off Studio worker gate. After three promotion attempts and lease expiry, recovery uses a dedicated read-only final-container identity (`MKETY_STUDIO_SEALED_RECOVERY_*`), pins the destination ETag and verifies the full MP4 plus each block. It rechecks authorization and lease ownership before marking the same revision ready. No copy, deletion, or quota release is performed. An absent committed blob, uncommitted blocks, corruption, revoked access, or inconclusive Azure response leaves the claim held. Use only in a monitored acceptance window: one candidate per tick; inconclusive candidates can be probed again after the lease expires. Confirm scoped RBAC, cost and throughput, and keep the gate off pending host acceptance. Disposition of failed holds without a verified final object is still outstanding.
