# Current Repository Workstream Status

## 2026-12-15 — shared AI Workspace / Studio / Factsport TV workstream (current direction)

The owner-approved scope now follows the [ordered implementation runbook](./superpowers/specs/2026-12-15-shared-systems-implementation-runbook.md) and [customer contract specification](./superpowers/specs/2026-12-15-shared-systems-customer-contracts.md). These supersede conflicting December 10 first-slice launch scope below; historical production status retained. P0.01 architecture, P0.02 read-only inventory and P0.03 offline SDK migration DONE; P0.04 offline AI capability contracts active. Live integration remains P6.00; see runbook for evidence and pending release checks. Agent Builder belongs to Enterprise, Studio contract-based standalone, Factsport TV three early formats use shared Studio Blob; main Factsport R2 unchanged. One A100/one optional T4 aggregate maximum, CPU-first. No Factsport repo writes, production promotion, DNS, Assist/Mail/Public AI changes or Enterprise inference activation authorized. Detailed customer pricing/legal terms remain subject to acceptance.

## AI Workspace and static Deploy clarification — 2026-12-10

- **Status: IN PROGRESS.** The owner clarified that normal AI Workspace is the general project-scoped Mkety Platform orchestrator and must remain distinct from Enterprise AI. The corrected scope is in [`superpowers/specs/2026-12-10-mkety-ai-studio-builder-first-slice.md`](./superpowers/specs/2026-12-10-mkety-ai-studio-builder-first-slice.md).
- Current work adds bounded file/GitHub source context, a user-confirmed agent draft, and direct static publishing through Deploy to Cloudflare Pages for entitled project managers. The AI prototype now creates a Pages static-file manifest with restrictive response headers and no longer uses the Worker preview/Platform Control path. `MKETY_DEPLOYMENT_LOOKUP_SECRET` accepts any non-empty header-safe string such as `s` with exact Bearer matching.
- Azure Static Web Apps is not implemented yet. Cloudflare Pages code uses Wrangler-compatible asset routes (`/pages/assets/check-missing` and `/pages/assets/upload`) and accepts a dedicated Pages token or the existing `CLOUDFLARE_API_TOKEN_2` fallback. That second token is already documented for Mail routing; its value was not revealed. Provider smoke [#48954945490](https://github.com/MketyDigital/mksaas/actions/runs/48954945490) created a disposable Pages project, deployed a marker, verified the marker from the Pages hostname, and deleted the project. Entitled owners/managers can explicitly publish to the Pages production branch without extra Platform Control approval; special infrastructure remains a separate path.
- Current branch `codex/workspace-ai-builder-v1`, draft PR [#551](https://github.com/MketyDigital/mksaas/pull/551), latest AI Workspace code `b92d86148c2c89f2fc3e40222442d7baa8e8a92a`. Exact-head checks pass tests, build, type-check, lint, CodeQL, Enterprise PostgreSQL, AI Workspace foundation smoke, workspace shell smoke, vinext build, and the disposable Pages provider smoke. Isolated candidate run [#48954949819](https://github.com/MketyDigital/mksaas/actions/runs/48954949819) passed its tests, staging database verification, candidate Worker deployment, route/privacy/payment-boundary smokes, and cleanup; optional managed-AI commercial acceptance was skipped because this was a pull-request run. The later docs-only head is `e601dcb89b754f5ecb2b1f945bda0a8c02d0c628`; its CI is running. Enterprise customer inference remains OFF. Assist and Mail routing are outside this workstream.
- Read-only Cloudflare audit run [#48597080726](https://github.com/MketyDigital/mksaas/actions/runs/48597080726) completed, but its sanitized inventory was written only to the Actions summary and is not available in the returned job logs. The audit workflow is being changed to emit that redacted inventory to its logs for a fresh read. No DNS or Mail routing changes are authorized by this work.
- PR #551 remains draft; no production deployment has been made for this continuation. Remaining work: implement Azure Static Web Apps and read the fresh audit result before revisiting production deployment.

## Mail status clarification — 2026-12-10

The owner reports that Mail acceptance is complete and that sending and inbound Mail are working. The remaining intentionally deferred item is switching inbound delivery for Mkety's own `@mkety.com` domain; keep its existing inbound routing and MX in place. This is owner-reported operational status, not a fresh independent verification or authorization to change DNS, enable external clients, rotate credentials, or perform a root-domain cutover. The dated readiness evidence below remains the last repository-recorded independent snapshot until refreshed.

**Updated:** 2026-11-29 (Mail production and read-only Cloudflare diagnostics refreshed; other live production details remain as last verified on 2026-11-03)
**Verified main:** `a604ceeb7bb659b8a33f6104ab1919cdbf127d7b`

## Assist standalone follow-up audit

- The follow-up portal now includes recent analysis activity alongside opportunities. A qualifying Telegram conversation can show pending analysis, a skipped or failed assessment, an owner-review draft, or an automatic schedule.
- Follow-up analysis treats “I will get back to you” and similar natural deferrals as an open decision, recommends one gentle check-in at the configured delay, and checks the full conversation for prior context. Clear opt-outs suppress outreach. Confirmed joins, subscriptions, payment, resolved support requests and other completed outcomes suppress follow-up unless a separate need remains.
- Follow-up candidates carry through neutral closing messages while analysis is pending. A short quiet period coalesces new turns. Telegram Business manual replies respect their existing automation pause before analysis runs. The saved assistant delay sets the schedule when there is no explicit later timing.
- Owner and admin review can queue a draft-only assessment of an existing Assist conversation, including a conversation from before automatic follow-ups were enabled. Migration 0054 adds the review-only candidate flag. Saved contacts without a conversation and unselected historical chats do not enter this flow.
- PR #520 merged as `a99be522d6172a6a6ea956fa3aa8824251475773`. Production deployment run [#47072313511](https://github.com/MketyDigital/mksaas/actions/runs/47072313511) applied migration 0054, deployed the Worker, passed real AI inference and synthetic conversation quality acceptance on retry, completed read-only reconciliation, registered the Telegram recovery webhook, and passed the final Worker smoke. The first inference probe returned Cloudflare error 1101; rerunning the failed deployment job passed without a code change.
- Production `/health` returned HTTP 200 on 2026-12-03. The authenticated acceptance of an actual customer Telegram conversation in the portal is still pending. Use **Conversations → Review for follow-up** to assess an existing chat and confirm the prepared draft. Automatic sending remains controlled by the assistant policy.

## Current production truth

- The `mkety.com` public production cutover was completed previously. Routine code or content edits do not require another cutover. Do not rerun `CUTOVER MKETY PUBLIC` unless an actual public-domain migration is proposed and explicitly authorized.
- `app.mkety.com` is the authenticated Mkety Platform. `mkety.app` is intended for the Mkety Apps entry page and customer preview/production hostnames. The customer routing implementation is in the repository, but the production Cloudflare router and customer host routing are **not active**.
- Public AI is live and was verified to return a relevant answer on the public website after production workflow #35. Public and Workspace AI share the central approved provider/model catalog while remaining independent from Enterprise customer inference. Enterprise customer inference remains **OFF**.
- Central AI admin/provider updates and runtime work are deployed. Do not enable Enterprise customer inference until its separate customer, budget, cost, isolation, and end-to-end acceptance gate is complete.
- Mail Production workflow #122 deployed exact main SHA `a604ceeb7bb659b8a33f6104ab1919cdbf127d7b` successfully on 2026-11-29. Its fresh readiness snapshot still says `workspace=active`, `root_sending_domain=pending`, `root_sending=enabled`, `spf=pending`, `dkim=pending`, `dmarc=pending`, `info_mailbox=active`, `support_mailbox=active`, `cloudflare_ingress=disabled`, and `ingress_aliases_active=0`. Mail remains **not ready for live first-party delivery acceptance**; the authenticated domain-setup action and public DNS verification still need to pass.
- `MKETY_MAIL_EXTERNAL_CLIENTS_ENABLED=false`; customer SMTP/IMAP remains gated. Functional Acceptance #60 passed its setup and cleanup steps on 2026-11-20, but the real SMTP/IMAP app-password steps were skipped by this flag. Run #61 on 2026-11-23 was skipped because it followed a scheduled Gateway run, which is not an accepted acceptance trigger. Neither run proves real customer or first-party delivery.
- Read-only Cloudflare diagnostics run #27 completed successfully on 2026-11-23. The repository token was active; zone lookup, DNS, Email Sending, Email Sending DNS, and event-subscription reads returned HTTP 200; both app-host Mail Cloudflare bindings were present. The 150-second Worker-tail observation ended as designed and did not fail the run. The run confirms credentials and API access, but its sanitized output does not show DNS record contents or prove public SPF/DKIM/DMARC readiness. No newer Mail-specific Cloudflare diagnostic or readiness snapshot is recorded after Nov 25.
- `MKETY_FIRST_PARTY_MAIL_SMTP_PASSWORD` is not an arbitrary password setting and is not consumed by the production workflow. Platform Control generates an SMTP-only password, stores it hashed, and displays it once after readiness checks. Do not rotate it until sending-domain authentication is ready and the operator is present to capture it. No password was generated in this workstream.
- Assist remains an isolated production product with its own runtime, data, AI controls, and credentials. This workstream made no Assist source, deployment, DNS, or runtime changes.

## `mkety.app` domain audit and routing gates

Read-only Cloudflare audit #2 ([run 41553033429](https://github.com/MketyDigital/mksaas/actions/runs/41553033429)) used GET requests only and redacted TXT values. It found the active zone and these existing records, which must be preserved:

| Host | Existing use |
| --- | --- |
| `*.assist.mkety.app`, `assist-origin.mkety.app`, `mkety-assist.mkety.app`, `mkay.assist.mkety.app`, `starpips.assist.mkety.app` | Assist routing |
| `assets.mkety.app` | `mkety-media-assets` Worker |
| `media-fallback.mkety.app`, `customers.mkety.app` | Media/customer fallback |
| `etyarts-pages.mkety.app` | EtyArts Pages |

The audit found no apex DNS record or apex Worker domain for `mkety.app`; it also found no general `*.mkety.app` Worker route. Do not add a broad wildcard: it would overlap existing Assist, media, customer, and Pages hostnames.

The customer router is not deployed. The audit saw Cloudflare return HTTP 403 for the configured token's dispatch-namespace read, the router Worker/settings were absent, and `mkety-platform` did not have the `MKETY_DEPLOYMENT_LOOKUP_SECRET` binding required by the hostname resolver. These are deployment blockers, not evidence that customer previews are live. Resolve the least-privilege Cloudflare access and secret-binding requirements, then deploy and smoke-test the isolated router before attaching the exact apex. Add only verified customer hostnames after checking each against the existing zone; do not publish a catch-all route.

PR #478 merged as `faa1b7c61a1979e03d9ba07a9597586620bbfc88`; the apex response now links to both public Mkety and the Platform. This is code-only: the apex still has no DNS/Worker-domain attachment.

## Mail acceptance and remaining gates

- Mail acceptance run #54 stopped in preflight at the source-diff guard before creating a synthetic fixture or ephemeral app; no production Mail state changed.
- PR #477 (`4ef57bc8dc3145a895ee70834ecb714260667348`) and follow-up PR #480 (`36caef6dd27de1a0618bb629de96ac727e7a2d36`) merged the scoped source-diff allowlists and strict no-op cleanup condition. Acceptance run #55 stopped before mutation because two unrelated router paths were not yet allowlisted. Run [#56](https://github.com/MketyDigital/mksaas/actions/runs/41555176090) passed preflight, used an ephemeral synthetic fixture/app, received HTTP 401 for synthetic customer SMTP auth while `MKETY_MAIL_EXTERNAL_CLIENTS_ENABLED=false` (expected fail-closed behavior), and confirmed fixture cleanup and ephemeral app deletion. This verifies the disabled-client gate and cleanup; it does not test live customer IMAP/SMTP delivery or first-party SMTP.
- The exact synthetic fixture from run `36672362451` was targeted by recovery dispatch [#3](https://github.com/MketyDigital/mksaas/actions/runs/41697827800) on 2026-11-03. The workflow completed both exact-target verification and the stale-fixture cleanup step successfully. The earlier failed cleanup run [#1](https://github.com/MketyDigital/mksaas/actions/runs/41557060095) remains part of the history; the later successful recovery means this fixture is no longer an open cleanup gate. This does not verify first-party or real-customer Mail acceptance.
- In first-party Ops Mail, run the authenticated `Retry domain setup` action for the existing `mkety.com` row. It should enable/reconcile only Cloudflare Email Sending and its scoped bounce/SPF/DKIM records, then verify public SPF, DKIM, and the existing root DMARC. It must not enable root Email Routing, alter apex MX, overwrite conflicting DNS, or switch SMTP/IMAP customer access on. If the result remains pending, inspect the exact safe conflict/error and resolve DNS before testing. Only after the row becomes `sending_ready` with SPF/DKIM/DMARC verified should Ops queue a single `info@mkety.com` diagnostic and verify actual arrival plus subsequent provider events. Keep external customer clients disabled until their separate live TLS/authentication/delivery gate passes. Then continue the separate `hello@` import, inbound acceptance, and rollback gates before any MX cutover.

## Other completed work

- NOWPayments currency/network verification and settlement work, with the integration playbook, is merged. No live charge was created as part of this work.
- Production Cloudflare Tunnel connectors were upgraded to cloudflared **2026.10.3** and **2026.10.6**, and were verified healthy with origin certificate verification retained. See [upgrade run](https://github.com/MketyDigital/mksaas/actions/runs/40916779384) and [read-only audit](https://github.com/MketyDigital/mksaas/actions/runs/40917149896).

## Release boundaries

- Use scoped, exact-SHA production workflows and verify the live result. A green candidate check is not production acceptance.
- Keep Enterprise customer inference OFF until its explicit acceptance gate passes.
- Do not change existing `mkety.app` customer, Media, Pages, or Assist hostnames while provisioning the apex or a specific customer hostname.
- Do not change Mail sender DNS, external-client access, passwords, or credentials until the corresponding readiness and operator handoff gates pass.
