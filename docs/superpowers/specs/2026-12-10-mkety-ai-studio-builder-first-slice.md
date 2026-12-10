# Mkety AI Studio Builder — First Slice

## Status

- **Status:** Implementation scope established from the user's 2026-12-10 direction.
- **Authority:** `AGENTS.md`, with the September 5 workspace-foundation spec treated as historical scope for that earlier presentation phase.
- **Workspace:** Authenticated, project-scoped Mkety AI Workspace.

## Goal

Extend AI Studio from chat/prototype suggestions into a small, useful app-building path with bounded tool use, explicit mutations, and approval-gated non-production preview deployment. Reuse the current Mkety AI runtime and Deploy workflow; do not add a separate agent platform or deploy engine.

## First-slice behavior

1. **Chat & help** remains a normal project-scoped assistant.
2. **Build a small app** asks the managed AI route for one static HTML/CSS/JavaScript prototype through an allowlisted function schema.
3. Render the returned page in a sandboxed, opaque-origin preview with a restrictive Content Security Policy. Do not execute customer code in the Platform Worker.
4. The model returns a proposal only. It cannot write files, insert database rows, or deploy.
5. A project manager explicitly requests a preview by selecting an existing non-production Deploy environment and submitting the generated bundle through the existing `createCustomerDeploymentRequest` Server Action.
6. That existing action validates tenant/project/manager/entitlement and bundle shape, stores the bounded artifact, and creates a pending request. Platform Control must separately approve execution.

## Guardrails

- Use the central Mkety AI runtime. Tool calling is enabled only when the selected managed route supports it; do not bypass BYOK/provider restrictions.
- No arbitrary URLs, HTTP fetch tool, SQL tool, shell, repo write, secret access, external connector, or unrestricted code execution tool.
- The generated artifact is a single static HTML page wrapped in a deterministic Worker module. Restrict output size and disallow external resources in the preview/deployed response policy.
- Mutations require an explicit user action and existing server-side authorization checks. AI-generated arguments are untrusted input.
- Only an existing unprotected development/preview/staging environment is selectable. No production environment, DNS, custom-domain, alias promotion, or automatic Platform Control approval.
- No new database schema, queue, worker, provider credentials, or inference flag changes in this slice.
- Keep chat and generated preview state in the page until the user submits a preview request. The existing deployment request/artifact record is the durable handoff.

## Known operational gate

The current `docs/CURRENT_WORKSTREAM_STATUS.md` says the customer router is not active: Cloudflare dispatch namespace access returned 403, and the `MKETY_DEPLOYMENT_LOOKUP_SECRET` binding is missing from the platform. Code may create a pending preview request, but a real customer preview must not be claimed until those prerequisites are resolved and an isolated router smoke passes.

## Verification

- Route tests: project isolation, safe chat route, tool-call schema/size validation, malformed provider output, and no mutation during generation.
- UI tests: sandboxed app preview, no automatic deployment, explicit request action, and disabled/protected environment handling.
- Reuse existing Deploy tests for the request authorization, non-production restriction, artifact validation, and approval boundary.
- Exact-head CI: test, type-check, lint, build, CodeQL, AI/workspace smoke, vinext smoke, and isolated candidate workflow.
