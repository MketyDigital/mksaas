# Assist resource optimization — 2026-12-04

## Baseline and scope
Standalone Assist Worker, its own D1 database, SettlementJournal namespace, queues, KV and R2. No main platform DB or code. Production resource audit exists separately; no measured baseline is asserted here.

### First checkpoint: inference settlement maintenance
- Scheduled inspection previously ran every minute and selected up to 50 assistant and 50 API-key unresolved projections, one DO read per attempt, another RPC for stale started transitions, and projection writes including unchanged timestamps. Missing journal rows could be repeatedly selected. At full due load, 100 reads/minute = 144,000/day, not actual telemetry.
- Add forward migration 0055: separate persisted inspection due timestamp and partial due indexes; no historic deletions or credit changes. Keep 60-second inspection for started attempts, 5-minute checks for result-recorded/missing/unavailable, 15-minute checks for held unknown outcomes. Unresolved money stays held/reviewable. Only actual changes update projection audit timestamps. Never infer no charge from an unavailable journal.
- Group by exact customer and assistant/API-key identity, max 50 per RPC; compact result metadata only, transactional stale-started transition. Conditional D1 update avoids overwriting concurrent resolved projection. Batched due reads and per-scope updates; no-op settlement and unknown markers skip duplicate DO writes.
- Initial attempt projection INSERT/conditional UPSERT RETURNING replaces three sequential D1 calls on fresh attempts; conflict path still verifies exact reservation and request hash. Provider dispatch remains fail-closed on projection failure. No billing rules changed.
- Test scoped batching, due-index plan, missing entries, concurrent settlement, identity conflicts, replay, audit timestamps and settled exclusion in SQLite. Deployment requires full Assist type-check/unit/static gates and D1 migration before Worker release.
- Remaining audit: queue/reply recovery, cron maintenance cadence and indexes, Telegram capability retry backoff, context/cache, owner alert outbox, D1/DO actual usage measurement. No claim of completion or production savings until verified.


### Second checkpoint: queue fallback and maintenance
- Recovery reserves due rows atomically in D1 using one bounded UPDATE RETURNING, after resetting up to 100 expired processing locks in the same batch. No extra per-success write or overlapping duplicate recovery claim. Normal queue delivery/retry stays unchanged; fallback waits 120 seconds after due/last enqueue unless never enqueued or recovering a processing lease. Failure retains bounded fallback eligibility and cannot overwrite progressed/terminal jobs.
- New active-only expression/lease indexes and active Telegram channel index in migration 0056. No terminal history removal.
- Expired prompt cache physical deletion once per 15 scheduled minutes; read-time TTL stays enforced. Failed Telegram capability synchronization has 15-minute retry interval; a newly modified channel remains immediately eligible. Same authenticated webhook logic and active-channel checks.
- Regression tests cover queue eligibility, duplicate recovery, ambiguous send and cache pruning. Remaining: production deployment and measured D1/DO usage, context caching/read paths, remaining schedulers and financial backlog evidence.

### Third checkpoint: context and credit alert request paths
- Memory-disabled conversations return empty history and memory before touching D1 or KV. Memory-enabled requests retain the existing scoped cache-version validation and memory-clear checks. No authorization or billing cache changes.
- Owner credit-alert recipient materialization uses one INSERT OR IGNORE SELECT DISTINCT per claimed event instead of a recipient SELECT and N individual INSERT requests. Existing delivery rows, retry rules, opt-outs, active-channel and customer membership checks remain unchanged.
- Added regression checks for the disabled-memory fast path and one recipient insert statement regardless of owner count. Exact-head CI and production telemetry still required.

### Fourth checkpoint: context misses, DO storage batching, checkout polling
- One latest-message lookup supplies context version ID and timestamp. Cache-miss marker/history/summary reads share a D1 batch; fresh memory-clear state and tenant scope retained. Current-input normalization participates in cache identity; do not populate an old cutoff cache after a concurrent clear.
- Settlement inspection uses one transactional multi-key get and at most one multi-key put per scoped batch. This reduces storage API calls, not necessarily billable rows; settled or unchanged rows are never rewritten by inspection.
- Checkout status watcher reads only the exact customer/reference, avoids hidden-tab reads and overlapping calls, backs off from 5 to 15 to 30 seconds, and expires after 30 minutes even on errors. No provider verification or credit-settlement semantics changed.
- Tests cover the new bounded paths. No production changes or measured savings claimed before CI and deployment.

### Fifth checkpoint: Telegram intake and session validation
- New or retryable webhook event claims use one conditional UPSERT RETURNING; terminal duplicates and active leases remain untouched. Original receipt timestamps preserved.
- Authenticated Telegram transport health writes no longer run on queue replay; identical healthy state writes are capped to one per minute, with immediate recovery from an unhealthy state.
- Portal session validation reads tenant-scoped access controls in the same query. Only expiry normalization uses the existing separate read; revoked, expired, inactive and non-active controls remain enforced.
- Added SQLite webhook replay/lease regression and source guard tests. Exact-head CI and production verification remain required.

