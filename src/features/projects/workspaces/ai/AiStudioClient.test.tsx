jest.mock('@/features/deploy/static-site-actions', () => ({
  publishStaticSite: jest.fn(),
}));

jest.mock('./actions', () => ({
  createAiStudioAgentDraft: jest.fn(),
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

  it('keeps the same metered operation on retry and shows returned web sources', async () => {
    const fetchMock = jest.fn().mockRejectedValueOnce(new Error('Connection lost')).mockResolvedValueOnce({
      ok: true,
      json: async () => ({
        answer: 'Here is what I found.',
        citations: [{ title: 'Reference', url: 'https://example.com/reference' }],
      }),
    });
    global.fetch = fetchMock;
    render(<AiStudioClient canCreateAgents canPublishStaticSite projectName="Project" projectSlug="project"
      tenantSlug="mkety" meteredChat={{ nativeSearch: true }} />);
    expect(screen.queryByLabelText('Search the web')).not.toBeInTheDocument();
    fireEvent.click(screen.getByLabelText('Use MKredit for this chat'));
    fireEvent.click(screen.getByLabelText('Search the web'));
    fireEvent.change(screen.getByLabelText('Message Mkety AI'), { target: { value: 'Find a reference.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Connection lost');
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    expect(await screen.findByRole('link', { name: 'Reference' })).toHaveAttribute('href', 'https://example.com/reference');
    const [first, second] = fetchMock.mock.calls.map(([, options]) => JSON.parse(options.body).meteredChat);
    expect(first).toMatchObject({ operationKey: expect.any(String), nativeSearch: true });
    expect(second).toEqual(first);
  });

  it('selects read-only project tools instead of native search and retains a metered retry identity', async () => {
    const fetchMock = jest.fn().mockRejectedValueOnce(new Error('Connection lost')).mockResolvedValueOnce({
      ok: true, json: async () => ({ answer: 'Final answer' }),
    });
    global.fetch = fetchMock;
    render(<AiStudioClient canCreateAgents canPublishStaticSite projectName="Project" projectSlug="project"
      tenantSlug="mkety" meteredChat={{ nativeSearch: true, streaming: true, tools: true }} />);
    fireEvent.click(screen.getByLabelText('Use MKredit for this chat'));
    fireEvent.click(screen.getByLabelText('Search the web'));
    fireEvent.click(screen.getByLabelText(/Read project information/));
    expect(screen.getByLabelText('Search the web')).not.toBeChecked();
    fireEvent.change(screen.getByLabelText('Message Mkety AI'), { target: { value: 'Describe project.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Connection lost');
    fireEvent.click(screen.getByLabelText('Search the web'));
    expect(screen.getByLabelText(/Read project information/)).not.toBeChecked();
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    expect(await screen.findByText('Final answer')).toBeInTheDocument();
    const [first, second] = fetchMock.mock.calls.map(([, options]) => JSON.parse(options.body).meteredChat);
    expect(first).toMatchObject({ tools: true, stream: true, nativeSearch: false });
    expect(second).toMatchObject({ operationKey: first.operationKey, nativeSearch: true });
  });

  it('shows a sandboxed generated app and offers an explicit Deploy production publish', async () => {
    const artifact = {
      files: [
        { path: 'index.html', content: '<h1>Help</h1>', contentType: 'text/html; charset=utf-8' },
        {
          path: '_headers',
          content: '/*\\n Content-Security-Policy: default-src none',
          contentType: 'text/plain; charset=utf-8',
        },
      ],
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
        canCreateAgents
        canPublishStaticSite
        projectName="Support Portal"
        projectSlug="support-portal"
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
    expect(screen.getByRole('button', { name: /Publish with Deploy/i })).toBeInTheDocument();
    expect(screen.getByText(/no extra Platform Control approval/i)).toBeInTheDocument();

    await waitFor(() => expect(global.fetch).toHaveBeenCalledTimes(1));
  });

  it('directs users without Deploy entitlement to the Deploy workspace', async () => {
    global.fetch = jest.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        answer: 'I drafted a small page.',
        appProposal: {
          name: 'Support Portal',
          description: 'A simple help page.',
          html: '<h1>Help</h1>',
          artifact: {
            files: [{ path: 'index.html', content: '<h1>Help</h1>', contentType: 'text/html; charset=utf-8' }],
          },
        },
      }),
    }) as jest.Mock;
    render(
      <AiStudioClient
        canCreateAgents
        canPublishStaticSite={false}
        projectName="Support Portal"
        projectSlug="support-portal"
        tenantSlug="mkety"
      />,
    );

    fireEvent.click(screen.getByRole('tab', { name: /Build a small app/i }));
    fireEvent.change(screen.getByLabelText('Message Mkety AI'), { target: { value: 'Build a help page.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));

    expect(await screen.findByText('Support Portal')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Publish with Deploy/i })).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Open Deploy workspace' })).toHaveAttribute(
      'href',
      '/app/mkety/projects/support-portal/deploy',
    );
  });

  it('imports one GitHub file and includes it only with the next AI message', async () => {
    global.fetch = jest
      .fn()
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({ repositories: [{ fullName: 'MketyDigital/mksaas', defaultBranch: 'main' }] }),
      })
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({ source: { name: 'MketyDigital/mksaas/README.md', content: '# Project context' } }),
      })
      .mockResolvedValueOnce({ ok: true, json: async () => ({ answer: 'I read the README.' }) }) as jest.Mock;

    render(
      <AiStudioClient
        canCreateAgents
        canPublishStaticSite={false}
        projectName="Support Portal"
        projectSlug="support-portal"
        tenantSlug="mkety"
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: /Load GitHub repositories/i }));
    expect(await screen.findByRole('option', { name: 'MketyDigital/mksaas' })).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('File path'), { target: { value: 'README.md' } });
    fireEvent.click(screen.getByRole('button', { name: 'Attach file' }));
    expect(await screen.findByText('MketyDigital/mksaas/README.md')).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText('Message Mkety AI'), { target: { value: 'Summarize this project.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    await waitFor(() => expect(global.fetch).toHaveBeenCalledTimes(3));
    const aiRequest = (global.fetch as jest.Mock).mock.calls[2]?.[1];
    expect(JSON.parse(aiRequest.body)).toMatchObject({
      sources: [{ name: 'MketyDigital/mksaas/README.md', content: '# Project context' }],
    });
  });

  it('requires the manager to confirm creating an agent draft', async () => {
    global.fetch = jest.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        answer: 'Review this agent draft before creating it.',
        agentProposal: { name: 'Support Assistant', instructions: 'Answer support questions with concise steps.' },
      }),
    }) as jest.Mock;

    render(
      <AiStudioClient
        canCreateAgents
        canPublishStaticSite={false}
        projectName="Support Portal"
        projectSlug="support-portal"
        tenantSlug="mkety"
      />,
    );
    fireEvent.change(screen.getByLabelText('Message Mkety AI'), { target: { value: 'Create a support agent.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));

    expect(await screen.findByText('Support Assistant')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Create agent draft' })).toBeInTheDocument();
    expect(screen.getByText(/Publishing remains a separate action/i)).toBeInTheDocument();
  });
});
