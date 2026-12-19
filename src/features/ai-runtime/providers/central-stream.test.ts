/** @jest-environment node */
jest.mock('../server/provider-connections', () => ({
  resolveByokProviderConnection: jest.fn(),
}));

import { openCentralByokStep, streamAdmittedCentralStep } from './central-stream';
import type { CentralAiStreamEvent, CentralAiStreamRequest } from './sdk-stream';
import { centralAiStreamResponse } from './stream-response';
import { resolveByokProviderConnection } from '../server/provider-connections';

const scope = { tenantId: 'tenant-a', projectId: 'project-a', runId: 'run-a', step: 1 };
const receipt = { type: 'finished', inputTokens: 8, outputTokens: 5, reason: 'stop' } as const;
const call = { type: 'tool-call', id: 'call-a', name: 'draft', input: { name: 'Example' } } as const;

function request(signal = new AbortController().signal): CentralAiStreamRequest {
  return {
    model: 'example',
    system: 'Help with this project.',
    messages: [{ role: 'user', content: 'Hello' }],
    signal,
  };
}

describe('central streaming boundaries', () => {
  it('does not dispatch a managed step after denied admission', async () => {
    const dispatch = jest.fn();
    const admit = jest.fn().mockRejectedValue(new Error('Denied'));
    await expect(streamAdmittedCentralStep({ scope, request: request(), admit, dispatch }).next()).rejects.toThrow(
      'Denied',
    );
    expect(dispatch).not.toHaveBeenCalled();
  });

  it('measures usage and settles before yielding proposals', async () => {
    const settle = jest.fn().mockResolvedValue(undefined);
    const reconcile = jest.fn();
    const admit = jest.fn().mockResolvedValue({ settle, reconcile });
    const input = request();
    const output = streamAdmittedCentralStep({
      scope,
      request: input,
      admit,
      async *dispatch() {
        expect(admit).toHaveBeenCalledWith(scope, input);
        yield call;
        yield receipt;
      },
    });
    expect(await output.next()).toEqual({ done: false, value: call });
    expect(settle).toHaveBeenCalledWith({ inputTokens: 8, outputTokens: 5 });
    expect(await output.next()).toEqual({ done: false, value: receipt });
    await output.return(undefined);
    expect(reconcile).not.toHaveBeenCalled();
  });

  it('retains the lease for missing usage and interrupted output', async () => {
    const reconcile = jest.fn().mockResolvedValue(undefined);
    const settle = jest.fn();
    const admit = jest.fn().mockResolvedValue({ settle, reconcile });
    const unknown = streamAdmittedCentralStep({
      scope,
      request: request(),
      admit,
      async *dispatch() {
        yield call;
        yield { ...receipt, inputTokens: undefined };
      },
    });
    await expect(unknown.next()).rejects.toThrow('reconciliation');
    expect(reconcile).toHaveBeenCalledWith('usage_unknown');
    const interrupted = streamAdmittedCentralStep({
      scope,
      request: request(),
      admit,
      async *dispatch() {
        yield { type: 'text', text: 'partial' };
        yield receipt;
      },
    });
    await interrupted.next();
    await interrupted.return(undefined);
    expect(reconcile).toHaveBeenCalledWith('stream_interrupted');
    expect(settle).not.toHaveBeenCalled();
  });

  it('fails closed for unsupported BYOK and disables native search without connection opt-in', async () => {
    const resolve = jest.mocked(resolveByokProviderConnection);
    const input = { ...request(), ...scope, providerConnectionId: 'connection-a', nativeSearch: true };
    const streamStep = jest.fn();
    resolve.mockResolvedValueOnce({ adapter: {}, connection: {} } as never);
    await expect(openCentralByokStep(input)).rejects.toThrow('does not support');
    resolve.mockResolvedValueOnce({ adapter: { streamStep }, connection: { metadata: {} } } as never);
    await expect(openCentralByokStep(input)).rejects.toThrow('not been enabled');
    expect(streamStep).not.toHaveBeenCalled();
    expect(resolve).toHaveBeenCalledWith({
      tenantId: scope.tenantId,
      projectId: scope.projectId,
      connectionId: input.providerConnectionId,
    });
  });

  it('aborts the provider and closes its iterator when the client cancels', async () => {
    const stop = new AbortController();
    let closed = false;
    async function* events(): AsyncGenerator<CentralAiStreamEvent> {
      try {
        yield { type: 'text', text: 'hello' };
      } finally {
        closed = true;
      }
    }
    const response = centralAiStreamResponse(events(), stop);
    const reader = response.body!.getReader();
    const first = await reader.read();
    expect(new TextDecoder().decode(first.value)).toBe('{"type":"text","text":"hello"}\n');
    await reader.cancel();
    expect(stop.signal.aborted).toBe(true);
    expect(closed).toBe(true);
  });
});
