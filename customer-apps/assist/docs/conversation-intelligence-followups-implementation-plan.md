# Mkety Assist — Conversation Intelligence & Automated Follow-Ups

**Status:** Implemented in PR #517 and merged; production release correction is in PR #518
**Repository:** `MketyDigital/mksaas`  
**Base branch:** `main`  
**Feature branch:** `feat/assist-conversation-intelligence-followups`  
**Application boundary:** `customer-apps/assist/` only  
**Document owner:** Assist engineering  
**Release posture:** Follow-up entitlement and automatic sending remain default-off. The first guarded deploy applied migrations 0051–0052 and deployed the Worker, but inference acceptance failed on a retired Workers AI fallback. Migration 0053 and updated acceptance checks address that release blocker; verify the latest deployment workflow before any customer enablement.

---

## 1. Executive direction

Build Conversation Intelligence and automated customer follow-ups as an additive native capability of Mkety Assist.

Assist should identify genuine opportunities from conversation history, understand customer intent and business-team commitments, prepare relevant follow-up messages, schedule them, and send automatically whenever the Assistant's existing Telegram connection permits it.

**Automatic first; owner intervention only when a real delivery restriction or human decision is required.**

The feature must extend existing Assist capabilities. It must not replace existing reminders, duplicate the message pipeline, introduce a parallel application, or disturb unrelated Mkety systems.

Each Assistant keeps its own existing Telegram account and connection. Do not introduce a shared Telegram Business gateway.

## 2. Hard repository and application boundary

All code, tests, migrations and documentation for this feature must remain under:

`customer-apps/assist/`

The feature branch is:

`feat/assist-conversation-intelligence-followups`

It was created from the repository's `main` branch.

### Allowed changes

- Assist source code under `customer-apps/assist/src/`.
- Assist migrations under `customer-apps/assist/migrations/`.
- Assist tests and scripts under `customer-apps/assist/`.
- Assist documentation under `customer-apps/assist/docs/`.
- Assist-local configuration only when strictly required and after review.

### Prohibited changes

Do not modify:
- Repository-root application code or configuration.
- Main Mkety Platform code, database, authentication or billing.
- Enterprise AI.
- Factsport.
- Mkety LMS.
- Mkety Mail, Campaigns, Media or Trading.
- Other customer applications.
- Shared services, shared schemas or global Cloudflare configuration.
- Other Workers, routes, queues, databases or deployment pipelines.
- Production data or production infrastructure.

Do not perform unrelated refactors or remove existing functionality.

If implementation appears to require a change outside `customer-apps/assist/`, stop and report the dependency and an Assist-local alternative. Do not expand scope silently.

### Git safety

1. Confirm the feature branch and its base before implementation.
2. Inspect the working tree and current branch head at the start of each session.
3. Do not overwrite or discard existing work.
4. Keep all feature commits on the dedicated branch.
5. Before every commit, inspect `git diff --name-only` and reject paths outside `customer-apps/assist/`.
6. Do not merge to `main`, deploy, apply remote migrations, or alter production configuration without separate explicit approval.

## 3. Product behaviour

### 3.1 Conversation-based opportunity detection

Detect opportunities even when there is no payment, registration, checkout, CRM record or external integration.

Examples:
- Pricing or quotation enquiry followed by silence.
- Product, service or course enquiry without registration.
- Customer says they will pay tomorrow or return next week.
- Customer says they need time to consider an offer.
- Repeated questions indicate genuine buying interest.
- An unresolved question is preventing progress.
- Customer returns after days, weeks or months.
- A business representative has promised to send information or take an action.

Use conversation meaning and context, not keyword matching alone.

### 3.2 Use the complete relevant conversation context

Use the existing Assist context and memory systems, including:
- Customer messages.
- AI assistant messages.
- Human/team replies with their original attribution.
- Relevant recent conversation history.
- Existing conversation memory and commitments.
- Assistant instructions and business policies.
- Relevant knowledge-base content.
- Existing reminders and opportunity state.

