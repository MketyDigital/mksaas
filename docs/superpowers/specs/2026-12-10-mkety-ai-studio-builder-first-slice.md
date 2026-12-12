# Mkety AI Workspace Orchestrator — First Slice

## Status

- **Status:** Scope corrected from the user's 2026-12-10 clarification; implementation is in progress on draft PR #551.
- **Authority:** `AGENTS.md` and the existing AI runtime/Deploy boundaries.
- **Product:** The normal authenticated AI Workspace in a project. Enterprise AI remains a separate product with separate data, entitlements, policy, inference, and customer operations.

## Product model

The general AI Workspace is Mkety Platform's assistant and orchestration point. It should help users understand the platform, use existing workspace capabilities, and prepare or perform entitled actions through those capabilities. It is not the Enterprise AI customer runtime and should not duplicate Deploy, Agent Builder, Automation, or other workspace engines.

For the first slice, AI Studio can read bounded user-selected files and a file from a GitHub repository the signed-in user can access. It can propose a project agent draft; a project manager with `workspace.ai` access explicitly confirms creation through the existing project agent data boundary. The draft is not published automatically.

## Deployment policy

- Static websites and similarly simple sites must use a static host through Deploy: Cloudflare Pages (not Workers), with Azure Static Web Apps as a planned additional provider.
- A workspace owner/manager with `workspace.deploy` and a configured provider may explicitly publish an ordinary static site directly to its production target. Platform Control approval is not an extra prerequisite for that entitled self-service deployment.
- AI Studio delegates the deployment to Deploy. It does not call provider APIs or store provider credentials itself.
- Containers, persistent services, custom network topology, special domains, dedicated resources, or other infrastructure outside a supported static plan remain an operator/special-infrastructure path and may require approval.
- An AI proposal never publishes itself. The user must explicitly choose a Deploy action; Deploy rechecks project membership, role, entitlement, provider configuration, and the selected target.

## Current repository gap

- AI Studio now produces a static Pages manifest and submits it through Deploy to a separate Cloudflare Pages provider, with a direct production action guarded by project manager access and `workspace.deploy`. The legacy Worker candidate path is not used for AI prototypes.
- Azure Static Web Apps still has no Deploy provider/connection flow. Cloudflare Pages transport tests are authored but must run in exact-head CI and pass an isolated Pages-enabled provider smoke before release.
- Existing account-level GitHub OAuth is reusable for read-only repository files. AI Studio does not write to repositories in this slice.
- The user reports `MKETY_DEPLOYMENT_LOOKUP_SECRET` is now set and asked for opaque-string handling. The hostname resolver must require a non-empty header-safe value and exact Bearer match, without a fixed character or length format.

## Security and product boundaries

- AI Studio uses the central Mkety AI runtime and project scope. Enterprise AI state must not gate the normal AI Workspace.
- Attached file contents are bounded, per-request reference data, treated as untrusted text, and are not persisted by AI Studio.
- GitHub reads are limited to the authenticated user's connected account and a selected file. No repo writes, arbitrary network tool, shell, SQL, secret access, or unrestricted code execution is exposed.
- Creating an agent is a confirmed server action that checks manager access and `workspace.ai`; publishing remains a separate existing action.
- Static hosting provider credentials/configuration belong in Deploy's connection/configuration boundary, not in generated source or the AI prompt.

## Verification

- Cover opaque lookup-secret authorization, file bounds and path validation, AI source handling, project/entitlement checks, agent-draft tool behavior, and explicit agent creation UI.
- Add provider contract tests and a candidate static deployment smoke for each enabled hosting provider before claiming production-ready hosting.
- Keep AI Studio and new Deploy provider work in a draft PR until exact-head CI passes and provider setup is available.
