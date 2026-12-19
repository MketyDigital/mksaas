import test from "node:test";
import assert from "node:assert/strict";
import { normalizeGrowthDraft, verifyGrowthChannels } from "../src/growth/config.ts";
import { extractGrowthStudioContent } from "../src/growth/studio.ts";

test("growth drafts use separate channels, consent source and native request links",()=>{
 const body={name:"Test",assistantId:"a1",generalChatId:"-100111",vipChatId:"-100222",studioChatId:"-100333",generalInviteUrl:"https://t.me/+exampleLink",consentSource:"Landing page consent record"};
 assert.equal(normalizeGrowthDraft(body).autoApprove,0);
 assert.equal(normalizeGrowthDraft({...body,autoApprove:true}).autoApprove,1);
 for(const patch of [{vipChatId:body.generalChatId},{studioChatId:body.vipChatId},{consentSource:""},{generalInviteUrl:"https://example.com"}])assert.throws(()=>normalizeGrowthDraft({...body,...patch}));
});

test("channel verification requires bot admin rights and private VIP/studio",async()=>{
 const call=async(_token,method,body)=>{
 if(method==="getMe")return {ok:true,result:{id:12,username:"ExampleBot"}};
 if(method==="getChat")return {ok:true,result:{id:body.chat_id,type:"channel"}};
 return {ok:true,result:{status:"administrator",can_invite_users:true}};
 };
 const ids={general:"-100111",vip:"-100222",studio:"-100333"};
 assert.deepEqual(await verifyGrowthChannels("test",ids,call),{botId:"12",username:"ExampleBot"});
 await assert.rejects(()=>verifyGrowthChannels("test",ids,async(t,m,b)=>m==="getChatMember"?{ok:true,result:{status:"administrator",can_invite_users:false}}:call(t,m,b)),/permission/);
 await assert.rejects(()=>verifyGrowthChannels("test",ids,async(t,m,b)=>m==="getChat"&&b.chat_id===ids.vip?{ok:true,result:{id:ids.vip,type:"channel",username:"public"}}:call(t,m,b)),/private_channel/);
});

test("studio extracts Telegram-native file IDs and text without binary processing",()=>{
 assert.deepEqual(extractGrowthStudioContent({caption:"Welcome",video:{file_id:"v",file_unique_id:"u"}}),{kind:"video",text:"Welcome",entities:[],fileId:"v",uniqueId:"u"});
 assert.equal(extractGrowthStudioContent({photo:[{file_id:"small"},{file_id:"large"}]}).fileId,"large");
 assert.equal(extractGrowthStudioContent({text:"Hello",entities:[]}).kind,"text");
 assert.equal(extractGrowthStudioContent({sticker:{file_id:"s"}}),null);
});