A human reply is a business-side message, not customer buying intent. A human promise such as “we will send the quotation tomorrow” must be understood as a business commitment and should prevent premature or contradictory follow-up.

Preserve original actor/role attribution. Do not rewrite human messages as customer messages.

### 3.3 Opportunity lifecycle and controls

Use a small, explicit lifecycle. Suggested states:

- `active`
- `scheduled`
- `waiting_for_customer_interaction`
- `owner_action_required`
- `paused`
- `resolved`
- `dismissed`
- `ended`

Avoid adding states that do not drive distinct behaviour.

Each opportunity should retain only the information needed to manage it:
- Assistant and conversation references.
- Customer reference already used by Assist.
- Opportunity category and concise explanation.
- Confidence and source message references.
- Status.
- Last relevant customer/business activity.
- Next action time.
- Follow-up history and resolution reason.

Owner controls:
- Follow Up Now.
- Edit suggested message.
- Reschedule.
- Pause and resume.
- Stop/end.
- Dismiss.
- Delete the opportunity record where supported, without deleting original conversation history.

Prevent multiple active sequences for the same opportunity unless explicitly intended.

## 4. Follow-up engine

Automatic follow-up is the default; owner approval is not required for every message.

The engine should:
1. Identify a genuine opportunity.
2. Retrieve only the context needed for the decision.
3. Generate a relevant, natural message using Assist's configured model route.
4. Apply the Assistant's follow-up delay and any clear customer-requested or business-committed timing. Send at the scheduled time even when it falls within reminder quiet hours; existing reminder quiet-hour behavior remains unchanged.
5. Schedule the next action.
6. Reassess the opportunity and channel immediately before delivery.
7. Deliver through the Assistant's existing eligible Telegram connection.
8. Record the outcome and next state.
9. Stop or revise the sequence when new conversation activity changes the situation.

Suggested conservative defaults, configurable by the owner:
- First attempt: within 24 hours of the relevant customer interaction (the Assist default is 18 hours).
- Do not send repeated automatic chasers during the same silence period. Reassess when a customer or human team member adds meaningful context.
- Schedule beyond 24 hours only when the conversation contains a clear customer-requested time or a specific business commitment that requires it.

These are defaults, not mandatory intervals. Every attempt must re-evaluate relevance. Do not send attempts blindly.

Messages must be natural, specific to the conversation, consistent with business instructions and knowledge, and must not invent prices, discounts, promises or capabilities.

## 5. Telegram connection behaviour

Each Assistant continues to use its own existing Telegram account and connection. No shared Business bot, account consolidation or cross-Assistant routing is part of this feature.

### 5.1 Standard Bot API

Reuse the existing Bot API sender. Where the customer previously initiated the conversation, later follow-up is generally possible while the bot remains active and the customer has not blocked it, subject to Telegram restrictions and rate limits.

Respect Telegram rate limits, including 429 responses and `retry_after`. Apply conservative per-chat pacing. Do not use paid broadcasts for this feature.

### 5.2 Telegram Business / Secretary Mode

Reuse the existing Business connection implementation. Before each send, verify the current connection, recipient scope, Business rights, `business_connection_id`, `can_reply` and current eligibility.

For the documented 24-hour reply permission, eligibility is based on the last qualifying incoming customer message. A human/team reply does not reopen the customer reply window. An owner clicking Follow Up Now does not override Telegram permissions.

#### Owner clicks Follow Up Now after the window expires

Offer both supported alternatives:

**A. Queue for the next eligible customer interaction**
- Keep the opportunity active.
- Mark it as waiting for an eligible customer interaction.
- Reassess when the customer sends a qualifying new message.
- Recheck current Business connection rights and reply eligibility.
- Send automatically only if the follow-up is still relevant and delivery is permitted.

