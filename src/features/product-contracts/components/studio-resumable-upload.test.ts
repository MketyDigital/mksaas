/** @jest-environment node */
import { persistentStudioUpload, uploadStudioResumable } from './studio-resumable-upload';

it('persists only a scoped retry key/cursor and reselects identical file bytes after reload',async()=>{
  const stored=new Map<string,string>();
  const storage={getItem:(key:string)=>stored.get(key)??null,setItem:(key:string,value:string)=>{stored.set(key,value);},
    removeItem:(key:string)=>{stored.delete(key);}};
  const file=new File([new Uint8Array(2_000_001)],'fixture.png',{type:'image/png'});
  const scope='a'.repeat(64),project=crypto.randomUUID();
  const first=await persistentStudioUpload(file,scope,project,storage,1000);
  first.progress.nextBlock=1;first.save();
  const resumed=await persistentStudioUpload(file,scope,project,storage,2000);
  expect(resumed.key).toBe(first.key);
  expect(resumed.progress.nextBlock).toBe(1);
  expect((await persistentStudioUpload(file,'b'.repeat(64),project,storage,2000)).key).not.toBe(first.key);
  const fetcher=jest.fn<Promise<Response>,Parameters<typeof fetch>>()
    .mockResolvedValueOnce(Response.json({status:'block-accepted',index:1}))
    .mockResolvedValueOnce(Response.json({status:'awaiting-rights-review',artifactId:crypto.randomUUID()}));
  await uploadStudioResumable(file,{'x-studio-upload-key':resumed.key},resumed.progress,()=>resumed.save(),fetcher);
  expect(fetcher.mock.calls.map(([,init])=>new Headers(init?.headers).get('x-studio-upload-step'))).toEqual(['1','commit']);
  expect((await persistentStudioUpload(file,scope,project,storage,1000+24*60*60*1000+1)).key).not.toBe(first.key);
  resumed.clear();
  expect((await persistentStudioUpload(file,scope,project,storage,3000)).key).not.toBe(first.key);
});
