import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { growthActionMarkup } from "../src/growth/telegram.ts";
import { isGrowthOptOut } from "../src/growth/actions.ts";

test("explicit marketing opt-out and direct admin links do not simulate activation",()=>{
 for(const text of ["/stop","unsubscribe","Stop promotions","stop follow-ups"])assert.equal(isGrowthOptOut(text),true);
 assert.equal(isGrowthOptOut("Can you explain the promotions?"),false);
 const action={key:"admin",label:"Chat with admin",url:"https://t.me/m/Business123"};
 assert.equal(growthActionMarkup("callback","ExampleBot",[action]).inline_keyboard[0][0].url,action.url);
 assert.equal(growthActionMarkup("deep_link","ExampleBot",[action]).inline_keyboard[0][0].url,action.url);
 assert.deepEqual(growthActionMarkup("reply","ExampleBot",[action]).keyboard,[[{text:action.label}]]);
});
test("runtime preserves existing callback and recovery routing and separates business messages",async()=>{
 const runtime=await readFile(new URL("../src/runtime.ts",import.meta.url),"utf8");
 assert.match(runtime,/growthCallbackAction\(String\(update\.callback_query\.data/);
 assert.match(runtime,/processHumanApprovalTelegramCallback\(env, assistantId, update\.callback_query\)/);
 assert.match(runtime,/messageText\.startsWith\("\/start link_"\)/);
 assert.match(runtime,/!businessConnectionId && update\.message === message/);
 const actions=await readFile(new URL("../src/growth/actions.ts",import.meta.url),"utf8");
 assert.match(actions,/await answer\(\{url:growthStartLink/);
 assert.match(actions,/INSERT OR IGNORE INTO growth_action_events/);
});