**B. Create an owner action for Telegram's native application**
- Prepare the suggested message and retain its conversation reference.
- Notify the owner using the existing Assist notification path.
- Provide a native Telegram conversation link when one can be constructed reliably; otherwise show the customer/conversation reference.
- Allow the owner to edit/copy the suggested message and open Telegram.
- State clearly that Assist prepared the message but did not send it.
- Keep the opportunity open until it is actually resolved or the owner ends it.

The owner can choose either alternative. Do not silently switch to another bot, account or transport to bypass the restriction.

### 5.3 MTProto

Inspect the current implementation before claiming support. A connection-mode enum or identity row is not proof of a functioning MTProto receiver and sender.

If a complete, operational and authorised MTProto transport already exists, reuse it and respect session validity, flood waits, account restrictions and recipient restrictions.

If it does not exist, defer building it. Do not add a new MTProto service, session store or hosting dependency to the first release. Keep the design extensible, but do not block the Bot API and Secretary Mode feature on complex MTProto work. MTProto must never be used to evade Business restrictions.

## 6. One shared manual/automatic workflow

Manual and automatic follow-ups must use the same underlying opportunity, policy, context, eligibility, delivery, retry and audit logic.

Automatic path:

`Detection → Context → Draft → Schedule → Eligibility check → Delivery → Audit`

Manual Follow Up Now path:

`Owner action → Context/draft → Eligibility check → Delivery OR owner-action fallback → Audit`

Manual triggering does not bypass channel restrictions. Temporary delivery errors should be retried appropriately; permanent restrictions should produce an actionable owner notification.

## 7. Owner notifications

Reuse existing Assist notification mechanisms. Do not build a separate notification service unless Phase 0 proves the current path cannot support the requirement.

A notification should show:
- Customer and conversation reference.
- Assistant.
- Why automatic delivery is blocked.
- Suggested message.
- Whether the message is only prepared or actually sent.
- Available action: open Telegram, edit/copy message, queue for next eligible interaction, pause or dismiss.

Never mark a prepared owner message as sent. Do not mark the opportunity resolved merely because an owner action was created.

### Telegram delivery for follow-up owner actions

- Send owner-action alerts to each active owner/admin's securely linked Telegram recovery account, subject to that person's `follow_up_action` notification preference. Include the assistant and conversation reference, the reason, and the prepared customer-facing draft when one is safe to show.
- If the workspace has an active Human Operations Telegram group whose assistant scope includes the follow-up's assistant, also send an internal group alert. Honor the linked destination's configured Telegram topic. Group alerts must not contain customer message text or the private draft.
- Provide a Telegram **Send** action only when there is a known unsent draft and the delivery result is not ambiguous. A direct owner DM may also provide Telegram's native **Copy draft** action for short messages. Group Send actions require the linked destination to remain active and the acting owner or team member to have current customer-reply permission.
- A Send action revalidates the event, actor, group scope, latest customer/human activity, opt-out, assistant policy, automation/handoff state, sender controls, current Telegram destination and Business permissions, then runs the same Assist delivery path and writes an audit record. It cannot bypass Telegram restrictions. An unknown delivery result never exposes a retry action; the owner must check the customer conversation first.
- For default follow-ups, the model may schedule within the first 23 hours after the relevant activity; the default is 18 hours. A missed 24-hour window becomes an owner action. Explicit customer-requested or business-committed later timing may be retained. Follow-up sends are not postponed by reminder quiet hours, so an 18-hour send still runs at its due time.
- Owner/group notification reads and recipients are bounded. This uses the existing Assist scheduler, Telegram sender, linked accounts, and Human Operations destinations; it adds no Queue, Cron Trigger, or external notification service.

## 8. Existing Assist infrastructure to reuse

The current Assist configuration inspected for this plan already defines:
- Standalone Worker: `mkety-assist`.
- Standalone D1: `mkety-assist-prod`.
- One-minute scheduled trigger: `* * * * *`.
- Existing inbound Queue: `mkety-assist-inbound`.
- Existing reply Queue: `mkety-assist-replies`.
- Workers AI binding.
- Context-cache KV binding.
- Existing R2 media bucket.
- Existing Durable Object binding for the settlement journal.

