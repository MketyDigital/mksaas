import { runCentralAi } from '@/features/ai-runtime/providers/central-runtime';
import { requireProjectAccess } from '@/features/projects/server/access';
import { withRequestDatabase } from '@/shared/db/request';
import { env } from '@/shared/lib/env';
import { logger } from '@/shared/lib/logger';

export const maxDuration = 30;

type StudioMode = 'chat' | 'prototype';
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
        ? `You are Mkety AI Studio, a helpful product and prototype guide for the project "${access.project.name}" in the workspace "${access.tenant.name}".
Help the user explore a small app idea by clarifying the problem, intended user, key screens, a short user flow, visual direction, and important edge cases. Use a compact outline and plain language. Offer a lightweight text wireframe when it helps. The user is exploring a prototype only: do not write to project files, call tools, run code, create resources, or deploy anything. Do not claim that you built, changed, tested, or launched an application. Ask one focused question when a missing detail would materially change the prototype.`
        : `You are Mkety AI Studio, the chat and helper for the project "${access.project.name}" in the workspace "${access.tenant.name}".
Answer naturally and helpfully. Explain concepts, think through options, draft plans, and help the user understand how they might approach a problem. Do not call tools, take actions, change settings, edit files, send messages, or deploy anything. Never claim that you performed work. If the user asks to make a change, explain what they could do and ask before treating a draft as approved.`;

    try {
      const response = await runCentralAi({
        tenantId: access.tenant.id,
        projectId: access.project.id,
        actorUserId: access.session.user.id,
        messages: messages.slice(-16),
        system,
        taskClass: 'smart',
        maxOutputTokens: mode === 'prototype' ? 1_600 : 1_200,
        temperature: 0.5,
      });
      if (!response.text.trim()) return json({ error: 'Mkety AI did not return a response. Please try again.' }, 503);
      return json({ answer: response.text });
    } catch (error) {
      logger.error({ error, tenantId: access.tenant.id, projectId: access.project.id }, 'AI Studio response failed');
      return json({ error: 'Mkety AI could not complete that response. Try again in a moment.' }, 503);
    }
  });
}
