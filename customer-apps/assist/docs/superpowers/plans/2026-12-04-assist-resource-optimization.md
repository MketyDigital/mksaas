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
