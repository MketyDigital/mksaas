# Growth & Campaigns — release acceptance runbook

Status: user-authorized disabled-by-default deployment after automated checks and code audit, followed by a controlled pilot on a newly created assistant within one existing workspace. No activation or existing customer audience is authorized by deployment. Use exact PR head and record actual results. Real live acceptance remains a gate before general advertising or rollout.

## Test environment

Preferred full isolation is a separate deployment/test database. User has selected a narrower production pilot after disabled-by-default deployment: use a fresh assistant in one existing workspace, new BotFather token never connected to any other assistant or Telegram Business connection, private general and VIP channels, optional private content studio, and consenting non-owner/non-admin test accounts. Existing owner/admin-linked Telegram accounts are intentionally ignored as customer senders. No advertising or existing subscribers until acceptance. Do not paste tokens or screenshots containing personal information into issues, logs or handoff. Keep the bot's token in the existing secret facility. Provide synthetic screenshots only. Existing production Worker, queue, database, DO, KV and R2 bindings must not be changed for acceptance. No new production resource is required.

## Disposable Telegram preflight

Run the read-only check before connecting the isolated bot, then again with GROWTH_REQUIRE_WEBHOOK=1 after connection. Use a newly created test-only bot and three private disposable channels; do not reuse any customer bot or channel. Set GROWTH_DISPOSABLE_CONFIRMED=yes, GROWTH_TEST_BOT_ID, GROWTH_TEST_GENERAL_CHAT, GROWTH_TEST_VIP_CHAT, GROWTH_TEST_STUDIO_CHAT and GROWTH_TEST_WEBHOOK_URL to the exact isolated HTTPS /api/telegram/<assistant-id> endpoint. Inject GROWTH_TEST_BOT_TOKEN from a local secret store (never commit, print or share it in a PR). From Assist: `node scripts/growth-telegram-preflight.mjs`. It uses only getMe, getWebhookInfo, getChat and getChatMember, refuses known production Assist hosts and any unexpected existing webhook, and outputs sanitized permission checks. A passing preflight is not a live join or send test. Continue with the manual client matrix below.

## Automated gate

- Exact-head Mkety Assist CI: type-check, unit/integration tests, local D1 migration chain, security/production acceptance contracts and Wrangler dry-run as configured. Require verify and the stress-scope classifier on every Assist PR. The 10,000-contact job is required unless the classifier identifies only allowlisted UI, template-only or documentation paths; all unknown paths, shared runtime dependencies, workflow changes, migrations and delivery changes require stress. Manual and weekly scheduled runs always execute stress. The large case runs separately (30-minute ceiling), not inside the normal ten-minute job. To reproduce locally: `MKETY_ASSIST_GROWTH_STRESS=1 node --experimental-strip-types --test --test-name-pattern='10,000-contact synthetic broadcast' scripts/growth-delivery.test.mjs` from Assist.
- Root repository CI: build, test, lint, type-check, dependency audit and required security checks all green. Current known blocker: existing root dependency advisories (Vite >=8.2.0 <8.2.5 (patched >=8.2.5), semver 7.x before 7.8.6 and 6.x before 6.3.2; verify the latest root audit and regenerate the root lockfile in a separate dependency change); do not waive or mix dependency upgrades into Growth without review.
- Record head SHA, workflow IDs, pass/fail, and actual migration list. A previous green commit is not an exact-head pass.

## Live Telegram matrix (all pending until actually exercised)

| Case | Pass criterion |
| --- | --- |
| Feature off / no owner opt-in | No welcome, admission or campaign messages; normal existing replies unaffected |
| General request, Telegram-created link | Authenticated request captured, one welcome attempted before automatic approval; no user forced into a channel |
| General request, bot-created link | Same behavior; valid recorded upstream consent only if dedicated-link attestation applies |
| Fresh account, each of reply keyboard / inline callback / deep link | Test Android, iOS and Desktop; capture exact event and actual messaging reachability. Callback alone must not grant durable permission; fallback start link works |
| No interaction | Welcome can be delivered only under temporary permission; no scheduled promotions on temporary ID |
| After 10 min, 24h, 48h | Test later delivery for genuine private inbound + recorded consent; record failures without assuming permanence |
| Text/photo/video and buttons | Native file ID reuse and correct caption/action; no promo R2 upload or AI inference |
| Failed or ambiguous welcome | General join still reconciles; no duplicate welcome; no indefinite stuck request |
| Duplicate webhook / 429 / lost admin rights | No duplicate sends/admissions, obey cooldown, safe pause and recover with explicit owner action |
| Bot-first | Native Start, welcome, request link, one welcome, automatic general approval |
| Explicit subscribe / stop / block / unblock | Consent and reachability stay independent; opt-out persists while feature revoked, no silent resubscription |
| Non-VIP audience | Pending review, granted entitlement, actual VIP membership and unknown status handled safely |
| Deriv signup/funding, retag, verified independent purchase | Each method captures required reference/photo, authorized human verifies authoritative record; screenshot alone does not grant |
| VIP shared-link stranger | Never auto-approved; no existing entitlement created |
| VIP grant before/after join request | Single protected invite if needed; only exact approved identity admitted |
| Existing secretary/business, admin link and human handoff | Original Business transport, recovery, human approval, normal AI messages and existing follow-ups unchanged |
| Operator/owner disable, same-bot reconnect, replacement | No automatic resume; bot-specific media/access invalidated on replacement; old subscriptions preserved appropriately |