### Sixth checkpoint: bounded background maintenance
- Successful direct Telegram registration records the current webhook capability version in the same D1 batch. Legacy repair scans every five scheduled minutes, not every minute; direct registration and inbound traffic are not delayed. Existing 15-minute failure backoff remains.
- API-key usage timestamp writes are monotonic and skip unchanged or older seconds. No usage-event or billing accounting change.
- Add forward-only 0057 partial index for expired processing leases in owner credit alerts. No historical rows deleted.
- Regression checks cover maintenance cadence and indexed lease selection.

- CI exposed SQLite choosing the existing status index for the processing-lease branch. The production due query now uses disjoint UNION ALL branches and explicitly selects the active lease index for processing rows. Test the actual production query plan, due eligibility and ordering, not an isolated hypothetical query.

### Seventh checkpoint: follow-up and reminder read budget
- Replace two D1 calls and six repeated scalar lookups on eligible conversation activity with one scoped eligibility/latest-state query. One index matches latest candidate and preserves rowid tie-breaking.
- Batch scheduled candidate failure housekeeping and due selection, bound abandoned-candidate cleanup to 100 rows per run, retain individual fresh claims immediately before analysis.
- Stale follow-up delivery recovery uses a partial processing-lease index; ambiguous deliveries remain owner-review-only and are never resent blindly.
- Include reminder due_at in the existing read so terminal failure can preserve its non-null original due date without a failed write. Keep reminder delivery timing unchanged.
- Forward migration 0058 and query-plan, tenant-isolation, eligibility and tie-break regression tests. No history deleted.

### Eighth checkpoint: demand-driven customer portal reads
- Dashboard now requests five relevant datasets instead of twelve; other sections load only their own data. Team, usage checkout history, raw API settings, and settings panels retain their existing dedicated loaders without an unused duplicate team request.
- Navigation refreshes the chosen section, discards stale in-flight responses, and waits for conversation rendering before opening a follow-up message. Dashboard assistant management obtains knowledge on demand. Backend tenant/authorization checks unchanged.
- Browser-source execution tests cover request counts and out-of-order navigation responses. Existing static UI acceptance gates still apply.

### Ninth checkpoint: storage retention and release integration
- Root dependency security repair PR #528 passed its audit and merged to main; merge the exact reviewed manifest/lock changes into this Assist branch without unrelated platform edits.
- Existing expired D1 prompt-cache pruning is now bounded to 250 oldest entries per 15-minute tick. Entries at their expiry boundary are already unusable under the read predicate. No active cache entries or non-cache rows are deleted. Test a backlog greater than two batches.
- Retention classification: expired prompt cache and automatically expiring KV snapshots are disposable. D1 terminal reply-job rows and webhook event identities still prevent late duplicate delivery/replay; message history and summaries support the product, and settlement projections/reservations/ledger/resolution audits retain financial truth. Settled DO entries still supply full responses and metadata to replayed inference and operator reconciliation. Do not delete or strip them until an explicit replay/retention contract, verified archive/restore and migration are implemented. DO inspection already excludes settled history; no DO application timers/WebSockets are configured.
- Production resource audit workflow is read-only but manual dispatch is not available through the current GitHub connector. Capture a 7-day baseline before deployment using the existing trusted-main workflow, then a nonoverlapping 7-day post-deployment comparison. Check partial/denied metric status before drawing conclusions. No storage savings inferred from record counts alone.

### Tenth checkpoint: production-measured dominant provider cost read
- Trusted-main baseline run 47426626727 / artifact 15891665061 (2026-12-04 21:14 UTC) captured 65,971,627 D1 rows read, 1,821,297 rows written, 591,839 DO requests and 147,685,376 D1 bytes. DO storage metric unavailable: provider rejected scriptName filter; reply DLQ had one message; no deletion or replay attempted.
- Provider budget SUM(customer_id, created_at>=UTC month start) alone accounted for 54,314,998 reads (82.3%) over 2,655 executions. Migration 0059 builds exact monthly rollups from original ledger and maintains them via insert/update/delete triggers, preserving transaction atomicity and tenant scope. Runtime uses a primary-key range over monthly totals, not the ledger. Same inclusive UTC lower bound including future-dated ledger entries; no budget policy change.
- One extra rollup write per new provider cost event is an intentional tradeoff for eliminating historical scans. Backfill is a one-time migration; ledger is retained. Do not use INSERT OR REPLACE for financial events (existing writers use ordinary INSERT with unique attempt IDs); test duplicate rejection/ignore, rollback, correction, deletion/cascade, month boundaries and query plan. Existing concurrent-in-flight budget semantics unchanged.
