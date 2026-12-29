import { assertWorkspacePreviewOrigins, type WorkspacePreviewOrigins } from '@/shared/sandbox/workspace-preview-origin';

/** Deliberately disabled by default; deployment must accept the domain boundary. */
export function workspaceSandboxPreviewConfig(): WorkspacePreviewOrigins | null {
  if (process.env.MKETY_WORKSPACE_SANDBOX_PREVIEW_ENABLED !== 'true') return null;
  const origins = {
    previewDomain: process.env.MKETY_WORKSPACE_PREVIEW_DOMAIN ?? '',
    platformOrigin: process.env.MKETY_WORKSPACE_PREVIEW_PLATFORM_ORIGIN ?? '',
  };
  try { assertWorkspacePreviewOrigins(origins); return origins; }
  catch { return null; }
}