For each case record sanitized update types, timestamps, Telegram HTTP outcome, state transitions, expected vs actual, test client and head SHA. The Telegram API accepting a message is not proof of delivery to device or read. Never present mock tests as live acceptance.

## Resource and delivery budget

Default code uses four scheduled sends/minute/bot and at most ten processed promotional deliveries per scheduler tick. Deployment-only optional MKETY_ASSIST_GROWTH_SENDS_PER_BOT_MINUTE and MKETY_ASSIST_GROWTH_SENDS_PER_TICK accept 1–20 each; unset/invalid values preserve defaults. In an isolated environment, increase one limit at a time, verify shared VIP invitation budget and measure. No new deliveries start after 40 seconds of scheduler wall time; in-flight requests finish. Do not configure higher production values before live acceptance. At four/minute, 1,000 recipients take at least 250 minutes and 10,000 at least 2,500 minutes (before retries/other work). This is a pilot safety cap, NOT acceptable throughput by assumption. Measure and tune before larger Starpips campaigns. Welcome is separate and prioritizes the authenticated join request. No new production DO, KV, queue, cron or media storage; actual verification evidence uses existing R2.

Use synthetic consenting contacts and mocked Telegram transport first at 100, 1,000 and 10,000 contacts; separately exercise real Telegram only with disposable consenting accounts. Compare disabled baseline, welcome bursts, one broadcast, concurrent sequences and ordinary AI replies. Capture D1 rows read/written and query plans, Worker invocations, CPU/wall time, queue backlog/latency, Telegram 429 and retry timings, R2 bytes/operations for evidence only, and ordinary reply latency/errors. Verify idle cron no-op cost (one indexed active-campaign probe). Report cost estimates using the actual account plan/usage, not invented charges. Check fairness across bots; keep limits conservative until observed capacity and reply headroom support changes.

## Retention and operational safety

Owner-only explicit evidence removal is implemented for reviewed approved/rejected applications (0075); verify the R2 failure/retry and preserved approval/entitlement in the disposable environment. Automatic retention is optional, off by default, prospective only (30–365 days chosen by owner), and supports per-application holds. An existing hourly cron invocation processes bounded due evidence/retries, even while campaigns are paused. Changing/disabling policy invalidates earlier automatic schedules; historical evidence remains manual. Verify legal/business requirements before choosing policy. No decision audit or entitlement is deleted. Before production, choose documented evidence retention, authorized deletion/export and audit preservation policy; ensure deleted content is not retried, and verify tenant-scoped R2 cleanup. Promotional media binaries remain on Telegram. Avoid deleting delivery idempotency keys while related schedules can run. Treat unknown send outcomes as terminal, not a reason to retry blindly.

## Release and rollback

1. Resolve all failed automated CI checks and audit findings. Obtain exact-head normal and stress results. Live acceptance and actual resource evidence remain required before general rollout; user authorizes disabled deployment before these live tests.
2. On initial Growth installation the existing deploy workflow captures a D1 Time Travel bookmark before migrations and verifies zero entitled workspaces, enabled assistants and active campaigns after migration, before Worker deploy. Deploy disabled for everyone; verify existing health and inference. No automatic database restore: it would lose subsequent writes.
3. Operator grants only pilot customer, owner opts in selected assistant and verifies channels and protected links. Owner configures content, actual consent source and qualification methods; confirm Human Operations. Activate only the newly created test assistant with private test channels and consenting testers. Run the live end-to-end matrix here before advertising or enabling any other assistant.
4. Start with small pilot audience and monitor. Pause campaign, disable assistant, or revoke Operator entitlement on anomalies. In-flight external requests cannot be recalled. Roll back Worker using existing procedure if required, retain additive tables. No forced broadcast, no production test sends without authorization.

Record exact commit, environment, findings, metrics, CI links, approval/activation state and rollback result in handoff.