The existing application also has Telegram webhook/sender paths, conversation persistence, memory/context assembly, human handoff and reminder processing. Confirm all details against the live feature-branch code during Phase 0.

Reuse existing resources where appropriate. The presence of a binding does not mean this feature should consume it unnecessarily.

### Explicit first-release resource rule

**Do not provision a new Worker, D1 database, Queue, Cron Trigger, Durable Object, KV namespace, R2 bucket, Vectorize index, external CRM or MTProto service for the initial feature.**

Do not add a new Queue by default. First assess whether bounded due-task processing can run inside the existing scheduled Worker safely and cheaply. Do not overload the existing reply Queue with unrelated follow-up jobs merely to claim reuse; only reuse it if its consumer contract can safely support the job type without coupling or regressions.

If a dedicated Queue or other resource is later shown to be necessary by measured throughput/reliability evidence, document its expected operations, price, alternatives and approval requirement before provisioning.

## 9. Cost-minimising engineering requirements

Cost efficiency is a design requirement, not a later optimisation.

### 9.1 D1 reads

Avoid scanning every conversation or every opportunity on every cron tick.

- Use indexed due-task queries (for example, indexed status plus `next_action_at`).
- Retrieve only a bounded batch of due work per scheduled invocation.
- Use a deterministic ordering and safe claim strategy.
- Fetch only required columns.
- Use joins or bounded batched reads rather than N+1 queries.
- Load only the relevant recent messages and existing summary/memory, not the entire conversation transcript.
- Do not re-read unchanged conversations just to refresh an opportunity.
- Track the last analysed message/revision so only new relevant activity triggers reassessment.
- Use the existing conversation context builder rather than creating duplicate context storage.
- Do not run per-Assistant full-table scans.

### 9.2 D1 writes

- Write only when an opportunity or follow-up state actually changes.
- Do not write polling heartbeats or “still pending” rows every minute.
- Avoid duplicate audit rows for repeated no-op checks.
- Use D1 batch operations for logically related writes where supported.
- Use uniqueness/idempotency constraints to prevent duplicate opportunities and follow-ups.
- Store message drafts once and update them only when regenerated or edited.
- Do not persist duplicated copies of full conversation history, prompts or knowledge-base content.
- Keep audit events for meaningful lifecycle changes and delivery outcomes, not every internal read.
- Add only necessary indexes; account for the write/storage cost of excessive indexes.

### 9.3 Scheduler and due-task processing

- Add the follow-up processor to the existing scheduled handler; do not add another cron.
- Query only indexed due work.
- Apply a strict per-tick batch limit and avoid unbounded work.
- Claim work atomically/conditionally to prevent concurrent sends.
- If there is no due work, do no additional analysis, writes or external calls.
- Do not poll Telegram for customer activity; use the existing webhook/inbound event path.
- Do not run AI classification from the cron for every open conversation.

### 9.4 Queue operations

- Do not create a Queue per Assistant.
- Do not enqueue one message per idle conversation or per minute.
- Avoid unnecessary enqueue/dequeue cycles and oversized payloads.
- Queue payloads should contain compact identifiers, not transcripts or large message bodies.
- Use idempotency and bounded retries; do not create retry storms.
- Measure actual Queue operations before deciding a new queue is justified.
- Initial implementation should prefer the existing scheduled processor for modest bounded due work, unless code inspection or load tests establish a concrete reliability reason to use a Queue.

For reference, a typical Cloudflare Queues message delivery is charged as approximately three operations (write, read, delete), with retries adding operations. Under the published Paid allocation of 1 million operations/month, avoid introducing Queue traffic that has no clear reliability benefit.

### 9.5 AI inference and token use

AI inference is expected to be the main variable cost.

Use a two-stage strategy:
1. Cheap deterministic/event-based prefiltering using new inbound message metadata, known phrases/intent signals, conversation state and existing memory.
2. Call the configured model only when there is a plausible new opportunity, a meaningful state change or a follow-up message actually needs generation.

