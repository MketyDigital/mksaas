import { matchesWorkspacePackageHostRules, workspacePackageHostRules } from './workspace-package-egress';
import { assertLockedPythonRequirements, assertRegistryPackageLock } from './workspace-package-lock';

it('accepts exact registry-only policy, not additional destinations or transforms',()=>{
  const rules=workspacePackageHostRules(true);
  expect(matchesWorkspacePackageHostRules(rules,true)).toBe(true);
  expect(matchesWorkspacePackageHostRules(rules,false)).toBe(false);
  expect(matchesWorkspacePackageHostRules([...rules,{pattern:'*',action:'Allow'}],true)).toBe(false);
  expect(matchesWorkspacePackageHostRules(rules.map(r=>({...r,headers:{}})),true)).toBe(false);
});
it('requires lockfile integrity and hashed wheel pins',()=>{
  const pkg={resolved:'https://registry.npmjs.org/example/-/example-1.tgz',integrity:'sha512-'+'A'.repeat(86)+'=='};
  expect(()=>assertRegistryPackageLock({lockfileVersion:3,packages:{'':{},'node_modules/example':pkg}})).not.toThrow();
  expect(()=>assertRegistryPackageLock({lockfileVersion:3,packages:{'':{},'node_modules/example':{...pkg,resolved:'https://evil.example/a.tgz'}}})).toThrow();
  expect(()=>assertLockedPythonRequirements('demo==1.0 --hash=sha256:'+'a'.repeat(64))).not.toThrow();
  expect(()=>assertLockedPythonRequirements('--extra-index-url https://evil.example')).toThrow();
});
