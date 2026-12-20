import { z } from 'zod';

const source = z.strictObject({ name: z.string().trim().min(1).max(200), content: z.string().min(1).max(16000) });
export const savedTurnOptions = z.strictObject({
  nativeSearch: z.boolean().default(false),
  projectTools: z.boolean().optional(),
  sources: z.array(source).max(3).default([]),
}).superRefine((value, context) => {
  if (value.nativeSearch && value.projectTools) context.addIssue({ code: 'custom', message: 'Select web search or project tools, not both.' });
  const encoder = new TextEncoder();
  if (value.sources.some(({ content }) => !content.trim() || content.includes('\0') || encoder.encode(content).byteLength > 16000) ||
    encoder.encode(JSON.stringify(value.sources)).byteLength > 24000) {
    context.addIssue({ code: 'custom', message: 'Saved source files exceed limits.' });
  }
});
export type SavedTurnOptions = z.infer<typeof savedTurnOptions>;