Further controls:
- Analyse only new messages or changed conversation state.
- Do not reclassify the entire conversation on every cron tick.
- Reuse existing summary/memory and compact relevant excerpts.
- Use the smallest configured model that meets quality requirements for classification.
- Generate a follow-up draft only when a follow-up is actually due or required.
- Do not regenerate a draft on every dashboard view.
- Avoid repeated model calls when a prior result is still valid.
- Respect the customer's existing configured provider/model route and Assist credit/rate/policy controls.
- Record aggregate token and inference usage for cost attribution without logging sensitive message content.

Do not silently route to a more expensive provider/model. If the configured model route is unavailable, follow existing Assist failure policy; do not create unapproved paid fallbacks.

### 9.6 Logs and observability

- Use concise structured logs for errors and significant state transitions.
- Do not log every cron poll, D1 row, full prompt or message body.
- Use sampling/aggregation for high-volume diagnostics.
- Reuse existing observability configuration.
- Monitor Worker invocations/CPU, D1 rows read/written/storage, Queue operations, AI usage/tokens and error rates.

### 9.7 No hidden paid dependencies

Before adding any paid tool, provider, package service, external API, database, queue, storage service, monitoring product or hosting service:
1. Explain why existing Assist resources cannot satisfy the requirement.
2. Identify free/included alternatives.
3. Estimate recurring and usage-based costs.
4. Identify data/privacy and operational implications.
5. Obtain explicit approval before provisioning or enabling it.

## 10. Cloudflare cost reference and assumptions

The following figures are planning references from Cloudflare's published pricing documentation reviewed on 2 December 2026. They are not a statement of the account's current usage, plan or bill. Confirm current pricing and the actual account plan before implementation/release.

| Resource | Published pricing reference | Feature implication |
|---|---|---|
| Workers Paid | $5/month minimum; 10 million requests and 30 million CPU milliseconds included | Existing Worker/cron should be reused; no new Worker expected |
| Additional Worker requests | $0.30 per million | Avoid unnecessary invocations and duplicate work |
| Additional Worker CPU | $0.02 per million CPU milliseconds | Keep processing bounded; network wait/duration is not CPU billing |
| D1 Paid | 25 billion rows read/month and 50 million rows written/month included; 5 GB storage included | Indexed, bounded reads and minimal writes should keep initial incremental usage low |
| Additional D1 reads | $0.001 per million rows read | Avoid full scans and N+1 queries |
| Additional D1 writes | $1 per million rows written | Avoid repeated status/heartbeat writes |
| Additional D1 storage | $0.75 per GB-month beyond included storage | Store compact references and drafts; do not duplicate transcripts |
| Queues Paid | 1 million operations/month included; then $0.40 per million | Prefer existing scheduled processing unless Queue is demonstrably needed |
| Workers AI | Model-dependent; published token/neurons pricing applies | Actual cost depends on model, token volume, free allocation and configured route |

Illustrative Workers AI token-price example from the published `@cf/meta/llama-3.1-8b-instruct-fp8-fast` rate:
- Classification: 2,000 input tokens + 150 output tokens.
- Draft generation: 3,000 input tokens + 150 output tokens.
- At the referenced $0.045/M input and $0.384/M output rates, one classification plus one draft is approximately $0.0003402.
- 1,000 such pairs: approximately $0.34.
- 10,000 such pairs: approximately $3.40.

This is an illustrative model calculation only, not a forecast. Real prompts may be longer; other configured Mkety-managed or external providers may have different rates; existing free allocations and account usage affect the incremental bill. Do not assume Workers AI is the active route until the actual Assist configuration is checked.

### Expected incremental resource posture

For the first release, the target is:
- No new fixed infrastructure charge.
- No new paid service.
- No new Worker, D1 database, Queue, cron, DO, KV or R2 resource.
- Incremental AI inference only when useful and triggered by new activity or a due follow-up.
- D1 and Worker consumption kept within existing included allowances where practical.

