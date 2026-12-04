import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
const source=readFileSync(new URL("../src/ui.ts",import.meta.url),"utf8");
const script=source.slice(source.indexOf("const portalSectionReads="),source.indexOf("function render(){"));
function fixture(section="dashboard"){
 const calls=[],state={section},renders=[];
 const context=vm.createContext({state,api:async path=>{calls.push(path);return {};},render:()=>renders.push(state.section),Promise});
 vm.runInContext(script,context);
 return {calls,state,renders,context};
}
test("dashboard and other sections fetch only their actual datasets",async()=>{
 const {calls,state,context,renders}=fixture();
 await vm.runInContext("refresh()",context);
 assert.deepEqual(calls,["/api/assistants","/api/usage","/api/conversations","/api/handoffs","/api/me"]);
 calls.length=0;state.section="reminders";await vm.runInContext("refresh()",context);
 assert.deepEqual(calls,["/api/reminders","/api/conversations"]);
 calls.length=0;state.section="human-operations";await vm.runInContext("refresh()",context);
 assert.deepEqual(calls,["/api/assistants","/api/conversations","/api/human-approvals","/api/human-operations","/api/human-ops-destinations"]);
 calls.length=0;state.section="team";await vm.runInContext("refresh()",context);
 assert.deepEqual(calls,[]);assert.equal(renders.at(-1),"team");
});
test("stale portal reads cannot overwrite state or render after navigation",async()=>{
 const {state,context,renders}=fixture("knowledge");
 let release;
 context.api=()=>new Promise(resolve=>{release=resolve;});
 const pending=vm.runInContext("refresh()",context);
 state.section="usage";context.api=async()=>({creditsAvailable:50});
 await vm.runInContext("refresh()",context);
 release({collections:[{id:"stale"}]});assert.equal(await pending,false);
 assert.equal(state.knowledge,undefined);assert.equal(state.usage.creditsAvailable,50);assert.deepEqual(renders,["usage"]);
});
test("follow-up conversation navigation waits for the conversation view; dashboard editor loads knowledge on demand",()=>{
 assert.match(source,/if\(await go\('conversations'\)\)await loadMessages/);
 assert.match(source,/state\.section==='assistants'\?Promise\.resolve\(null\):api\('\/api\/knowledge'\)/);
});
