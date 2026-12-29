/** @jest-environment node */
import { createHash } from 'node:crypto';
import { createAzureBlobArtifactContent } from './azure-blob-artifact-content';

it('verifies the complete large object before requesting the same strong ETag',async()=>{
  const length=24_000_001;
  const block=new Uint8Array(1_000_000);
  const hash=createHash('sha256');
  for(let offset=0;offset<length;offset+=block.length)hash.update(block.subarray(0,Math.min(block.length,length-offset)));
  const expected={byteLength:length,sha256:hash.digest('hex')};
  const response=(etag:string)=>{
    let offset=0;
    return new Response(new ReadableStream<Uint8Array>({pull(controller){
      if(offset===length){controller.close();return;}
      const bytes=block.subarray(0,Math.min(block.length,length-offset));offset+=bytes.length;controller.enqueue(bytes);
    }}),{headers:{etag,'content-length':String(length)}});
  };
  const fetcher=jest.fn<Promise<Response>,Parameters<typeof fetch>>().mockResolvedValueOnce(response('"version-a"')).mockResolvedValueOnce(response('"version-b"'));
  const store=createAzureBlobArtifactContent({account:'fixture',container:'media',getStorageToken:async()=> 'token',fetcher});
  const key='private/v1/studio/tenant/project/artifact/revision';
  await expect(store.openVerifiedStream!(key,expected,new AbortController().signal)).rejects.toThrow('revision changed');
  expect(fetcher.mock.calls[1][1]).toMatchObject({headers:{'If-Match':'"version-a"'}});
});
