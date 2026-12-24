import test from "node:test";
import assert from "node:assert/strict";
import { normalizeGrowthDraft, verifyGrowthChannels } from "../src/growth/config.ts";
import { extractGrowthStudioContent, readStudioUpload, handleGrowthStudioUpload, ingestGrowthStudioPost, reconcileGrowthStudio } from "../src/growth/studio.ts";
import { DatabaseSync } from "node:sqlite";
import { readFile } from "node:fs/promises";

test("growth drafts use separate channels and native request links without mandatory consent configuration",()=>{
 const body={name:"Test",assistantId:"a1",generalChatId:"-100111",vipChatId:"-100222",studioChatId:"-100333",generalInviteUrl:"https://t.me/+exampleLink",consentSource:"Landing page consent record"};
 assert.equal(normalizeGrowthDraft(body).autoApprove,0);
 assert.equal(normalizeGrowthDraft({...body,consentSource:undefined}).consentSource,"");
 assert.equal(normalizeGrowthDraft({...body,autoApprove:true}).autoApprove,1);
 for(const patch of [{vipChatId:body.generalChatId},{studioChatId:body.vipChatId},{generalInviteUrl:"https://example.com"}])assert.throws(()=>normalizeGrowthDraft({...body,...patch}));
});

test("channel verification requires bot admin rights and private VIP/studio",async()=>{
 const call=async(_token,method,body)=>{
 if(method==="getMe")return {ok:true,result:{id:12,username:"ExampleBot"}};
 if(method==="getChat")return {ok:true,result:{id:body.chat_id,type:"channel"}};
 return {ok:true,result:{status:"administrator",can_invite_users:true,can_post_messages:true}};
 };
 const ids={general:"-100111",vip:"-100222",studio:"-100333"};
 await assert.rejects(()=>verifyGrowthChannels("test",ids,async(t,m,b)=>m==="getChatMember"&&b.chat_id===ids.studio?{ok:true,result:{status:"administrator",can_invite_users:true,can_post_messages:false}}:call(t,m,b)),/studio_post_permission/);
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

test("studio upload accepts native caption or text, rejects unsupported files and oversized captions",async()=>{
 const request=(form)=>new Request("https://example.test/upload",{method:"POST",body:form});
 let form=new FormData();form.set("caption","Video caption");form.set("file",new File([new Uint8Array([1,2,3])],"video.mp4",{type:"video/mp4"}));
 assert.equal((await readStudioUpload(request(form))).kind,"video");
 form.set("caption","x".repeat(1025));await assert.rejects(()=>readStudioUpload(request(form)),/invalid_media/);
 form=new FormData();form.set("file",new File(["x"],"secret.pdf",{type:"application/pdf"}));await assert.rejects(()=>readStudioUpload(request(form)),/invalid_media/);
 form=new FormData();form.set("caption","Hello");assert.equal((await readStudioUpload(request(form))).kind,"text");
});
async function studioFixture(legacy=false){
 const db=new DatabaseSync(":memory:");db.exec(`PRAGMA foreign_keys=ON;
 CREATE TABLE customers(id TEXT PRIMARY KEY,status TEXT); INSERT INTO customers VALUES ('c','active');
 CREATE TABLE assistants(id TEXT PRIMARY KEY,customer_id TEXT,status TEXT); INSERT INTO assistants VALUES ('a','c','active');
 CREATE TABLE users(id TEXT PRIMARY KEY); INSERT INTO users VALUES ('owner');
 CREATE TABLE feature_policy(customer_id TEXT PRIMARY KEY,telegram_enabled INTEGER,updated_at INTEGER); INSERT INTO feature_policy VALUES ('c',1,1);
 CREATE TABLE assistant_channels(customer_id TEXT,assistant_id TEXT,channel TEXT,status TEXT,external_id TEXT); INSERT INTO assistant_channels VALUES ('c','a','telegram','active','123');
 CREATE TABLE human_approval_requests(id TEXT PRIMARY KEY);
 CREATE TABLE audit_events(id TEXT PRIMARY KEY,actor_type TEXT,actor_id TEXT,customer_id TEXT,action TEXT,target_type TEXT,target_id TEXT,created_at INTEGER);
 `);
 for(const name of ["0060_growth_campaigns.sql","0061_growth_entitlement.sql","0062_growth_campaign_settings.sql"])db.exec(await readFile(new URL("../migrations/"+name,import.meta.url),"utf8"));
 db.exec("ALTER TABLE growth_content ADD COLUMN source_bot_id TEXT;");
 db.exec("UPDATE feature_policy SET growth_campaigns_enabled=1; INSERT INTO growth_assistant_policies(assistant_id,customer_id,enabled,updated_at) VALUES ('a','c',1,1); INSERT INTO growth_campaigns(id,customer_id,assistant_id,name,status,general_chat_id,vip_chat_id,studio_chat_id,created_at,updated_at) VALUES ('g','c','a','Test','active','-1001','-1002','-1003',1,1); INSERT INTO growth_campaign_settings(campaign_id,customer_id,assistant_id,verified_bot_id,verified_bot_username,verified_at,updated_at) VALUES ('g','c','a','123','TestBot',1,1)");
 if(legacy)db.exec(`INSERT INTO growth_content(id,customer_id,assistant_id,campaign_id,source_chat_id,source_message_id,revision,kind,text,created_at) VALUES ('old','c','a','g','-1003','42',100,'text','Old caption',1),('current','c','a','g','-1003','42',101,'text','Latest caption',2),('manual','c','a','g',NULL,NULL,1,'text','Manual content',3);
 UPDATE growth_campaign_settings SET welcome_content_id='old' WHERE campaign_id='g';`);
 db.exec(await readFile(new URL("../migrations/0081_growth_studio_sync.sql",import.meta.url),"utf8"));
 function stmt(sql,args=[]){return {bind(...v){return stmt(sql,v)},async first(){return db.prepare(sql).get(...args)??null},async all(){return {results:db.prepare(sql).all(...args)}},async run(){return {meta:{changes:Number(db.prepare(sql).run(...args).changes)}}}}}
 const adapter={prepare:stmt,async batch(stmts){db.exec("BEGIN");try{const out=[];for(const s of stmts)out.push(await s.run());db.exec("COMMIT");return out}catch(e){db.exec("ROLLBACK");throw e}}};
 return {db,adapter};
}

test("studio upload posts only to verified private studio and deduplicates original webhook",async()=>{
 const {db,adapter}=await studioFixture();
 const session={customerId:"c",userId:"owner",role:"owner"},row={id:"g",customer_id:"c",assistant_id:"a",studio_chat_id:"-1003",verified_bot_id:"123",verified_at:1,status:"active"};
 const request=()=>{const form=new FormData();form.set("caption","Test caption");form.set("file",new File(["x"],"test.jpg",{type:"image/jpeg"}));return new Request("https://example.test/upload",{method:"POST",body:form})};
 const message={chat:{id:-1003,type:"channel"},message_id:42,caption:"Test caption",photo:[{file_id:"reusable",file_unique_id:"unique"}]},calls=[];
 let permission=false;
 const deps={getToken:async()=>"token",read:async(_t,m)=>m==="getMe"?{ok:true,result:{id:123}}:m==="getChat"?{ok:true,result:{id:-1003,type:"channel"}}:{ok:true,result:{status:"administrator",can_post_messages:permission}},upload:async(_t,m,form)=>{calls.push([m,form.get("chat_id"),form.get("caption")]);return {ok:true,result:message}}};
 assert.equal((await handleGrowthStudioUpload(request(),adapter,session,row,deps)).status,409);assert.equal(calls.length,0);
 permission=true;
 assert.equal((await handleGrowthStudioUpload(request(),adapter,session,row,deps)).status,201);
 assert.deepEqual(calls,[["sendPhoto","-1003","Test caption"]]);
 await ingestGrowthStudioPost(adapter,"c","a",{update_id:100,channel_post:message});
 assert.equal(db.prepare("SELECT COUNT(*) n FROM growth_content").get().n,1);
 assert.equal(db.prepare("SELECT telegram_file_id FROM growth_content").get().telegram_file_id,"reusable");
 await ingestGrowthStudioPost(adapter,"c","a",{update_id:101,edited_channel_post:{...message,caption:"New caption"}});
 assert.equal(db.prepare("SELECT COUNT(*) n FROM growth_content").get().n,1);
 assert.equal(db.prepare("SELECT text FROM growth_content").get().text,"New caption");
 db.close();
});

const studioChat={id:-1003,type:"channel"};
const studioPost=(id,text,date=100)=>({chat:studioChat,message_id:id,text,date});
const DAY=86400,HOUR=3600;
test("historical revisions keep their referenced IDs, share the latest payload and only one is current",async()=>{
 const {db,adapter}=await studioFixture(true);
 const rows=()=>db.prepare("SELECT id,text,studio_is_current FROM growth_content ORDER BY id").all().map(x=>({...x}));
 assert.deepEqual(rows(),[{id:"current",text:"Latest caption",studio_is_current:1},{id:"manual",text:"Manual content",studio_is_current:1},{id:"old",text:"Latest caption",studio_is_current:0}]);
 assert.equal(db.prepare("SELECT welcome_content_id FROM growth_campaign_settings").get().welcome_content_id,"old");
 await ingestGrowthStudioPost(adapter,"c","a",{update_id:102,edited_channel_post:{...studioPost(42,"Updated",110),edit_date:120}});
 await ingestGrowthStudioPost(adapter,"c","a",{update_id:103,edited_channel_post:{...studioPost(42,"Stale event",110),edit_date:119}});
 await ingestGrowthStudioPost(adapter,"c","a",{update_id:104,channel_post:studioPost(42,"Replay original")});
 await ingestGrowthStudioPost(adapter,"c","a",{update_id:5,edited_channel_post:{...studioPost(42,"Newer edit after update-id reset"),edit_date:121}});
 assert.equal(db.prepare("SELECT COUNT(*) n FROM growth_content").get().n,3);
 assert.deepEqual(db.prepare("SELECT DISTINCT text FROM growth_content WHERE source_message_id='42'").all().map(x=>x.text),["Newer edit after update-id reset"]);
 assert.equal(db.prepare("SELECT text FROM growth_content WHERE id='manual'").get().text,"Manual content");
 assert.equal(await ingestGrowthStudioPost(adapter,"c","a",{update_id:105,channel_post:studioPost(70,"[Mkety Assist Studio check 42]")}),false);
 db.close();
});
function mockStudioRead({missing=new Set(),unknown=new Set(),permission=true,linked=false,cleanupFails=false}={}){
 const calls=[];
 let serial=1000;
 const read=async(_t,method,body)=>{
  calls.push({method,body});
  if(method==="getMe")return {ok:true,result:{id:123}};
  if(method==="getChat")return {ok:true,result:{...studioChat,...(linked?{linked_chat_id:-1004}:{})}};
  if(method==="getChatMember")return {ok:true,result:{status:"administrator",can_post_messages:true,can_delete_messages:permission}};
  if(method==="sendMessage"){
   const id=body.reply_parameters.message_id;
   assert.equal(body.chat_id,"-1003");assert.equal(body.disable_notification,true);
   assert.equal(body.reply_parameters.allow_sending_without_reply,false);
   if(unknown.has(id))return {ok:false,transportUnknown:true};
   if(missing.has(id))return {ok:false,error_code:400,description:"Bad Request: message to be replied not found"};
   return {ok:true,result:{chat:studioChat,message_id:++serial,text:body.text,reply_to_message:{...studioPost(id,"Current text "+id),edit_date:200}}};
  }
  if(method==="deleteMessage"){
   assert.equal(body.chat_id,"-1003");assert.ok(body.message_id>1000);
   return cleanupFails?{ok:false,transportUnknown:true}:{ok:true,result:true};
  }
  throw Error("unexpected method "+method);
 };
 return {read,calls};
}
test("reconciliation is bounded, confirms missing twice, archives all aliases, and leaves original posts alone",async()=>{
 const {db,adapter}=await studioFixture(true);
 for(let id=43;id<=49;id++)await ingestGrowthStudioPost(adapter,"c","a",{update_id:id+100,channel_post:studioPost(id,"Imported "+id)});
 const now=20*DAY;
 db.exec("UPDATE growth_content SET studio_next_check_at=0 WHERE source_chat_id IS NOT NULL");
 // Give the first valid source priority so the missing result has a same-scope positive anchor.
 db.exec("UPDATE growth_content SET created_at=100000000000 WHERE source_message_id='43'; UPDATE growth_content SET created_at=99999999999 WHERE source_message_id='42'");
 const {read,calls}=mockStudioRead({missing:new Set([42])});
 await reconcileGrowthStudio(adapter,{getToken:async()=>"fixture",read,now:()=>now});
 const first=()=>db.prepare("SELECT studio_missing_count,studio_archived_at FROM growth_content WHERE id='old'").get();
 assert.equal(first().studio_missing_count,1);assert.equal(first().studio_archived_at,null);
 assert.equal(calls.filter(x=>x.method==="sendMessage").length,4);
 assert.equal(calls.filter(x=>x.method==="getMe").length,1);
 assert.equal(calls.filter(x=>x.method==="deleteMessage").length,3);
 assert.equal(db.prepare("SELECT text FROM growth_content WHERE source_message_id='43'").get().text,"Current text 43");
 db.prepare("UPDATE growth_content SET studio_next_check_at=? WHERE source_message_id<>'42'").run(now+10*DAY);
 await reconcileGrowthStudio(adapter,{getToken:async()=>"fixture",read,now:()=>now+6*HOUR});
 assert.equal(first().studio_missing_count,2);assert.equal(first().studio_archived_at,now+6*HOUR);
 assert.equal(db.prepare("SELECT COUNT(*) n FROM growth_content WHERE source_message_id='42' AND studio_archived_at IS NOT NULL").get().n,2);
 assert.equal(db.prepare("SELECT welcome_content_id FROM growth_campaign_settings").get().welcome_content_id,"old");
 assert.equal(db.prepare("SELECT COUNT(*) n FROM growth_content").get().n,10);
 assert.equal(db.prepare("SELECT status FROM growth_campaigns").get().status,"active");
 db.close();
});
test("reconciliation does not archive without proof, under uncertain transport, or without safe Studio permissions",async()=>{
 for(const scenario of ["missing","unknown","permission","linked"]){
  const {db,adapter}=await studioFixture(true);
  const {read,calls}=mockStudioRead({missing:scenario==="missing"?new Set([42]):new Set(),unknown:scenario==="unknown"?new Set([42]):new Set(),permission:scenario!=="permission",linked:scenario==="linked"});
  for(const at of [20*DAY,22*DAY])await reconcileGrowthStudio(adapter,{getToken:async()=>"fixture",read,now:()=>at});
  assert.equal(db.prepare("SELECT COUNT(*) n FROM growth_content WHERE studio_archived_at IS NOT NULL").get().n,0);
  assert.equal(db.prepare("SELECT MAX(studio_missing_count) n FROM growth_content").get().n,0);
  if(scenario==="permission"||scenario==="linked")assert.equal(calls.filter(x=>x.method==="sendMessage").length,0);
  db.close();
 }
});
test("a failed marker cleanup persists its exact ID and a later tick cleans it without sending another",async()=>{
 const {db,adapter}=await studioFixture(true);
 const first=mockStudioRead({cleanupFails:true}),at=20*DAY;
 await reconcileGrowthStudio(adapter,{getToken:async()=>"fixture",read:first.read,now:()=>at});
 assert.equal(db.prepare("SELECT studio_probe_message_id FROM growth_content WHERE id='current'").get().studio_probe_message_id,1001);
 const second=mockStudioRead();
 await reconcileGrowthStudio(adapter,{getToken:async()=>"fixture",read:second.read,now:()=>at+DAY});
 assert.equal(second.calls.filter(x=>x.method==="sendMessage").length,0);
 assert.equal(second.calls.find(x=>x.method==="deleteMessage").body.message_id,1001);
 assert.equal(db.prepare("SELECT studio_probe_message_id FROM growth_content WHERE id='current'").get().studio_probe_message_id,null);
 db.close();
});
