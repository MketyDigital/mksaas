import { runCentralAi } from '@/features/ai-runtime/providers/central-runtime';
import { createStaticAppArtifact, parseStaticAppProposal } from '@/features/projects/workspaces/ai/static-app-artifact';
import { requireProjectAccess } from '@/features/projects/server/access';
import { withRequestDatabase } from '@/shared/db/request';
import { env } from '@/shared/lib/env';
import { logger } from '@/shared/lib/logger';

export const maxDuration = 30;

type StudioMessage = { role: 'user' | 'assistant'; content: string };

function json(data: unknown, status = 200) {
  return Response.json(data, {
    status,
    headers: { 'Cache-Control': 'private, no-store' },
  });
}

function isStudioMessage(value: unknown): value is StudioMessage {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const message = value as Record<string, unknown>;
  return (
    (message.role === 'user' || message.role === 'assistant') &&
    typeof message.content === 'string' &&
    message.content.trim().length > 0 &&
    message.content.length <= 4_000
  );
}

export async function POST(request: Request, context: { params: Promise<{ tenant: string; project: string }> }) {
  return withRequestDatabase(async () => {
    if (!env.ENABLE_AI_FEATURES) return json({ error: 'AI features are not available right now.' }, 503);
    const contentLength = Number(request.headers.get('content-length') ?? 0);
    if (contentLength > 64_000)
      return json({ error: 'This conversation is too long. Start a new chat and try again.' }, 413);

    const { tenant: tenantSlug, project: projectSlug } = await context.params;
    const access = await requireProjectAccess({ tenantSlug, projectSlug });
    if (access.status !== 'ok') {
      return json(
        { error: access.status === 'forbidden' ? 'You do not have access to this project.' : 'Project not found.' },
        access.status === 'forbidden' ? 403 : 404,
      );
    }

    const body = (await request.json().catch(() => null)) as { mode?: unknown; messages?: unknown } | null;
    const mode = body?.mode;
    const rawMessages = body?.messages;
    if (
      (mode !== 'chat' && mode !== 'prototype') ||
      !Array.isArray(rawMessages) ||
      rawMessages.length < 1 ||
      rawMessages.length > 24 ||
      !rawMessages.every(isStudioMessage)
    ) {
      return json({ error: 'Send a valid message to AI Studio.' }, 400);
    }
    const messages = rawMessages.map(({ role, content }) => ({ role, content: content.trim() }));
    if (messages.at(-1)?.role !== 'user') return json({ error: 'Your latest message is missing.' }, 400);

    const system =
      mode === 'prototype'
        ? `You are Mkety AI Studio, a project-scoped helper and simple static app builder for project "${access.project.name}" in workspace "${access.tenant.name}".
Help the user shape and build a small single-page web app. When the requirements are clear enough, call only the provided prepare_static_app function with a short name, description, and complete self-contained HTML document. The page may use inline CSS and small inline JavaScript for local interactions. Do not include remote scripts, remote styles, remote images, network calls, forms that submit data, iframes, object/embed elements, credentials, or access to project secrets. Keep the app small and explain what it does. This function only returns a draft for the user to review; it does not save, mutate project state, run the app on the server, or deploy it. Do not claim that an app is deployed. Ask one focused question if an important requirement is missing.`
        : `You are Mkety AI Studio, the chat and helper for the project "${access.project.name}" in the workspace "${access.tenant.name}".
Answer naturally and helpfully. Explain concepts, think through options, draft plans, and help the user understand how they might approach a problem. Do not call tools, take actions, change settings, edit files, send messages, or deploy anything. Never claim that you performed work. If the user asks to make a change, explain what they could do and ask before treating a draft as approved.`;

    try {
      const appTool = {
        name: 'prepare_static_app',
        description:
          'Propose one small self-contained static web app for the user to review. This does not save or deploy it.',
        inputSchema: {
          type: 'object',
          properties: {
            name: { type: 'string', minLength: 1, maxLength: 80 },
            description: { type: 'string', maxLength: 300 },
            html: { type: 'string', minLength: 1, maxLength: 48000 },
          },
          required: ['name', 'description', 'html'],
          additionalProperties: false,
        },
      };
      const response = await runCentralAi({
        tenantId: access.tenant.id,
        projectId: access.project.id,
        actorUserId: access.session.user.id,
        messages: messages.slice(-16),
        system,
        taskClass: 'smart',
        maxOutputTokens: mode === 'prototype' ? 1_600 : 1_200,
        temperature: 0.5,
        ...(mode === 'prototype' ? { tools: [appTool] } : {}),
      });
      if (mode === 'prototype' && response.toolCalls?.length) {
        if (response.toolCalls.length !== 1 || response.toolCalls[0]?.name !== appTool.name) {
          return json(
            { error: 'Mkety AI returned an unsupported app-building action. Please refine the request and try again.' },
            502,
          );
        }
        let rawProposal: unknown;
        try {
          rawProposal = JSON.parse(response.toolCalls[0].argumentsJson);
        } catch {
          return json({ error: 'Mkety AI returned an invalid app draft. Please try again.' }, 502);
        }
        const proposal = parseStaticAppProposal(rawProposal);
        if (!proposal)
          return json(
            { error: 'The app draft was too large or incomplete. Please simplify the request and try again.' },
            422,
          );
        return json({
          answer:
            response.text.trim() ||
            `I drafted ${proposal.name}. Review the preview below before requesting deployment.`,
          appProposal: { ...proposal, artifact: createStaticAppArtifact(proposal) },
        });
      }
      if (!response.text.trim()) return json({ error: 'Mkety AI did not return a response. Please try again.' }, 503);
      return json({ answer: response.text });
    } catch (error) {
      logger.error({ error, tenantId: access.tenant.id, projectId: access.project.id }, 'AI Studio response failed');
      const message = error instanceof Error ? error.message : '';
      return json(
        {
          error: message.includes('Tool calling is not yet enabled')
            ? 'App generation is not available on the selected AI model route right now. Chat & help is still available.'
            : 'Mkety AI could not complete that response. Try again in a moment.',
        },
        503,
      );
    }
  });
}
