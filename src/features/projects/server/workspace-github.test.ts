import { workspaceGithubReadInput } from './workspace-github';

it('restricts GitHub reads to immutable commit identifiers and safe paths',()=>{
  expect(workspaceGithubReadInput.safeParse({action:'file',commit:'a'.repeat(40),path:'src/example.ts'}).success).toBe(true);
  for(const path of ['../secret','/etc/passwd','a/../b','a\\b']) expect(workspaceGithubReadInput.safeParse({action:'file',commit:'a'.repeat(40),path}).success).toBe(false);
  expect(workspaceGithubReadInput.safeParse({action:'file',commit:'main',path:'README.md'}).success).toBe(false);
  expect(workspaceGithubReadInput.safeParse({action:'push'}).success).toBe(false);
});
