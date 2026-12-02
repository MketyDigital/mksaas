# Conversation Intelligence & Follow-Ups — Audit and Progress

**Branch:** `feat/assist-conversation-intelligence-followups`  
**Scope:** `customer-apps/assist/`  
**Production state:** Not deployed; migration not applied remotely; feature remains disabled by default.

## Existing system audit

- Assist is an independent Worker with its own D1, migrations, credit ledger, model rates, secrets, queues, KV, R2 and settlement Durable Object. No main Mkety Platform database or shared app import is used.
- Telegram webhook ingress authenticates/idempotently records updates. Customer messages are persisted before reply jobs go to the existing inbound/reply pipeline. Human/team messages are persisted with `role='human'`; the context builder preserves that attribution.
- The existing scheduler runs once per minute and processes reminders and recovery/operations work. Existing reminder tables and delivery logic remain separate and unchanged.
- Model calls resolve the assistant's configured route, reserve customer MKredit, check the provider envelope when hard-stop is enabled, use the settlement journal and write usage/provider-cost records. The follow-up analysis uses that same path; direct Workers AI or unmetered calls are not introduced.
- Telegram Business connection rows store enabled state and rights. Business sends use the Bot API with the existing `business_connection_id`. The current code does not implement an MTProto sender or receiver: `mtproto` appears only as an identity metadata value.
- Owner alerts use each active owner/admin's securely linked recovery Telegram account and personal follow-up notification preference. Existing active Human Operations groups receive scoped internal alerts, routed to their configured Telegram topic; these group alerts omit customer text and draft content. Customer portal pages and APIs are served by Assist's existing inline UI/runtime.
- `wrangler.jsonc` already has the one-minute cron and the two existing queues. The implementation adds no Worker, Queue, cron, Durable Object, KV, R2, external database, or provider.

## Implementation choices

- Add one additive migration for a customer entitlement, per-assistant policy, candidates, opportunities and follow-up events. Due and claim work uses status/time indexes and fixed batches (5 analysis candidates, 10 due sends).
- Require both the Operator-set customer entitlement and owner/admin assistant opt-in. Both default off. Automatic sending has a separate default-off switch; with it off, Assist prepares an owner-reviewed draft.
- Only relevant new user/human messages passing a cheap signal prefilter become candidates. Pending candidates in the same conversation are coalesced; stale candidates are discarded before inference. No conversation-wide scan or per-minute AI classification runs.
- Candidate analysis combines existing conversation memory/history, the assistant's published instructions and available knowledge. It returns a single private assessment and natural draft, not a message stored in customer chat. The call uses existing credit reservation, model routing, provider budget and settlement. The draft is stored once with the opportunity.
- Default scheduling is 18 hours, capped below 24 hours unless the model identifies an explicit customer-requested or business-committed later time. Reminder quiet-hour settings do not postpone follow-up sends, so an 18-hour follow-up remains due at 18 hours even if that falls within quiet hours; existing reminder behavior is unchanged. Only one automatic send is scheduled for a silence period. New user/human activity supersedes unsent drafts and triggers a fresh assessment only when relevant.
- Due sends reuse the existing cron, claim with conditional D1 updates, re-check current policy/automation/handoff/sender state, and use the existing Telegram sender. Business messages additionally require an enabled connection, `can_reply`, and a last incoming customer message within 24 hours. Expired/blocked Business sends become clearly unsent owner actions or wait for a new customer interaction.
- Owner-action alerts include a native Telegram Send action only for a known unsent draft and a failure state that is safe to retry. Direct owner DMs can include Telegram's native Copy action for short drafts. Group Send actions re-check the active destination, assistant scope, topic, and current owner/team reply permission. Every action reuses delivery checks and writes an audit event; ambiguous delivery has no retry button.
- D1 operations are scoped to the authenticated customer and the owning assistant. No transcripts/prompts are duplicated into new tables. Opportunity transitions and owner actions use Assist's audit table.
- One additive preference migration adds `follow_up_action` to the existing owner notification setting. No new Queue, Cron Trigger, Worker, Durable Object, KV, R2, or provider is added.

## Changed Assist files

- `migrations/0051_conversation_followups.sql`
- `migrations/0052_follow_up_owner_notifications.sql`
- `src/conversation/followups.ts`
- `src/runtime.ts`
- `src/index.ts`
- `src/ui.ts`
- `scripts/follow-ups.test.mjs`
- `scripts/follow-up-notifications.test.mjs`
- `scripts/conversation-context.test.mjs`
- `docs/conversation-intelligence-followups-implementation-plan.md`
- `docs/conversation-intelligence-followups-audit-and-progress.md`

## Release gates still required

- The current PR head passed all 217 unit tests, all 27 focused context/follow-up/notification tests, security isolation, production acceptance, Node syntax checks, `git diff --check`, and an in-memory SQLite application of all 53 migrations with zero foreign-key violations. The migration smoke check verified that `follow_up_action` is accepted by the owner preference table.
- `npm run check:all`, operator UI parsing and TypeScript type-checking remain blocked because this checkout has no TypeScript package or `tsc` binary. Live conversation-quality validation requires `ASSIST_ACCEPTANCE_FILE`, which is not present. Wrangler is also unavailable, so no Worker dry-run was possible. No paid live inference or real Telegram delivery probe was run.
- Before release, rerun the full checks with the repository's pinned dependencies and Wrangler, provide the conversation-quality acceptance fixture, and run controlled tests for credit exhaustion, unsupported routes, duplicate/concurrent scheduling, opt-out, new-message supersession, Telegram 429/blocked bot, Business rights loss/expiry, and reminder regression.
- Add/verify the privacy disclosure and customer authorisation for conversation analysis and the configured AI provider before enabling the Operator entitlement for any customer.
- Exercise model-credit exhaustion, unsupported route, duplicate webhook, concurrency, opt-out, new-message supersession, Telegram 429, blocked bot, Business rights loss, Business 24-hour expiry and existing-reminder regression in the Assist test environment.
- Measure actual D1 rows read/written, Worker CPU, inference tokens and credit/provider-cost attribution from a controlled test. No account usage baseline is available in the repository snapshot.
- Review the final Git diff on GitHub; do not merge, deploy or apply the migration remotely without separate authorisation.

## Known implementation limits to resolve before release

- A native Telegram conversation link is not constructed because the current Assist records do not reliably retain the Telegram topic/message locator needed to guarantee a correct link. The portal shows the Assist conversation reference instead.
- A Telegram Send action records the event as sent only after the existing bot delivery path confirms success. If an owner copies the draft and sends it manually outside Assist, the application cannot confirm that external send automatically.
- AI analyses are billed through the current assistant model alias and Assist credit policy; no separate free allowance is created. If the reservation or configured route is unavailable, automatic delivery fails closed.