Actual incremental cost cannot be guaranteed without the account's current usage metrics and the real model/provider rate configuration.

## 11. Minimal data model

Use the smallest additive schema that safely supports the feature. Reuse existing reminder/policy/audit structures if they genuinely fit; do not create duplicate tables merely to match this proposal.

Potential logical records:

### Conversation opportunity
- ID.
- Assistant and conversation references.
- Existing customer reference.
- Opportunity category and concise description.
- Confidence/evidence message references.
- Status.
- Last analysed message/revision.
- Relevant last customer/business activity.
- Next action time.
- Created/updated/resolved timestamps.

### Follow-up task
- ID and opportunity reference.
- Assistant/conversation references.
- Attempt number and trigger type.
- Scheduled time.
- Draft content.
- Delivery channel and status.
- Attempt/sent timestamps.
- Blocked reason.
- Idempotency key.
- Created/updated timestamps.

### Policy
First inspect and extend existing reminder policy fields where safe. Only create a new policy structure if the existing one cannot represent the feature without breaking current reminders.

### Audit
Reuse existing audit conventions. Record meaningful state transitions, send outcomes and owner actions.

All new migrations must be additive. Do not drop, rename or destructively alter existing tables/columns. Preserve existing reminders and customer data.

## 12. Reliability, safety and reassessment

- Use idempotency keys and database uniqueness where appropriate.
- Claim due work safely under concurrent cron execution.
- Recheck opportunity state and Telegram eligibility immediately before send.
- Treat temporary errors separately from permanent restrictions.
- Respect Telegram 429 and `retry_after`.
- Bound retries and prevent retry storms.
- Never treat enqueueing as successful delivery.
- Mark sent only after the existing sender confirms success.
- A new customer message must trigger reassessment and can cancel or revise a pending follow-up.
- A human reply must trigger reassessment and update commitments/context.
- Suppress follow-ups when the customer opts out, the issue is resolved, the opportunity is no longer relevant or an applicable completion signal is confirmed.
- Do not let stale tasks send after the conversation has moved on.
- Scope every record/query by the authenticated customer and Assistant context, consistent with Assist's existing `customer_id + assistant_id` isolation rules.

## 13. UI scope

Extend the existing Assist dashboard. Do not create a separate app.

First release UI should be focused:
- Active opportunities.
- Scheduled follow-ups.
- Waiting for eligible customer interaction.
- Owner actions required.
- Completed/resolved opportunities.
- Opportunity explanation and evidence.
- Follow-up history.
- Follow Up Now, edit, reschedule, pause, resume, stop, dismiss and delete controls.

Clearly distinguish generated, scheduled, sent, blocked and owner-action-required states.

## 14. Privacy and Telegram policy release gate

Before enabling AI analysis for Telegram Business conversations, verify that the existing customer-facing privacy disclosures and authorisations cover:
- Processing conversation content for the business chatbot service.
- The purpose and retention of relevant data.
- Any third-party AI provider/API disclosure.
- Owner visibility and opt-out handling.

Do not send Business conversation data to third-party APIs without the required authorisation. Do not use MTProto or another account to evade Telegram restrictions. Review current Telegram Bot Developer Terms and Telegram API Terms as part of release readiness; legal interpretation must not be guessed.

## 15. Phased implementation plan

### Phase 0 — Inspect and verify (no feature code yet)
- Verify current feature branch and base SHA.
- Inspect current reminder tables, processor and policy enforcement.
- Inspect scheduled handler and due-task patterns.
- Inspect Telegram sender and Business rights checks.
- Inspect webhook and inbound event processing.
- Inspect conversation context, memory and human attribution.
- Inspect notification and owner-action patterns.
- Inspect dashboard/API conventions.
- Inspect existing tests and migration numbering.
- Verify MTProto transport rather than inferring from metadata.
- Inspect current AI provider routing, credit controls and usage accounting.
- Identify the smallest file-by-file implementation.
- Record baseline test results.

