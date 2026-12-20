import { workspaceGithubWriteInput } from './workspace-github';

const input={operationKey:'11111111-1111-4111-8111-111111111111',connectionId:'22222222-2222-4222-8222-222222222222',base:'a'.repeat(40),title:'Reviewed patch',createPullRequest:true,confirmed:true,changes:[{path:'src/example.ts',expectedBlob:'b'.repeat(40),content:'export const x = 1;'}]};
it('requires explicit confirmation and rejects workflows, duplicate paths and invalid base revisions',()=>{
  expect(workspaceGithubWriteInput.safeParse(input).success).toBe(true);
  expect(workspaceGithubWriteInput.safeParse({...input,confirmed:false}).success).toBe(false);
  expect(workspaceGithubWriteInput.safeParse({...input,base:'main'}).success).toBe(false);
  for(const path of ['.github/workflows/test.yml','../x.ts','package.json','src/.env.ts','src/link/../a.ts'])expect(workspaceGithubWriteInput.safeParse({...input,changes:[{...input.changes[0],path}]}).success).toBe(false);
  expect(workspaceGithubWriteInput.safeParse({...input,changes:[input.changes[0],input.changes[0]]}).success).toBe(false);
});
