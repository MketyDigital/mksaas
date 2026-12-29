import { fireEvent, render, screen, waitFor } from '@testing-library/react';

import { WorkspaceSandboxTaskPanel } from './WorkspaceSandboxTaskPanel';

const revisionId = '00000000-0000-4000-8000-000000000001';
const jobId = '00000000-0000-4000-8000-000000000002';
const endpoint = '/api/tenants/mkety/projects/fixture/ai-studio/sandbox';

function response(value: unknown) {
  return { ok: true, json: async () => value } as Response;
}

describe('WorkspaceSandboxTaskPanel', () => {
  const originalFetch = global.fetch;
  afterEach(() => {
    global.fetch = originalFetch;
    jest.restoreAllMocks();
  });

  it('keeps the exact submission identity after ambiguity and shows only confirmed text output', async () => {
    const fetcher = jest.fn()
      .mockRejectedValueOnce(new Error('network'))
      .mockResolvedValueOnce(response({ jobId, status: 'queued' }))
      .mockResolvedValueOnce(response({ state: 'reconcile' }))
      .mockResolvedValueOnce(response({ state: 'completed', result: {
        status: 'succeeded', runtimeMs: 5, output: '<script>not markup</script>', outputTruncated: true,
      } }));
    global.fetch = fetcher as unknown as typeof fetch;
    render(<WorkspaceSandboxTaskPanel endpoint={endpoint} revisionId={revisionId} />);
    fireEvent.click(screen.getByRole('button', { name: /build saved revision/i }));
    expect(await screen.findByRole('alert')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /test saved revision/i })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: 'Retry same submission' }));
    expect(await screen.findByText('Current task: ' + jobId)).toBeInTheDocument();
    expect(JSON.parse(fetcher.mock.calls[0][1].body)).toMatchObject({ revisionId, task: 'build' });
    expect(fetcher.mock.calls[0][1].body).toBe(fetcher.mock.calls[1][1].body);
    fireEvent.click(screen.getByRole('button', { name: 'Check task status' }));
    expect(await screen.findByText(/Awaiting recovery/)).toBeInTheDocument();
    expect(screen.queryByLabelText('Task output')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: /run saved revision/i })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: 'Check task status' }));
    expect(await screen.findByLabelText('Task output')).toHaveTextContent('<script>not markup</script>');
    expect(screen.getByLabelText('Task output').querySelector('script')).toBeNull();
    expect(screen.getByText(/Output was truncated/)).toBeInTheDocument();
    await waitFor(() => expect(screen.getByRole('button', { name: /run saved revision/i })).toBeEnabled());
  });

  it('does not start an unsaved revision and permits owner-scoped lookup by task ID', async () => {
    global.fetch = jest.fn().mockResolvedValue(response({ state: 'failed', result: null })) as unknown as typeof fetch;
    render(<WorkspaceSandboxTaskPanel endpoint={endpoint} revisionId={null} />);
    expect(screen.getByRole('button', { name: /build saved revision/i })).toBeDisabled();
    fireEvent.change(screen.getByLabelText('Task ID'), { target: { value: jobId } });
    fireEvent.click(screen.getByRole('button', { name: 'Check task status' }));
    expect(await screen.findByText('Task failed; no execution result was recorded.')).toBeInTheDocument();
  });
  it('exposes preview only when configured and launches via a POST body, not a URL token', async () => {
    const action = 'https://' + jobId + '.preview.example.net/.mkety-preview/session';
    const code = 'a'.repeat(43);
    const fetcher = jest.fn().mockResolvedValueOnce(response({ jobId, status: 'queued' }))
      .mockResolvedValueOnce(response({ state: 'preview-ready', expiresAt: Date.now() + 60_000 }))
      .mockResolvedValueOnce(response({ action, code, expiresAt: Date.now() + 30_000 }));
    global.fetch = fetcher as unknown as typeof fetch;
    render(<WorkspaceSandboxTaskPanel endpoint={endpoint} revisionId={revisionId} previewDomain="preview.example.net" />);
    fireEvent.click(screen.getByRole('button', { name: /preview saved revision/i }));
    expect(await screen.findByText('Current task: ' + jobId)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Check task status' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Get preview access' }));
    const launch = await screen.findByRole('button', { name: 'Open private preview in new tab' });
    const form = launch.closest('form');
    expect(form).toHaveAttribute('action', action);
    expect(form).toHaveAttribute('method', 'post');
    expect(form).toHaveAttribute('rel', 'noopener');
    expect(form?.querySelector('input[name="code"]')).toHaveValue(code);
    expect(action).not.toContain(code);
  });

  it('does not present a cancellation request as a confirmed stop', async () => {
    const fetcher = jest.fn().mockResolvedValueOnce(response({ jobId, status: 'queued' }))
      .mockResolvedValueOnce(response({ state: 'cancelling' }))
      .mockResolvedValueOnce(response({ state: 'cancelled' }));
    global.fetch = fetcher as unknown as typeof fetch;
    render(<WorkspaceSandboxTaskPanel endpoint={endpoint} revisionId={revisionId} />);
    fireEvent.click(screen.getByRole('button', { name: /run saved revision/i }));
    fireEvent.click(await screen.findByRole('button', { name: 'Cancel task' }));
    expect(await screen.findByText(/Waiting for confirmed sandbox revocation/)).toBeInTheDocument();
    expect(fetcher.mock.calls[1][1]).toMatchObject({ method: 'DELETE', body: JSON.stringify({ jobId }) });
    expect(screen.getByRole('button', { name: /build saved revision/i })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: 'Check task status' }));
    expect(await screen.findByText('Task cancelled.')).toBeInTheDocument();
  });
});
