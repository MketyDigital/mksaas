# Growth & Campaigns implementation handoff — 2026-12-19

PR: https://github.com/MketyDigital/mksaas/pull/552 (draft; not releasable). Branch feat/assist-telegram-campaigns. Baseline d3cdb32171b07e39e5f77dadfcc9e8748f66acb9.

## Completed checkpoints
- 07a5e862: implementation contract, 0060 growth tables, pure Telegram three-mode, admin link, media and eligibility primitives plus tests. Exact-head Mkety Assist CI 50489770477 passed. Repository CI 50489770416 failed dependency security audit; build, test, lint, type-check, component preview and Enterprise PostgreSQL passed. Do not waive the security audit.
- Current checkpoint: 0061 adds Operator feature entitlement default off and owner-only assistant opt-in default off, scoped triggers, revoke/disable pauses, isolated Operator save action and customer policy UI; no commercial mutation. Growth runtime helper requires customer, assistant and Telegram entitlement/connection. New test coverage authored. CI for this checkpoint not yet verified.

## Next implementation order (no additional product approval needed)
1. Campaign draft CRUD, explicit verified channel/bot identity config and activation after runtime readiness; add versioned welcome/action mappings and content library UI. Verify getChat/getChatMember rights and existing owner-created request links. Allow owner/admin configuration, owner-only assistant opt-in.
2. Inbound authenticated join state machine and content studio, preserve callback/recovery/business paths. Add opt-in webhook capability registration with all existing updates preserved; no global repair or dropping pending updates. Persist claim before sending, welcome before approval, independent approval recovery, never retry unknown send blindly. Capture channel member and private block events; reliable private inbound activation, callback alone not permanent. Route reply keyboard/deep link/callback with distinct namespace; deterministic responses, external admin/business links and human handoff. Capture consent source and existing opt-outs.
3. Sequences and broadcasts: indexed bounded due batches, one next step per enrollment, audience revalidation, throttling and unknown outcomes, no binary storage and no AI metering. Fair capacity and pause guards. No new infrastructure.
4. VIP: use existing Human Approvals and authorized decisions; persist exact scoped entitlement, verify evidence, safe reusable join-request link, authorize only exact Telegram identity; reconcile approved versus joined and prevent unauthorized VIP joins. Preserve secretary transport and existing review behavior.
5. Portal full management, analytics, retention, tests for all three modes with disposable Telegram accounts, exact-head CI and measured resource budgets. Keep release blocked if any gate fails. Deploy additive migrations first, runtime disabled by default, controlled pilot; no production changes until verified. Existing dependency audit failure must be resolved separately or demonstrated clean on exact head.

## Open concerns
- 0060 schema requires additional review of approval FK scope, content revisions, welcome configuration and claim/lease indexes before runtime use. No active campaigns currently possible through the new API.
- Production credentials/test Telegram accounts not available through GitHub connector; real acceptance requires controlled test fixtures. No live Telegram messages, migration or deployment have occurred.
- No need for repeated product clarification. Stop only for actual external access/release safety blocker; update this handoff with exact commit, CI results and outstanding work at each checkpoint.