**Deliverable:** Phase 0 audit and exact Assist-only change list. Do not implement until the plan is confirmed against actual code.

### Phase 1 — Additive persistence
- Add only necessary opportunity/follow-up fields or tables.
- Extend reminder policies only where safe.
- Add minimal indexes and idempotency constraints.
- Verify migration compatibility and existing reminder behaviour.

### Phase 2 — Opportunity detection
- Add event-driven, incremental detection.
- Use compact context and existing memory.
- Preserve customer/human/AI attribution.
- Track evidence and last-analysed message/revision.
- Prevent duplicate opportunities.
- Support update, suppression and resolution.

### Phase 3 — Scheduling and due processing
- Reuse the existing scheduled Worker.
- Use indexed bounded due-task reads.
- Claim tasks safely.
- Avoid a new Queue unless measured need justifies it.
- Implement idempotency, bounded retries and reassessment.

### Phase 4 — Telegram delivery eligibility
- Reuse existing Bot API sender.
- Verify Business connection rights and reply window.
- Implement the expired-window queue-for-next-interaction path.
- Implement the owner-action fallback.
- Respect Telegram rate limits and permanent restrictions.
- Defer new MTProto infrastructure.

### Phase 5 — Message generation and owner actions
- Generate context-grounded drafts.
- Add Follow Up Now through the shared engine.
- Add editing/rescheduling and lifecycle controls.
- Reuse existing owner notification mechanisms.
- Provide native Telegram links only when reliable.

### Phase 6 — Dashboard
- Add the focused opportunities/follow-ups view.
- Add owner-action states and history.
- Preserve existing Assist UI behaviour.

### Phase 7 — Test and cost hardening
- Run migration, unit, integration and type checks.
- Test duplicate webhooks, retries and concurrent processing.
- Test Telegram connection modes and Business expiry.
- Test human replies, customer returns and opt-outs.
- Test existing reminder regression.
- Measure D1 reads/writes, Worker CPU, Queue operations and AI tokens.
- Reduce unnecessary work before enabling rollout.

### Phase 8 — Release readiness
- Review the complete diff and changed-file list.
- Confirm every changed file is under `customer-apps/assist/`.
- Confirm no production resources or unrelated systems were changed.
- Confirm feature flags default off.
- Confirm rollback and migration recovery.
- Produce a final test, cost and limitation report.

No production deployment, remote migration, merge or production configuration change is authorised by this plan.

## 16. Feature flags and rollout

Use existing Assist feature-flag conventions if available. Suggested independent controls:
- Conversation Intelligence enabled.
- Opportunity detection enabled.
- Automatic follow-up enabled.
- Owner-action notifications enabled.
- Secretary Mode automatic follow-up enabled.

Default all new behaviour off until controlled activation. Existing reminders must continue functioning when the new feature is disabled.

Rollout:
1. Local/test environment.
2. Internal Assistant.
3. Small controlled cohort.
4. Monitor message quality, false positives, duplicate sends, delivery outcomes and costs.
5. Expand gradually.
6. Retain immediate disable/rollback.

## 17. Acceptance tests

### Detection
- Pricing enquiry followed by silence.
- Course enquiry without registration.
- Promise to pay later.
- Repeated buying-related questions.
- Human commitment to send a quotation.
- Customer returns after a long period.
- No duplicate opportunity on duplicate webhook.

### Automatic follow-up
- Relevant draft generated from actual context.
- Follow-up scheduled and sent on eligible Bot API connection.
- No owner approval required for normal automatic delivery.
- Customer response causes reassessment.
- Resolved/opted-out opportunity suppresses delivery.
- Idempotency prevents duplicate sends.

### Secretary Mode
- Valid enabled Business connection and rights.
- Customer is inside the permitted reply window.
- Reply window expires.
- Owner clicks Follow Up Now after expiry.
- Queue-for-next-eligible-interaction works.
- Owner action includes suggested message and correct conversation reference.
- Message is clearly marked unsent until the owner sends it.
- New customer interaction reopens eligibility and triggers reassessment.
- Disabled connection or missing rights blocks delivery.

