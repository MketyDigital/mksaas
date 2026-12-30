# Growth analytics implementation progress

Status: foundation only; NOT deployment ready. See growth-analytics-implementation-plan.md for the complete contract. Draft PR #578. Operator entitlement is independent, default off, customer scoped and audit recorded. Owner may opt into optional acquisition redirect per campaign; revocation disables capture and leaves existing links forwarding. Native links unchanged.

This tranche adds migration 0093, server authorization, owner and Operator UI, direct redirect and minimal raw request records, bounded retention and a clearly labelled bounded preview of existing contact states. No claims of full historical analytics, unique visitors, exact cohorts or production cost. No production deployment or enablement.

Remaining release blockers: durable membership/transition evidence (including unknown users/manual joins, supergroups), full native event reuse and backfill, verified bot token correlation, button wrapping, scalable incremental aggregates and cohorts (replace bounded preview), rich portal/drilldowns/export/account overview, cache/invalidation design and measurement, capture loss/coverage and abuse budgets, retention under load, log configuration audit and cost baseline, security and full CI/live acceptance. Raw visits may include scanners and may be lost in asynchronous recording; no inferred human/unique count. One indexed mapping lookup per redirect, no synchronous analytics writes. Do not merge/deploy this foundation alone.


## Native observation and bounded daily aggregation

Added migration 0094, independent authenticated membership observations for General/VIP requests and actual joins/leaves (including unknown subjects and supergroup observation only), bot/campaign scoped dedup, no admission effects, and daily UTC rollup with atomic cursors over bounded batches. Visits now use monotonic integer keys before first deployment; retention does not purge unrolled events. Portal date filters read indexed aggregates only, replacing the capped contact scan. No claim of full history or exact distinct users. Rollups run on the existing hourly cron. Pending: complete cohorts, reconciliation, full bot/VIP lifecycle and URL button tracking, backfill, capture coverage, abuse budget, cost/log audit and live acceptance.
