# Mkety Mail inbound test routes release trigger

This proof-neutral release record activates the guarded Mail production workflow for the isolated inbound test-route fix merged in PR #519.

Exact pre-trigger main SHA: `ae9f0d40b428e1524ab40799da49502e6f64e4e9`.

The release must deploy that application fix only after the workflow verifies the exact main SHA, successful typecheck, lint, tests, build, migration baseline, Cloudflare/Vinext smoke, production database state, Cloudflare permissions, Worker bindings, and live Mail smoke checks.

The change provisions test routes under `inbound-test.mkety.com`. It must not change apex MX or enable root-domain inbound routing; `hello@mkety.com` remains on the existing Zoho route until the separately approved full-domain cutover gates pass.
