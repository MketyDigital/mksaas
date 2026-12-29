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
- Implement Azure Static Web Apps connection/provider support. Cloudflare Pages transport follows Wrangler's upload-token, global asset-check/upload route, and multipart-manifest flow. Provider smoke [#48954945490](https://github.com/MketyDigital/mksaas/actions/runs/48954945490) passed with the existing `CLOUDFLARE_API_TOKEN_2` fallback: it created a disposable Pages project, deployed and fetched a run-specific marker, then deleted the project. The credential value was not exposed. The workflow also supports an optional `CLOUDFLARE_PAGES_API_TOKEN` when configured.
- Keep direct production publish limited to entitled owner/manager actions on supported static providers; retain special handling for complex infrastructure.
- Read the fresh read-only Cloudflare audit output to verify the dispatch namespace and `MKETY_DEPLOYMENT_LOOKUP_SECRET` bindings. Do not change DNS or Mail routing as part of this step.

## Verification and deployment

- Exact-head GitHub CI for head `b92d86148c2c89f2fc3e40222442d7baa8e8a92a` passes tests, build, type-check, lint, CodeQL, Enterprise PostgreSQL, the AI Workspace foundation smoke, workspace shell smoke, and vinext build. Isolated candidate run [#48954949819](https://github.com/MketyDigital/mksaas/actions/runs/48954949819) passed staging database checks, candidate Worker deployment, route/public-AI/payment-boundary smokes, and cleanup. Its optional managed-AI commercial acceptance was skipped on this pull-request trigger; this does not claim commercial-accounting acceptance. The later docs-only head `e601dcb89b754f5ecb2b1f945bda0a8c02d0c628` has CI running. The Pages provider smoke passed project creation, static asset upload, marker fetch, and cleanup using the existing second Cloudflare token referenced by the repository's Mail handoff. GitHub's connected credential cannot enumerate secret names, but no new secret was required. PR #551 remains a draft and no production deployment has been made for this continuation.
- No Mail or Assist application code, routing, or deployment was changed.
