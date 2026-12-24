import test from "node:test";
import assert from "node:assert/strict";
import { normalizeGrowthDraft, verifyGrowthChannels } from "../src/growth/config.ts";
import { extractGrowthStudioContent, readStudioUpload, handleGrowthStudioUpload, ingestGrowthStudioPost } from "../src/growth/studio.ts";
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
test("studio upload posts only to verified private studio and deduplicates original webhook",async()=>{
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
 db.exec(await readFile(new URL("../migrations/0081_growth_studio_sync.sql",import.meta.url),"utf8"));
 db.exec("UPDATE feature_policy SET growth_campaigns_enabled=1; INSERT INTO growth_assistant_policies(assistant_id,customer_id,enabled,updated_at) VALUES ('a','c',1,1); INSERT INTO growth_campaigns(id,customer_id,assistant_id,name,status,general_chat_id,vip_chat_id,studio_chat_id,created_at,updated_at) VALUES ('g','c','a','Test','active','-1001','-1002','-1003',1,1); INSERT INTO growth_campaign_settings(campaign_id,customer_id,assistant_id,verified_bot_id,verified_bot_username,verified_at,updated_at) VALUES ('g','c','a','123','TestBot',1,1)");
 function stmt(sql,args=[]){return {bind(...v){return stmt(sql,v)},async first(){return db.prepare(sql).get(...args)??null},async all(){return {results:db.prepare(sql).all(...args)}},async run(){return {meta:{changes:Number(db.prepare(sql).run(...args).changes)}}}}}
 const adapter={prepare:stmt,async batch(stmts){db.exec("BEGIN");try{const out=[];for(const s of stmts)out.push(await s.run());db.exec("COMMIT");return out}catch(e){db.exec("ROLLBACK");throw e}}};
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
