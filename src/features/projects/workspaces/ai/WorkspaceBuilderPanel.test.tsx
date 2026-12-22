jest.mock('@/features/deploy/static-site-actions', () => ({ publishStaticSite: jest.fn() }));
jest.mock('./BuilderMonacoEditor', () => ({
  BuilderMonacoEditor: ({ path, value, disabled, onChange }: {
    path: string;
    value: string;
    disabled: boolean;
    onChange: (next: string) => void;
  }) => (
    <textarea
      aria-label={`Edit ${path}`}
      disabled={disabled}
      value={value}
      onChange={(event) => onChange(event.target.value)}
    />
  ),
}));
jest.mock('./builder-preview', () => ({ buildSafeBuilderPreview: jest.fn() }));

import { fireEvent, render, screen, waitFor } from '@testing-library/react';

import { WorkspaceBuilderPanel } from './WorkspaceBuilderPanel';
import { buildSafeBuilderPreview } from './builder-preview';

const digest = 'a'.repeat(64);
const nextDigest = 'b'.repeat(64);
const revisionId = '00000000-0000-4000-8000-000000000001';

function record(files: Array<{ path: string; content: string }>, id = revisionId, ordinal = 4, sha256 = digest) {
  return { id, ordinal, sha256, manifest: { version: 1 as const, files, sha256 } };
}

function jsonResponse(value: unknown) {
  return { ok: true, json: async () => value } as Response;
}

describe('WorkspaceBuilderPanel', () => {
  const originalFetch = global.fetch;

  afterEach(() => {
    global.fetch = originalFetch;
    jest.clearAllMocks();
  });

  it('loads a multi-file revision, saves an exact patch and reveals Deploy only for the saved state', async () => {
    const original = record([
      { path: 'index.html', content: '<h1>Home</h1>' },
      { path: 'about.html', content: '<h1>About</h1>' },
    ]);
    const saved = record([
      { path: 'index.html', content: '<h1>Home</h1>' },
      { path: 'about.html', content: '<h1>Updated about</h1>' },
    ], '00000000-0000-4000-8000-000000000002', 5, nextDigest);
    const fetchMock = jest.fn()
      .mockResolvedValueOnce(jsonResponse({ revision: original, history: [{ id: original.id, ordinal: original.ordinal, sha256: original.sha256 }] }))
      .mockResolvedValueOnce(jsonResponse({ revision: saved, history: [
        { id: saved.id, ordinal: saved.ordinal, sha256: saved.sha256 },
        { id: original.id, ordinal: original.ordinal, sha256: original.sha256 },
      ] }));
    global.fetch = fetchMock as unknown as typeof fetch;

    render(<WorkspaceBuilderPanel tenantSlug="mkety" projectSlug="support-portal" canPublish />);

    fireEvent.click(screen.getByRole('button', { name: 'Open builder' }));
    expect(await screen.findByLabelText('Edit index.html')).toBeInTheDocument();
    fireEvent.click(screen.getAllByRole('button', { name: 'about.html', exact: true })[0]!);
    const editor = await screen.findByLabelText('Edit about.html');

    expect(screen.queryByRole('button', { name: 'Publish saved revision' })).not.toBeInTheDocument();
    fireEvent.change(editor, { target: { value: '<h1>Updated about</h1>' } });
    expect(screen.getByText('Unsaved changes')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Publish saved revision' })).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Save revision' }));
    expect(await screen.findByText('Saved revision 5')).toBeInTheDocument();
    const publish = screen.getByRole('button', { name: 'Publish saved revision' });
    const form = publish.closest('form');
    expect(form?.querySelector<HTMLInputElement>('input[name="tenantSlug"]')?.value).toBe('mkety');
    expect(form?.querySelector<HTMLInputElement>('input[name="projectSlug"]')?.value).toBe('support-portal');
    expect(form?.querySelector<HTMLInputElement>('input[name="builderRevisionId"]')?.value).toBe(saved.id);
    expect(form?.querySelector<HTMLInputElement>('input[name="builderRevisionDigest"]')?.value).toBe(saved.sha256);
    expect(screen.getByRole('link', { name: 'Download saved ZIP' })).toHaveAttribute(
      'href',
      `/api/tenants/mkety/projects/support-portal/ai-studio/builder?id=${saved.id}&download=zip`,
    );

    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    expect(fetchMock.mock.calls[1]?.[0]).toBe('/api/tenants/mkety/projects/support-portal/ai-studio/builder');
    expect(JSON.parse(String(fetchMock.mock.calls[1]?.[1]?.body))).toEqual({
      action: 'patch',
      expectedId: original.id,
      expectedDigest: original.sha256,
      changes: [{ path: 'about.html', before: '<h1>About</h1>', after: '<h1>Updated about</h1>' }],
    });
  });

  it('previews the selected saved HTML page in an opaque iframe and closes it after an edit', async () => {
    const original = record([
      { path: 'index.html', content: '<h1>Home</h1>' },
      { path: 'about.html', content: '<h1>About</h1>' },
    ]);
    const fetchMock = jest.fn().mockResolvedValueOnce(jsonResponse({
      revision: original,
      history: [{ id: original.id, ordinal: original.ordinal, sha256: original.sha256 }],
    }));
    global.fetch = fetchMock as unknown as typeof fetch;
    jest.mocked(buildSafeBuilderPreview).mockResolvedValue('<h1>Safe preview</h1>');

    render(<WorkspaceBuilderPanel tenantSlug="mkety" projectSlug="support-portal" />);

    fireEvent.click(screen.getByRole('button', { name: 'Open builder' }));
    expect(await screen.findByText('Saved revision 4')).toBeInTheDocument();
    fireEvent.click(screen.getAllByRole('button', { name: 'about.html', exact: true })[1]!);

    const frame = await screen.findByTitle('Builder layout preview');
    expect(frame).toHaveAttribute('sandbox', '');
    expect(frame).toHaveAttribute('referrerpolicy', 'no-referrer');
    expect(frame).toHaveAttribute('srcdoc', '<h1>Safe preview</h1>');
    expect(buildSafeBuilderPreview).toHaveBeenCalledWith(original.manifest, original.sha256, 'about.html');

    fireEvent.change(screen.getByLabelText('Edit index.html'), { target: { value: '<h1>Unsaved home</h1>' } });
    expect(screen.queryByTitle('Builder layout preview')).not.toBeInTheDocument();
    expect(screen.getByText('Unsaved changes')).toBeInTheDocument();
  });
});
