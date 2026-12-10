jest.mock('@/features/deploy/actions', () => ({
  createCustomerDeploymentRequest: jest.fn(),
}));

jest.mock('@/features/assistant/components/ChatMessageRenderer', () => ({
  ChatMessageRenderer: ({ content }: { content: string }) => <div>{content}</div>,
}));

import { fireEvent, render, screen, waitFor } from '@testing-library/react';

import { AiStudioClient } from './AiStudioClient';

describe('AI Studio app builder', () => {
  const originalFetch = global.fetch;

  afterEach(() => {
    global.fetch = originalFetch;
    jest.clearAllMocks();
  });

  it('shows a sandboxed generated app and waits for an explicit preview request', async () => {
    const artifact = {
      mainModule: 'index.js',
      compatibilityDate: '2026-12-10',
      modules: [{ name: 'index.js', source: 'export default {}', contentType: 'application/javascript+module' }],
    };
    global.fetch = jest.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        answer: 'I drafted a support portal for you.',
        appProposal: { name: 'Support Portal', description: 'A simple help page.', html: '<h1>Help</h1>', artifact },
      }),
    }) as jest.Mock;

    render(
      <AiStudioClient
        canRequestPreview
        projectName="Support Portal"
        projectSlug="support-portal"
        previewEnvironments={[{ id: 'env-preview', label: 'Support Portal · Preview' }]}
        tenantSlug="mkety"
      />,
    );

    fireEvent.click(screen.getByRole('tab', { name: /Build a small app/i }));
    fireEvent.change(screen.getByLabelText('Message Mkety AI'), { target: { value: 'Build a help page.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));

    expect(await screen.findByText('Support Portal')).toBeInTheDocument();
    expect(screen.getByText('I drafted a support portal for you.')).toBeInTheDocument();
    const preview = screen.getByTitle('Support Portal sandboxed app preview');
    expect(preview).toHaveAttribute('sandbox', 'allow-scripts');
    expect(preview.getAttribute('srcdoc')).toContain("connect-src 'none'");
    expect(screen.getByRole('button', { name: /Request preview approval/i })).toBeInTheDocument();
    expect(screen.getByText(/Platform Control must approve/i)).toBeInTheDocument();

    await waitFor(() => expect(global.fetch).toHaveBeenCalledTimes(1));
  });

  it('does not show a deployment action for a project without a non-production environment', () => {
    render(
      <AiStudioClient
        canRequestPreview
        projectName="Support Portal"
        projectSlug="support-portal"
        previewEnvironments={[]}
        tenantSlug="mkety"
      />,
    );

    expect(screen.queryByRole('button', { name: /Request preview approval/i })).not.toBeInTheDocument();
  });
});
