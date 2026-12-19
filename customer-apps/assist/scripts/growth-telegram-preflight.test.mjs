import test from "node:test";
import assert from "node:assert/strict";
import {preflightGrowthTelegram} from "./growth-telegram-preflight.mjs";
const env={GROWTH_DISPOSABLE_CONFIRMED:"yes",GROWTH_TEST_BOT_TOKEN:"123:disposable-test",GROWTH_TEST_BOT_ID:"123",GROWTH_TEST_GENERAL_CHAT:"-1001",GROWTH_TEST_VIP_CHAT:"-1002",GROWTH_TEST_STUDIO_CHAT:"-1003",GROWTH_TEST_WEBHOOK_URL:"https://growth-test.example.org/api/telegram/sandbox"};
const updates=["message","callback_query","chat_join_request","chat_member","my_chat_member","channel_post","edited_channel_post"];
test("disposable preflight performs reads only and does not equate permission checks with live acceptance",async()=>{
 const calls=[];
 const result=await preflightGrowthTelegram({...env,GROWTH_REQUIRE_WEBHOOK:"1"},async(_token,method,body)=>{
  calls.push(method);
  if(method==="getMe")return {id:123,is_bot:true};
  if(method==="getWebhookInfo")return {url:env.GROWTH_TEST_WEBHOOK_URL,allowed_updates:updates};
  if(method==="getChat")return {id:Number(body.chat_id),type:"channel"};
  if(method==="getChatMember")return {status:"administrator",can_invite_users:true};
  throw Error("unexpected method");
 });
 assert.equal(result.ok,true);assert.equal(result.liveJoinAndSendTested,false);
 assert.deepEqual(calls,["getMe","getWebhookInfo","getChat","getChatMember","getChat","getChatMember","getChat","getChatMember"]);
 assert.ok(!JSON.stringify(result).includes(env.GROWTH_TEST_BOT_TOKEN));
});
test("preflight refuses production hostname, missing attestation and reused bot",async()=>{
 for(const overrides of [{GROWTH_TEST_WEBHOOK_URL:"https://starpips.assist.mkety.app/api/telegram/sandbox"},{GROWTH_DISPOSABLE_CONFIRMED:"no"},{GROWTH_TEST_BOT_ID:"999"},{GROWTH_TEST_VIP_CHAT:"-1001"}]){
  let calls=0;await assert.rejects(()=>preflightGrowthTelegram({...env,...overrides},async()=>{calls++;return {}}));assert.equal(calls,0);
 }
 const calls=[];await assert.rejects(()=>preflightGrowthTelegram(env,async(_t,m)=>{calls.push(m);return m==="getMe"?{id:123,is_bot:true}:{url:"https://unexpected.example.org/api/telegram/other"}}),/unexpected_webhook/);
 assert.deepEqual(calls,["getMe","getWebhookInfo"]);
});
test("missing Telegram permission or webhook capability fails the preflight",async()=>{
 const result=await preflightGrowthTelegram({...env,GROWTH_REQUIRE_WEBHOOK:"1"},async(_t,m,b)=>m==="getMe"?{id:123,is_bot:true}:m==="getWebhookInfo"?{url:env.GROWTH_TEST_WEBHOOK_URL,allowed_updates:["message"]}:m==="getChat"?{id:Number(b.chat_id),type:"channel"}:{status:"administrator",can_invite_users:false});
 assert.equal(result.ok,false);assert.equal(result.checks.find(c=>c.name==="vip_private_admin_permissions").ok,false);
 assert.equal(result.checks.find(c=>c.name==="growth_webhook_updates").ok,false);
});
