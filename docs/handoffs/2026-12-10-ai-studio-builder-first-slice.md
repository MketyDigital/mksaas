# AI Studio app-builder first-slice handoff — 2026-12-10

## Requested

Extend project AI Studio beyond chat/prototype advice so the first slice includes bounded tool use, user-confirmed mutations, and preview deployment. Keep the implementation small and reuse existing Mkety runtime and Deploy approval boundaries.

## Already present

- Project-scoped Agent Builder, knowledge, AI test playground, `agent_runs`, versioning/publishing, and managed central AI runtime.
- Deploy app/environment metadata and customer-app preview requests, bounded manifest parsing, R2 artifact storage, server authorization/entitlement checks, Platform Control approval, and non-production-only execution.
- The AI Studio draft was chat/prototype-only before this scope update.

## Changed

- Added a bounded `prepare_static_app` function-call output for single-page HTML/CSS/JavaScript drafts.
- Added size/type validation and deterministic wrapping as one Worker module with a restrictive response CSP.
- Added an in-browser `sandbox="allow-scripts"` preview with a restrictive CSP and no same-origin/network permission.
- Added an explicit preview-request action that submits a generated JSON manifest into the existing Deploy customer-app request flow; the Deploy action now accepts either its existing uploaded bundle or a bounded JSON form field.
- Added an AI Studio page query for eligible non-production environments and the current `workspace.deploy` entitlement/manager permission.
- Added a current AI Studio scope document and updated `CURRENT_WORKSTREAM_STATUS.md`.

## Files/modules affected

- AI Studio route and client under `src/app/api/tenants/[tenant]/projects/[project]/ai-studio/` and `src/features/projects/workspaces/ai/`.
- `src/app/app/[tenant]/projects/[project]/ai/studio/page.tsx`.
- Existing preview submission parser in `src/features/deploy/actions.ts`.
- `docs/superpowers/specs/2026-12-10-mkety-ai-studio-builder-first-slice.md`.
- `docs/CURRENT_WORKSTREAM_STATUS.md`.

## Database/environment changes

- No schema migration or new environment variable.
- Preview submission reuses existing R2 artifact storage and `deployment_requests` records.
- No provider credentials, production AI inference flags, DNS, Mail, or Assist changes.

## Tests/type-check/build

- Added route coverage for access isolation, tool scope/output validation, unsupported tool routes, and fail-closed behavior.
- Added static artifact validation and AI Studio sandbox/preview-action coverage.
- Local dependencies are not installed in this workspace, so no local test, type-check, lint, or build result is claimed. Exact-head GitHub CI is the verification source after push.

## Deployment/runtime verification

- The app change remains in draft PR #551 and is not deployed to production.
- The existing isolated public-candidate workflow deploys its separate validation Worker and runs public-route smokes; that does not certify real customer app previews.
- Current status evidence says the production customer router is inactive due to Cloudflare dispatch namespace access (403) and missing `MKETY_DEPLOYMENT_LOOKUP_SECRET` binding. Preview request creation can be verified in code; live customer preview availability remains blocked until router access/binding and isolated-router smoke are completed.

## Current status

`IMPLEMENTED IN DRAFT PR #551`. Code commit `76718d4cb00f37a2156fe6667a66d8691f84dd39` passed exact-head CI tests, build, lint, type-check, Enterprise commercial PostgreSQL checks, AI Workspace Foundation Smoke, Platform Core Workspaces Smoke, Cloudflare vinext Smoke, and the isolated public candidate validation. The candidate verified a separate Worker and public routes; it does not certify the customer deployment router or deploy this feature to production. The PR remains draft.

## Known blockers/risks

- Tool calling only works on supported managed Workers AI routes; the central runtime rejects it for BYOK and external managed adapters. Chat remains available when app generation is unsupported.
- The browser/worker static app policy blocks network access and external resources by design.
- A live deployment cannot be claimed while the customer router is inactive.

## Exact next steps

1. Resolve the customer router's dispatch access and secret-binding prerequisites before claiming live preview deployment.
2. After router setup, run the isolated router smoke and verify a non-production customer preview end to end.
3. Keep the AI Studio PR draft and out of production until the user decides on the later production release.

