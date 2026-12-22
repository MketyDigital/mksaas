import { fireEvent, render, screen } from '@testing-library/react';

import { StudioSpeechPanel } from './StudioSpeechPanel';

const ids = {
  tenantId: '24e3d60b-6e2a-4fe4-a761-e4dde34907e3',
  projectId: '68afe9d2-1006-49fb-8b89-092a52c69c35',
  contractId: '01b9b8f1-3769-4532-9d0f-15e67b96e936',
  engagementId: 'f04b8c36-7e71-48e8-8c52-b0d2bca2cb93',
};
const originalFetch = global.fetch;

function response(data: unknown) {
  return { ok: true, json: async () => data } as Response;
}

afterEach(() => {
  global.fetch = originalFetch;
  jest.restoreAllMocks();
});

it('requires explicit confirmation and preserves the idempotency key when retrying narration', async () => {
  const fetchMock = jest.fn()
    .mockRejectedValueOnce(new Error('Connection lost'))
    .mockResolvedValueOnce(response({ artifactId: 'd6a31888-31a8-466e-a216-3b3e89d8d2ca', status: 'rights-review-required' }));
  global.fetch = fetchMock as unknown as typeof fetch;
  const confirm = jest.spyOn(window, 'confirm').mockReturnValue(false);

  render(<StudioSpeechPanel {...ids} projects={[{ id: ids.projectId, name: 'Support Portal' }]} media={[]}
    capabilities={['speech-synthesis']} disabled={false} />);

  fireEvent.change(screen.getByLabelText('Narration text'), { target: { value: 'Welcome to Studio.' } });
  fireEvent.click(screen.getByRole('button', { name: 'Generate WAV narration' }));
  expect(confirm).toHaveBeenCalledWith('Submit this request using your approved Studio agreement and applicable charges?');
  expect(fetchMock).not.toHaveBeenCalled();

  confirm.mockReturnValue(true);
  fireEvent.click(screen.getByRole('button', { name: 'Generate WAV narration' }));
  expect(await screen.findByRole('status')).toHaveTextContent('Connection lost');
  fireEvent.click(screen.getByRole('button', { name: 'Generate WAV narration' }));
  expect(await screen.findByRole('status')).toHaveTextContent('Narration created; rights review required.');

  expect(fetchMock).toHaveBeenCalledTimes(2);
  const first = JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body));
  const second = JSON.parse(String(fetchMock.mock.calls[1]?.[1]?.body));
  expect(first).toMatchObject({ ...ids, capability: 'speech-synthesis', text: 'Welcome to Studio.',
    voice: 'en-US-JennyNeural', format: 'wav', operationKey: expect.any(String) });
  expect(second).toEqual(first);
  expect(screen.getByRole('status')).toHaveTextContent('d6a31888-31a8-466e-a216-3b3e89d8d2ca');
  expect(screen.queryByRole('link', { name: /download/i })).not.toBeInTheDocument();
});

it('offers only reviewed, downloadable WAVs from the selected project for transcription', async () => {
  const selectedArtifactId = '9f6f0dd4-4d1c-4d7a-8ab9-4fd570a642c4';
  const fetchMock = jest.fn().mockResolvedValue(response({ text: 'Hello from the recording.' }));
  global.fetch = fetchMock as unknown as typeof fetch;
  jest.spyOn(window, 'confirm').mockReturnValue(true);
  render(<StudioSpeechPanel {...ids} projects={[
    { id: ids.projectId, name: 'Support Portal' },
    { id: 'a9037c2b-78c1-49e2-a965-ef320724d426', name: 'Marketing' },
  ]} media={[
    { artifactId: selectedArtifactId, projectId: ids.projectId, contentType: 'audio/wav', canDownload: true },
    { artifactId: '4417c86c-e022-442b-8c72-bb34b66411a5', projectId: ids.projectId, contentType: 'audio/wav', canDownload: false },
    { artifactId: '5517c86c-e022-442b-8c72-bb34b66411a5', projectId: ids.projectId, contentType: 'audio/mpeg', canDownload: true },
    { artifactId: '6617c86c-e022-442b-8c72-bb34b66411a5', projectId: 'a9037c2b-78c1-49e2-a965-ef320724d426', contentType: 'audio/wav', canDownload: true },
  ]} capabilities={['transcription']} disabled={false} />);

  const picker = screen.getByLabelText('Reviewed PCM WAV');
  expect(picker.querySelectorAll('option')).toHaveLength(2);
  expect(picker).toHaveTextContent(selectedArtifactId);
  expect(picker).not.toHaveTextContent('4417c86c-e022-442b-8c72-bb34b66411a5');
  expect(picker).not.toHaveTextContent('5517c86c-e022-442b-8c72-bb34b66411a5');
  expect(picker).not.toHaveTextContent('6617c86c-e022-442b-8c72-bb34b66411a5');

  fireEvent.change(picker, { target: { value: selectedArtifactId } });
  fireEvent.click(screen.getByRole('button', { name: 'Transcribe audio' }));
  expect(await screen.findByRole('status')).toHaveTextContent('Hello from the recording.');
  expect(JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body))).toMatchObject({
    ...ids, capability: 'transcription', artifactId: selectedArtifactId, operationKey: expect.any(String),
  });
  expect(screen.queryByRole('link', { name: /download/i })).not.toBeInTheDocument();
});
