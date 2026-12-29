/** @jest-environment node */
import { deliverStudioMedia } from './studio-media-delivery';

it('requires a current grant before reading and again before releasing verified bytes', async () => {
  const scope = { product: 'studio' as const, tenantId: 'tenant', projectId: 'project' };
  const artifact = { revision: { ...scope, artifactId: 'artifact', revisionId: 'revision' },
    storage: 'azure-blob' as const, sha256: 'a'.repeat(64), byteLength: 4, contentType: 'image/png' };
  const bytes = new ArrayBuffer(4);
  const resolve = jest.fn().mockResolvedValue(artifact), read = jest.fn().mockResolvedValue(bytes);
  const authorize = jest.fn().mockResolvedValue(undefined);
  const input = { scope, artifactId: 'artifact', content: { resolve, read }, authorize, signal: new AbortController().signal };
  authorize.mockRejectedValueOnce(new Error('Denied'));
  await expect(deliverStudioMedia(input)).rejects.toThrow('Denied');
  expect(resolve).not.toHaveBeenCalled();
  authorize.mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error('Revoked'));
  await expect(deliverStudioMedia(input)).rejects.toThrow('Revoked');
  expect(read).toHaveBeenCalledTimes(1);
  resolve.mockResolvedValueOnce({ ...artifact, revision: { ...artifact.revision, tenantId: 'other' } });
  await expect(deliverStudioMedia(input)).rejects.toThrow('unavailable');
  expect(read).toHaveBeenCalledTimes(1);
  await expect(deliverStudioMedia(input)).resolves.toEqual({ bytes, contentType: 'image/png' });
});

it('never buffers a large MP4 and cancels its verified stream if delivery is revoked', async () => {
  const oldLarge=process.env.MKETY_STUDIO_LARGE_TRANSFERS_ENABLED,oldVideo=process.env.MKETY_STUDIO_VIDEO_MEDIA_ENABLED;
  process.env.MKETY_STUDIO_LARGE_TRANSFERS_ENABLED='true';process.env.MKETY_STUDIO_VIDEO_MEDIA_ENABLED='true';
  try {
    const scope={product:'studio' as const,tenantId:'tenant',projectId:'project'};
    const artifact={revision:{...scope,artifactId:'artifact',revisionId:'revision'},storage:'azure-blob' as const,
      sha256:'a'.repeat(64),byteLength:96_000_000,contentType:'video/mp4'};
    const cancel=jest.fn();
    const stream=new ReadableStream<Uint8Array>({cancel});
    const content={resolve:jest.fn().mockResolvedValue(artifact),read:jest.fn(),openLargeStudioStream:jest.fn().mockResolvedValue(stream)};
    const authorize=jest.fn().mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error('Revoked'));
    await expect(deliverStudioMedia({scope,artifactId:'artifact',content,authorize,signal:new AbortController().signal})).rejects.toThrow('Revoked');
    expect(content.read).not.toHaveBeenCalled();expect(cancel).toHaveBeenCalled();
  } finally {
    if(oldLarge===undefined)delete process.env.MKETY_STUDIO_LARGE_TRANSFERS_ENABLED;else process.env.MKETY_STUDIO_LARGE_TRANSFERS_ENABLED=oldLarge;
    if(oldVideo===undefined)delete process.env.MKETY_STUDIO_VIDEO_MEDIA_ENABLED;else process.env.MKETY_STUDIO_VIDEO_MEDIA_ENABLED=oldVideo;
  }
});
