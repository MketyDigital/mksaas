# AI Workspace and static Deploy clarification — 2026-12-10

## Requested

Continue the AI Workspace/app-builder work with tools, user-confirmed mutations, and deployment. Keep normal project AI as the general Mkety Platform orchestrator; keep Enterprise AI separate. Add GitHub/files as sources. Simple static sites should go through Cloudflare Pages or Azure Static Web Apps and may publish directly to production for an entitled workspace owner/manager. Special infrastructure remains a separate path. The user reports that `MKETY_DEPLOYMENT_LOOKUP_SECRET` is set and says its value has no special format.

## Current repository findings

- `AGENTS.md` defines Mkety Platform AI, Workspaces, Deploy, integrations, apps, domains, and infrastructure as core platform capabilities. Enterprise AI has an independently gated customer runtime.
- Existing AI Studio was a chat and static-app prototype, with one proposal tool and a sandboxed browser preview. It routed deployment through an isolated customer Worker and Platform Control approval.
- Existing Deploy includes Workers for Platforms/Worker candidates and approved production alias promotion. This continuation adds a distinct Cloudflare Pages asset-upload transport and direct static production action; Azure Static Web Apps remains unimplemented.
- Existing GitHub user OAuth is stored in the `accounts` table and the OAuth scopes include repository access. The new AI Studio source path uses that connected user token only to list repositories and read one selected file; it does not write to GitHub.
- The existing hostname resolver required a 32-character minimum, despite the user's opaque-string secret contract. That validation is being changed to non-empty plus exact Bearer comparison.

## Changes in progress

- Changed hostname lookup authentication to accept any non-empty header-safe string with an exact `Authorization: Bearer <secret>` comparison.
- Added bounded local text-file context and a GitHub repository/file reader for AI Studio; source text is sent for one request only and treated as untrusted reference data.
- Added a bounded agent-draft tool and a user-confirmed server action that checks project manager access and `workspace.ai`; publishing remains separate.
- Updated the AI Studio spec to make Deploy the only provider boundary and to separate normal AI Workspace from Enterprise AI.
- Modified the read-only mkety.app audit workflow to also emit its redacted result to the job log, because its previous output was only in an Actions summary and not retrievable through the available GitHub interface.

## Still required before this slice is release-ready

- Keep the Worker-based customer candidate action isolated from AI Studio; AI prototypes now use the separate Pages static-file artifact and direct production action.
- Implement Azure Static Web Apps connection/provider support. Cloudflare Pages transport follows Wrangler's documented upload-token, account-scoped asset-check/upload, and multipart-manifest flow. The first credentialed smoke exposed a missing account path in the asset endpoints; the adapter is corrected. The current repo `CLOUDFLARE_API_TOKEN` then received HTTP 403 / Cloudflare code 10000 when creating a Pages project, so it lacks Pages API authorization. Add `CLOUDFLARE_PAGES_API_TOKEN` with Pages project edit permission, then dispatch `mkety-public-candidate-deploy.yml` with `pages_smoke_only=true` before calling this production-ready.
- Keep direct production publish limited to entitled owner/manager actions on supported static providers; retain special handling for complex infrastructure.
- Read the fresh read-only Cloudflare audit output to verify the dispatch namespace and `MKETY_DEPLOYMENT_LOOKUP_SECRET` bindings. Do not change DNS or Mail routing as part of this step.

## Verification and deployment

- Local `node_modules` is absent in this environment, so local Jest/typecheck/lint/build results are not available. Exact-head GitHub CI for head `589c4838df28b2532c9636257ec89c3507afc86c` passed tests, type-check, lint, build, CodeQL, the AI Workspace foundation smoke, workspace shell smoke, and vinext build.
- Isolated candidate workflow [#48639690954](https://github.com/MketyDigital/mksaas/actions/runs/48639690954) passed tests, type-check, lint, vinext, candidate build, route/copy smoke, Enterprise payment boundary, and public-AI memory/privacy smoke. Pages provider smoke [#48643028109](https://github.com/MketyDigital/mksaas/actions/runs/48643028109) reached Cloudflare but failed at project creation with HTTP 403 / code 10000 under the existing Worker deployment token. GitHub Actions secret names could not be enumerated through the connected credential (403), so a separate Pages token cannot be verified from here. PR #551 remains a draft and no production deployment has been made for this continuation.
- No Mail or Assist application code, routing, or deployment was changed.
