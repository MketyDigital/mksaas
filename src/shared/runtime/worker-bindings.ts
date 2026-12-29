import { after } from 'next/server';

// Node has no Worker bindings. Never synthesize a queue, AI binding or Hyperdrive
// connection from environment strings. Existing provider checks must fail closed.
export const env: typeof import('cloudflare:workers').env = Object.freeze({});

// Preserve the request lifetime for existing channel handlers on native Next.
// This is not a durable queue; durable jobs are implemented separately.
export function waitUntil(promise: Promise<unknown>): void {
  after(async () => { await promise; });
}