### Human interaction
- Human reply updates context.
- Human commitment prevents premature follow-up.
- Owner can edit, pause, resume, reschedule and end.
- Owner action does not falsely resolve the opportunity.

### Reliability and cost
- Telegram 429/`retry_after`.
- Temporary and permanent send failures.
- Duplicate queue/webhook delivery.
- Concurrent cron invocations.
- Bounded due-task batches.
- Indexed due query; no full-table polling.
- No repeated AI calls for unchanged conversations.
- No per-minute heartbeat writes.
- No Queue traffic when no due work requires it.
- Existing reminders remain functional.
- Feature disabled means no new follow-up processing.
- Customer/Assistant data isolation.

### Repository isolation
- Every changed file is under `customer-apps/assist/`.
- No other product or shared application changed.
- No global Cloudflare resource/config changed.
- No production migration/deployment performed without approval.

## 18. Definition of done

The feature is ready for release only when:
1. Conversation opportunities are detected from real context.
2. Human and AI messages are attributed and interpreted correctly.
3. Follow-ups are scheduled and sent automatically when permitted.
4. Secretary Mode restrictions are enforced.
5. Expired Business windows offer both agreed alternatives.
6. Owner actions are actionable and clearly unsent until sent natively.
7. Manual and automatic actions share one engine.
8. Duplicate sends are prevented.
9. Existing reminders remain intact.
10. Owner controls and notifications work.
11. Feature flags and rollback are verified.
12. Tests pass.
13. D1/Queue/AI usage has been measured and unnecessary work removed.
14. No unapproved paid dependency has been introduced.
15. The full diff remains inside `customer-apps/assist/`.

## 19. Deployment and continuation

PR #517 contains the Assist-only implementation. The first guarded production run deployed its Worker and applied migrations 0051–0052, but failed inference acceptance because one enabled fallback model had been retired and the Gemma vision probe returned no answer. The failure skipped the later health and proof steps.

PR #518 adds migration 0053 to disable that retired target and synchronize legacy route summaries. Its acceptance probe checks the configured global Workers AI routes and uses Gemma's supported non-thinking mode for vision. The latest `Mkety Assist Deploy` workflow run is authoritative for whether production acceptance completed.

Keep customer entitlement, per-assistant analysis and automatic sending disabled until the privacy notice and authorization, controlled Telegram delivery cases, and D1/Worker/inference usage measurements are reviewed. Preserve the Assist-only boundary and reuse current infrastructure; do not add paid resources without approval.

**Authorization:** The user explicitly authorized merging and running the guarded production deployment workflow on 2026-12-02. This authorization does not enable follow-ups for customer accounts or approve unrelated infrastructure changes.

---

## 20. Reference documentation

### Repository-local starting points
- `customer-apps/assist/AGENTS.md`
- `customer-apps/assist/OPERATIONS.md`
- `customer-apps/assist/README.md`
- `customer-apps/assist/package.json`
- `customer-apps/assist/wrangler.jsonc`
- Existing reminder and Telegram implementation under `customer-apps/assist/src/` and `customer-apps/assist/migrations/`

### Official Cloudflare pricing
- Workers: https://developers.cloudflare.com/workers/platform/pricing/
- D1: https://developers.cloudflare.com/d1/platform/pricing/
- Queues: https://developers.cloudflare.com/queues/platform/pricing/
- Workers AI: https://developers.cloudflare.com/workers-ai/platform/pricing/

### Official Telegram documentation
- Bot FAQ: https://core.telegram.org/bots/faq
- Bot features / Business bots: https://core.telegram.org/bots/features
- Connected Business Bots: https://core.telegram.org/api/bots/connected-business-bots
- Bot Developer Terms: https://telegram.org/tos/bot-developers
- Telegram API Terms: https://core.telegram.org/api/terms
- API errors / flood waits: https://core.telegram.org/api/errors
