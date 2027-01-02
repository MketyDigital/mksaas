import { handleGrowthSubscription, withdrawGrowthConsent, observeGrowthPrivateMessage } from "../src/growth/actions.ts";
import { handleGrowthActivationApi } from "../src/growth/activation.ts";
import { handleGrowthCampaignStart, campaignStartUrl } from "../src/growth/bot-first.ts";
import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { DatabaseSync } from "node:sqlite";
import { ingestGrowthJoin, growthTelegramOutcome, telegramMembership, recoverGrowthJoins, externalConsentForJoin } from "../src/growth/acquisition.ts";

async function fixture(){
 const db=new DatabaseSync(":memory:");
 db.exec(`PRAGMA foreign_keys=ON;
 CREATE TABLE customers(id TEXT PRIMARY KEY,status TEXT,automation_paused INTEGER); INSERT INTO customers VALUES ('c','active',0);
 CREATE TABLE assistants(id TEXT PRIMARY KEY,customer_id TEXT,status TEXT,automation_paused INTEGER); INSERT INTO assistants VALUES ('a','c','active',0);
 CREATE TABLE users(id TEXT PRIMARY KEY); INSERT INTO users VALUES ('owner');
 CREATE TABLE audit_events(id TEXT PRIMARY KEY,actor_type TEXT,actor_id TEXT,customer_id TEXT,action TEXT,target_type TEXT,target_id TEXT,created_at INTEGER);
 CREATE TABLE human_operations_settings(customer_id TEXT,assistant_id TEXT,approvals_enabled INTEGER,allowed_kinds_json TEXT);
 CREATE TABLE feature_policy(customer_id TEXT PRIMARY KEY,telegram_enabled INTEGER,updated_at INTEGER); INSERT INTO feature_policy VALUES ('c',1,1);
 CREATE TABLE assistant_channels(customer_id TEXT,assistant_id TEXT,channel TEXT,status TEXT,external_id TEXT); INSERT INTO assistant_channels VALUES ('c','a','telegram','active','123');
 CREATE TABLE human_approval_requests(id TEXT PRIMARY KEY,customer_id TEXT,assistant_id TEXT,conversation_id TEXT,requested_by TEXT,kind TEXT,evidence_message_ids_json TEXT,status TEXT,decided_by_user_id TEXT,decided_at INTEGER,expires_at INTEGER);
 CREATE TABLE conversations(id TEXT PRIMARY KEY,customer_id TEXT,assistant_id TEXT,channel TEXT,external_conversation_id TEXT,business_connection_id TEXT);
 CREATE TABLE human_approval_audit(id TEXT PRIMARY KEY,customer_id TEXT,assistant_id TEXT,approval_id TEXT,actor_user_id TEXT,action TEXT,created_at INTEGER);`);
 for(const name of ["0060_growth_campaigns.sql","0061_growth_entitlement.sql","0062_growth_campaign_settings.sql","0063_growth_acquisition.sql","0064_growth_actions.sql","0065_growth_transport_safety.sql","0066_growth_delivery.sql","0067_growth_vip_applications.sql","0068_growth_vip_review.sql","0069_growth_vip_access.sql","0070_growth_activation_safety.sql","0071_growth_bot_first.sql","0072_growth_activation.sql","0073_growth_audience_indexes.sql","0074_growth_schedule_actions.sql","0075_growth_evidence_purge.sql","0076_growth_delivery_fairness.sql","0077_growth_evidence_retention.sql","0079_growth_configuration_integrity.sql","0081_growth_studio_sync.sql","0091_growth_vip_customer_messages.sql","0092_growth_content_action_reuse.sql"])db.exec(await readFile(new URL("../migrations/"+name,import.meta.url),"utf8"));
 db.exec(`UPDATE feature_policy SET growth_campaigns_enabled=1;
 INSERT INTO growth_assistant_policies(assistant_id,customer_id,enabled,updated_at) VALUES ('a','c',1,1);
 INSERT INTO growth_campaigns(id,customer_id,assistant_id,name,status,general_chat_id,vip_chat_id,auto_approve,created_at,updated_at) VALUES ('g','c','a','Test','active','-100111','-100222',1,1,1);
 INSERT INTO growth_content(id,customer_id,assistant_id,campaign_id,kind,text,created_at) VALUES ('content','c','a','g','text','Welcome',1);
 INSERT INTO growth_campaign_settings(campaign_id,customer_id,assistant_id,verified_bot_id,verified_bot_username,verified_at,welcome_content_id,updated_at) VALUES ('g','c','a','123','ExampleBot',1,'content',1);`);
 function stmt(sql,args=[]){return {bind(...values){return stmt(sql,values)},async first(){return db.prepare(sql).get(...args)??null},async all(){return {results:db.prepare(sql).all(...args)}},async run(){return {meta:{changes:Number(db.prepare(sql).run(...args).changes)}}}}}
 const adapter={prepare:stmt,async batch(stmts){db.exec("BEGIN");try{const out=[];for(const stmt of stmts)out.push(await stmt.run());db.exec("COMMIT");return out}catch(e){db.exec("ROLLBACK");throw e}}};
 return {db,adapter};
}
const event=(chat=-100111,date=1000)=>({update_id:50,chat_join_request:{chat:{id:chat,type:"channel"},from:{id:456,first_name:"Test"},user_chat_id:999,date}});
test("join sends before approval, uses temporary chat only, and ignores duplicate/VIP events",async()=>{
 const {db,adapter}=await fixture(),calls=[];
 const deps={now:()=>1001,getToken:async()=>"token",call:async(_token,method,body)=>{calls.push([method,body]);return {ok:true,result:method==="sendMessage"?{message_id:5}:true}}};
 assert.equal(await ingestGrowthJoin(adapter,"c","a",event(),deps),true);
 assert.equal(await ingestGrowthJoin(adapter,"c","a",event(),deps),true);
 assert.equal(await ingestGrowthJoin(adapter,"c","a",{...event(-100222),update_id:51},deps),false);
 assert.deepEqual(calls.map(c=>c[0]),["sendMessage","approveChatJoinRequest"]);
 assert.equal(calls[0][1].chat_id,"999");
 assert.equal(calls[1][1].user_id,"456");
 const contact=db.prepare("SELECT * FROM growth_contacts").get();
 assert.equal(contact.general_membership,"joined");
 assert.equal(contact.private_chat_id,null);
 assert.equal(contact.reachability,"temporary");
 assert.equal(contact.consent_state,"unknown");
 assert.equal(db.prepare("SELECT approval_status FROM growth_join_requests").get().approval_status,"approved");
 db.close();
});
test("ambiguous welcome is never repeated; expired welcome still permits approval",async()=>{
 for(const date of [1000,600]){
 const {db,adapter}=await fixture(),calls=[];
 const deps={now:()=>1001,getToken:async()=>"token",call:async(_token,method)=>{calls.push(method);return method==="sendMessage"?{ok:false,transportUnknown:true}:{ok:true,result:true}}};
 await ingestGrowthJoin(adapter,"c","a",event(-100111,date),deps);
 await recoverGrowthJoins(adapter,deps);
 assert.deepEqual(calls,date===1000?["sendMessage","approveChatJoinRequest"]:["approveChatJoinRequest"]);
 assert.equal(db.prepare("SELECT welcome_status FROM growth_join_requests").get().welcome_status,date===1000?"unknown":"expired");
 db.close();
 }
});
test("disabled entitlement has no join side effects and outcomes distinguish ambiguous from rate limit",async()=>{
 const {db,adapter}=await fixture();db.exec("UPDATE feature_policy SET growth_campaigns_enabled=0");
 assert.equal(await ingestGrowthJoin(adapter,"c","a",event(),{now:()=>1001,getToken:async()=>{throw new Error("must not get token")}}),false);
 assert.equal(db.prepare("SELECT COUNT(*) n FROM growth_contacts").get().n,0);
 assert.equal(growthTelegramOutcome({ok:false,error_code:429}),"retry");
 assert.equal(growthTelegramOutcome({ok:false,error_code:502}),"unknown");
 assert.equal(growthTelegramOutcome({ok:false,error_code:400}),"failed");
 assert.equal(telegramMembership({status:"restricted",is_member:true}),"joined");
 assert.equal(telegramMembership({status:"kicked"}),"left");
 db.close();
});

test("bot replacement disables growth and clears old private access",async()=>{
 const {db,adapter}=await fixture();
 await ingestGrowthJoin(adapter,"c","a",event(),{now:()=>1001,getToken:async()=>"token",call:async(_t,m)=>({ok:true,result:m==="sendMessage"?{message_id:5}:true})});
 db.exec("UPDATE growth_contacts SET private_chat_id='456',reachability='eligible',consent_state='granted'");
 db.exec("UPDATE assistant_channels SET external_id='999' WHERE assistant_id='a'");
 assert.equal(db.prepare("SELECT enabled FROM growth_assistant_policies").get().enabled,0);
 assert.equal(db.prepare("SELECT status FROM growth_campaigns").get().status,"paused");
 assert.equal(db.prepare("SELECT verified_at FROM growth_campaign_settings").get().verified_at,null);
 const contact=db.prepare("SELECT reachability,private_chat_id,consent_state FROM growth_contacts").get();
 assert.equal(contact.reachability,"unknown");assert.equal(contact.private_chat_id,null);assert.equal(contact.consent_state,"granted");
 db.close();
});

test("external consent requires owner attestation and exact bot-managed invite; never overrides withdrawal",async()=>{
 const {db,adapter}=await fixture();
 db.exec("UPDATE growth_campaigns SET general_invite_url='https://t.me/+dedicated',consent_source='Recorded upstream opt-in'; UPDATE growth_campaign_settings SET general_link_bot_id='123',general_link_verified_at=1,external_consent_enabled=1,consent_attested_at=1");
 const evt=event();evt.chat_join_request.invite_link={creator:{id:123},creates_join_request:true,invite_link:"https://t.me/+dedicated"};
 const deps={now:()=>1001,getToken:async()=>"token",call:async(_t,m)=>({ok:true,result:m==="sendMessage"?{message_id:5}:true})};
 await ingestGrowthJoin(adapter,"c","a",evt,deps);
 assert.equal(db.prepare("SELECT consent_state FROM growth_contacts").get().consent_state,"granted");
 db.exec("UPDATE growth_contacts SET consent_state='withdrawn'");
 await ingestGrowthJoin(adapter,"c","a",{...evt,update_id:51},deps);
 assert.equal(db.prepare("SELECT consent_state FROM growth_contacts").get().consent_state,"withdrawn");
 assert.equal(externalConsentForJoin({external_consent_enabled:1,consent_attested_at:1,general_link_verified_at:1,general_link_bot_id:"123",verified_bot_id:"123",consent_source:"source",general_invite_url:"https://t.me/+other"},evt.chat_join_request),null);
 db.close();
});

test("bot-first genuine start sends welcome and invite once; join does not repeat welcome",async()=>{
 const {db,adapter}=await fixture(),calls=[];
 db.exec("UPDATE growth_campaigns SET acquisition_mode='bot_first',general_invite_url='https://t.me/+general123'");
 const deps={now:()=>1001,token:"token",getToken:async()=>"token",call:async(_t,m,b)=>{calls.push([m,b]);return {ok:true,result:m==="getChatMember"?{status:"left"}:m==="approveChatJoinRequest"?true:{message_id:5}}}};
 const msg={chat:{type:"private",id:456},from:{id:456},date:1000,text:"/start gc_g"};
 assert.equal(campaignStartUrl("ExampleBot","g"),"https://t.me/ExampleBot?start=gc_g");
 assert.equal(await handleGrowthCampaignStart(adapter,"c","a",msg,"49",deps),true);
 assert.equal(await handleGrowthCampaignStart(adapter,"c","a",msg,"49",deps),true);
 assert.equal(db.prepare("SELECT reachability FROM growth_contacts").get().reachability,"eligible");
 assert.equal(db.prepare("SELECT consent_state FROM growth_contacts").get().consent_state,"unknown");
 await ingestGrowthJoin(adapter,"c","a",event(),deps);
 assert.deepEqual(calls.map(x=>x[0]),["getChatMember","sendMessage","sendMessage","approveChatJoinRequest"]);
 db.close();
});

test("activation is owner-only, explicit, current-identity checked and pause survives revoked entitlement",async()=>{
 const {db,adapter}=await fixture();
 db.exec("UPDATE growth_campaigns SET status='draft',general_invite_url='https://t.me/+general123',vip_invite_url='https://t.me/+vip123'; UPDATE growth_campaign_settings SET general_link_bot_id='123',vip_link_bot_id='123',general_link_verified_at=1,vip_link_verified_at=1");
 const get=()=>db.prepare("SELECT g.*,s.verified_bot_id,s.verified_bot_username,s.verified_at,s.welcome_content_id,s.welcome_mode,s.welcome_action_keys_json,s.fallback_text,s.general_link_bot_id,s.vip_link_bot_id,s.general_link_verified_at,s.vip_link_verified_at FROM growth_campaigns g JOIN growth_campaign_settings s ON s.campaign_id=g.id").get();
 const owner={customerId:"c",userId:"owner",role:"owner"},admin={...owner,role:"admin"};
 const body={protectedLinksConfirmed:true,generalRequestsConfirmed:true,resumeScheduledConfirmed:true};
 let calls=0;
 const deps={getToken:async()=>{calls++;return "token"},register:async()=>true,verify:async()=>({botId:"123",username:"ExampleBot"})};
 const invoke=(action,session=owner,input=body,d=deps)=>handleGrowthActivationApi(new Request("https://example.test/api/growth/campaigns/g/"+action,{method:"POST",body:JSON.stringify(input)}),adapter,session,get(),["api","growth","campaigns","g",action],d);
 assert.equal((await invoke("activate",admin)).status,403);
 assert.equal((await invoke("activate",owner,{})).status,400);
 assert.equal(calls,0);
 assert.equal((await invoke("activate",owner,body,{...deps,verify:async()=>({botId:"999",username:"WrongBot"})})).status,409);
 assert.equal(get().status,"draft");
 assert.equal((await invoke("activate",owner,{...body,websiteOnlyAcquisition:true})).status,200);
 assert.equal(get().status,"active");
 assert.equal(db.prepare("SELECT external_consent_enabled FROM growth_campaign_settings").get().external_consent_enabled,1);
 assert.ok(get().consent_source);
 assert.equal(db.prepare("SELECT activated_by_user_id FROM growth_campaign_settings").get().activated_by_user_id,"owner");
 assert.equal((await invoke("pause",admin)).status,200);
 assert.equal(get().status,"paused");
 assert.equal((await invoke("activate")).status,200);
 db.exec("UPDATE feature_policy SET growth_campaigns_enabled=0");
 assert.equal(get().status,"paused");
 db.exec("UPDATE feature_policy SET growth_campaigns_enabled=1");
 assert.equal(get().status,"paused");
 assert.equal(db.prepare("SELECT COUNT(*) n FROM audit_events").get().n,3);
 db.close();
});

test("explicit private subscribe grants only scoped consent, never from start alone or stale replay",async()=>{
 const {db,adapter}=await fixture(),calls=[];
 const at=Math.floor(Date.now()/1000)-10;
 const deps={now:()=>at,token:"token",getToken:async()=>"token",call:async(_t,m,b)=>{calls.push([m,b]);return {ok:true,result:m==="getChatMember"?{status:"left"}:m==="approveChatJoinRequest"?true:{message_id:5}}}};
 await ingestGrowthJoin(adapter,"c","a",event(-100111,at),deps);
 const msg={chat:{type:"private",id:456},from:{id:456},date:at+1,text:"/start gu_g"};
 assert.equal(await handleGrowthSubscription(adapter,"c","a",msg,"51",deps),true);
 assert.equal(db.prepare("SELECT consent_state FROM growth_contacts").get().consent_state,"granted");
 assert.equal(db.prepare("SELECT private_chat_id FROM growth_contacts").get().private_chat_id,"456");
 assert.equal(await withdrawGrowthConsent(adapter,"c","a",{...msg,date:at+2,text:"/stop"}),true);
 await handleGrowthSubscription(adapter,"c","a",msg,"51",deps);
 assert.equal(db.prepare("SELECT consent_state FROM growth_contacts").get().consent_state,"withdrawn");
 await handleGrowthSubscription(adapter,"c","a",{...msg,date:at+3},"53",deps);
 assert.equal(db.prepare("SELECT consent_state FROM growth_contacts").get().consent_state,"granted");
 db.close();
});

test("owner-created general request links activate only with explicit attestation and a verified VIP link",async()=>{
 const {db,adapter}=await fixture();
 db.exec("UPDATE growth_campaigns SET status='draft',general_invite_url='https://t.me/+ownerGeneral',vip_invite_url='https://t.me/+vip123'; UPDATE growth_campaign_settings SET general_link_bot_id=NULL,general_link_verified_at=NULL,vip_link_bot_id='123',vip_link_verified_at=1");
 const row=()=>db.prepare("SELECT g.*,s.verified_bot_id,s.verified_bot_username,s.verified_at,s.welcome_content_id,s.welcome_mode,s.welcome_action_keys_json,s.fallback_text,s.general_link_bot_id,s.vip_link_bot_id,s.general_link_verified_at,s.vip_link_verified_at FROM growth_campaigns g JOIN growth_campaign_settings s ON s.campaign_id=g.id").get();
 const owner={customerId:"c",userId:"owner",role:"owner"},body={protectedLinksConfirmed:true,generalRequestsConfirmed:true,resumeScheduledConfirmed:true};
 const deps={getToken:async()=>"token",register:async()=>true,verify:async()=>({botId:"123",username:"ExampleBot"})};
 const invoke=(input=body)=>handleGrowthActivationApi(new Request("https://example.test/activate",{method:"POST",body:JSON.stringify(input)}),adapter,owner,row(),["api","growth","campaigns","g","activate"],deps);
 assert.equal((await invoke({...body,protectedLinksConfirmed:false})).status,400);
 db.exec("UPDATE growth_campaign_settings SET vip_link_verified_at=NULL");
 assert.equal((await invoke()).status,409);
 db.exec("UPDATE growth_campaign_settings SET vip_link_verified_at=1,general_link_bot_id='wrong',general_link_verified_at=1");
 assert.equal((await invoke()).status,409);
 db.exec("UPDATE growth_campaign_settings SET general_link_bot_id=NULL,general_link_verified_at=NULL");
 assert.equal((await invoke()).status,200);
 assert.equal(row().status,"active");
 db.close();
});

test("general join does not use a loaded token after bot replacement or campaign pause",async()=>{
 for(const variant of ["replacement","pause"]){
  const {db,adapter}=await fixture(),calls=[];
  const deps={now:()=>1001,getToken:async()=>{
   if(variant==="replacement")db.exec("UPDATE assistant_channels SET external_id='999'; UPDATE growth_assistant_policies SET enabled=1; UPDATE growth_campaigns SET status='active'; UPDATE growth_campaign_settings SET verified_bot_id='999',verified_at=1001");
   else db.exec("UPDATE growth_campaigns SET status='paused'");
   return "old-token";
  },call:async(_t,m)=>{calls.push(m);return {ok:true,result:true}}};
  await ingestGrowthJoin(adapter,"c","a",event(),deps);
  assert.deepEqual(calls,[]);
  db.close();
 }
});

test("ad consent plus genuine interaction establishes delivery eligibility without subscribe command",async()=>{
 const {db,adapter}=await fixture();
 db.exec("UPDATE growth_campaigns SET general_invite_url='https://t.me/+dedicated',consent_source='Ad opt-in'; UPDATE growth_campaign_settings SET general_link_bot_id='123',general_link_verified_at=1,external_consent_enabled=1,consent_attested_at=1");
 const evt=event();evt.chat_join_request.invite_link={creator:{id:123},creates_join_request:true,invite_link:"https://t.me/+dedicated"};
 await ingestGrowthJoin(adapter,"c","a",evt,{now:()=>1001,getToken:async()=>"token",call:async(_t,m)=>({ok:true,result:m==="sendMessage"?{message_id:5}:true})});
 await observeGrowthPrivateMessage(adapter,"c","a",{chat:{type:"private",id:456},from:{id:456},date:1002,text:"See testimonials"},"51");
 const contact=db.prepare("SELECT consent_state,reachability,private_chat_id FROM growth_contacts").get();
 assert.equal(contact.consent_state,"granted");assert.equal(contact.reachability,"eligible");assert.equal(contact.private_chat_id,"456");
 db.close();
});

test("welcome navigation is a free-channel link, not a second subscription request",async()=>{
 const {growthWelcomeChannelMarkup}=await import("../src/growth/acquisition.ts");
 const row={campaign_id:"campaign",verified_bot_username:"ExampleBot",consent_state:"unknown"};
 for(const consent_state of ["unknown","granted","withdrawn"]){
  const markup=growthWelcomeChannelMarkup({...row,consent_state},undefined);
  assert.equal(markup.inline_keyboard[0][0].text,"Join Free Channel");
  assert.equal(markup.inline_keyboard[0][0].url,"https://t.me/ExampleBot?start=gf_campaign");
 }
 assert.equal(growthWelcomeChannelMarkup(row,{keyboard:[[{text:"Join VIP"}]]}).keyboard[1][0].text,"Join Free Channel");
});

test("website-qualified channel contacts automatically receive their sequence after a normal private message",async()=>{
 const {db,adapter}=await fixture(),calls=[];
 const at=Math.floor(Date.now()/1000)-10;
 db.exec(`UPDATE growth_campaigns SET general_invite_url='https://t.me/+freeChannel',consent_source='Website opt-in';
 INSERT INTO growth_actions(id,customer_id,assistant_id,campaign_id,action_key,label,kind,config_json,created_at) VALUES ('action','c','a','g','info','How it works','content','{"contentId":"content"}',1);
 INSERT INTO growth_sequences(id,customer_id,assistant_id,campaign_id,sequence_key,version,name,created_at) VALUES ('seq','c','a','g','test',1,'Test',1);
 INSERT INTO growth_steps(id,customer_id,assistant_id,campaign_id,sequence_key,version,step_number,delay_seconds,content_id,audience) VALUES ('step','c','a','g','test',1,0,120,'content','non_vip');
 UPDATE growth_campaign_settings SET welcome_mode='reply',welcome_action_keys_json='["info"]',auto_sequence_key='test',auto_sequence_version=1,general_link_bot_id='123',general_link_verified_at=1,external_consent_enabled=1,consent_attested_at=1;`);
 const deps={now:()=>at,token:"test",getToken:async()=>"test",call:async(_t,m,b)=>{calls.push([m,b]);return {ok:true,result:m==="getChatMember"?{status:"left"}:m==="sendMessage"?{message_id:5}:true}}};
 const evt=event(-100111,at);evt.chat_join_request.invite_link={creator:{id:123},creates_join_request:true,invite_link:"https://t.me/+freeChannel"};
 await ingestGrowthJoin(adapter,"c","a",evt,deps);
 assert.equal(calls[0][1].reply_markup.inline_keyboard[0][0].url,"https://t.me/ExampleBot?start=g_info");
 assert.equal(calls[0][1].reply_markup.inline_keyboard[1][0].text,"Join Free Channel");
 assert.equal(calls[0][1].text,"Welcome");
 assert.equal(db.prepare("SELECT COUNT(*) n FROM growth_enrollments").get().n,0);
 const {handleGrowthPrivateAction}=await import("../src/growth/actions.ts");
 const msg={chat:{type:"private",id:456},from:{id:456},date:at+1,text:"Hello"};
 assert.equal(await handleGrowthPrivateAction(adapter,"c","a",msg,"51",deps),false);
 assert.equal(db.prepare("SELECT reachability FROM growth_contacts").get().reachability,"eligible");
 assert.equal(db.prepare("SELECT COUNT(*) n FROM growth_enrollments").get().n,1);
 assert.equal(await handleGrowthPrivateAction(adapter,"c","a",{...msg,date:at+2,text:"/start g_info"},"52",deps),true);
 assert.equal(calls.at(-1)[1].text,"Welcome");
 assert.equal(calls.at(-1)[1].reply_markup.inline_keyboard[0][0].text,"Main Menu");
 assert.equal(calls.at(-1)[1].reply_markup.inline_keyboard[1][0].text,"Join Free Channel");
 assert.equal(await handleGrowthPrivateAction(adapter,"c","a",{...msg,date:at+3,text:"/start gf_g"},"53",deps),true);
 assert.equal(calls.at(-1)[1].reply_markup.inline_keyboard[0][0].url,"https://t.me/+freeChannel");
 const {processGrowthDeliveries}=await import("../src/growth/delivery.ts");
 const due=db.prepare("SELECT next_due_at FROM growth_enrollments").get().next_due_at;
 let clock=due-1;const scheduledCalls=[];
 const delivery={now:()=>clock,getToken:async()=>"test",canDeliver:async()=>true,call:async(_t,m,b)=>{scheduledCalls.push([m,b]);return {ok:true,result:m==="getChatMember"?{status:"left"}:{message_id:77}}}};
 await processGrowthDeliveries(adapter,delivery);
 assert.equal(scheduledCalls.length,0);
 clock=due;await processGrowthDeliveries(adapter,delivery);
 assert.equal(scheduledCalls.filter(x=>x[0]==="sendMessage").length,1);
 assert.equal(scheduledCalls.at(-1)[1].chat_id,"456");
 assert.equal(db.prepare("SELECT status FROM growth_deliveries").get().status,"sent");
 await processGrowthDeliveries(adapter,delivery);
 assert.equal(scheduledCalls.filter(x=>x[0]==="sendMessage").length,1);
 await withdrawGrowthConsent(adapter,"c","a",{...msg,date:at+4,text:"stop promotions"});
 await handleGrowthPrivateAction(adapter,"c","a",{...msg,date:at+5,text:"Hello again"},"54",deps);
 assert.equal(db.prepare("SELECT consent_state FROM growth_contacts").get().consent_state,"withdrawn");
 db.close();
});
test("owner exception is read-only and limited to actual campaign actions or explicit campaign links",async()=>{
 const {db,adapter}=await fixture();
 const {isExplicitOwnerGrowthInteraction}=await import("../src/growth/actions.ts");
 const at=Math.floor(Date.now()/1000)-10;
 db.exec(`INSERT INTO growth_actions(id,customer_id,assistant_id,campaign_id,action_key,label,kind,config_json,created_at) VALUES ('action','c','a','g','info','How it works','content','{"contentId":"content"}',1);
 UPDATE growth_campaign_settings SET welcome_mode='reply',welcome_action_keys_json='["info"]';`);
 const msg={chat:{type:"private",id:456},from:{id:456},date:at,text:"Hello owner"};
 const check=patch=>isExplicitOwnerGrowthInteraction(adapter,"c","a",{...msg,...patch});
 assert.equal(await check({}),false);
 assert.equal(await check({text:"/start g_info"}),false);
 assert.equal(await check({text:"/start"}),true);
 assert.equal(await check({text:"/start gc_g"}),true);
 assert.equal(await check({text:"/start gc_other"}),false);
 assert.equal(await check({text:"/stop"}),false);
 await ingestGrowthJoin(adapter,"c","a",event(-100111,at),{now:()=>at,getToken:async()=>"test",call:async(_t,m)=>({ok:true,result:m==="sendMessage"?{message_id:5}:true})});
 const before=db.prepare("SELECT * FROM growth_contacts").get();
 assert.equal(await check({text:"How it works"}),true);
 assert.equal(await check({text:"/start g_info"}),true);
 assert.equal(await check({text:"/start gu_g"}),true);
 assert.equal(await check({text:"ordinary owner message"}),false);
 assert.equal(await check({text:"How it works",business_connection_id:"business"}),false);
 assert.equal(await check({text:"How it works",chat:{type:"group",id:-123}}),false);
 assert.deepEqual(db.prepare("SELECT * FROM growth_contacts").get(),before);
 db.close();
});

test("owner draft management preserves references, rejects stale writes and cycles, and archives without deleting history",async()=>{
 const {db,adapter}=await fixture();
 const {handleGrowthCampaignApi}=await import("../src/growth/config.ts");
 db.exec("UPDATE growth_campaigns SET status='draft'");
 const owner={customerId:"c",userId:"owner",role:"owner"},deps={getToken:async()=>null,register:async()=>false};
 const invoke=(suffix,method,body,session=owner)=>handleGrowthCampaignApi(new Request("https://example.test/api/growth/campaigns/g"+suffix,{method,...(body?{body:JSON.stringify(body)}:{})}),adapter,session,deps);
 const add=await invoke("/content","POST",{text:"Unused draft"});assert.equal(add.status,201);const {id}=await add.json();
 assert.equal((await invoke("/content/"+id,"PATCH",{confirmed:true,kind:"text",expectedText:"Unused draft",text:"Edited"})).status,200);
 assert.equal((await invoke("/content/"+id,"PATCH",{confirmed:true,kind:"text",expectedText:"Unused draft",text:"Stale"})).status,409);
 assert.equal(db.prepare("SELECT text FROM growth_content WHERE id=?").get(id).text,"Edited");
 assert.equal((await invoke("/actions","POST",{key:"info",label:"Info",kind:"content",contentId:id})).status,201);
 assert.equal((await invoke("/content/"+id,"DELETE",{confirmed:true})).status,409);
 assert.equal((await invoke("/actions","POST",{key:"menu",label:"Menu",kind:"menu",message:"Choose",actionKeys:["info"]})).status,201);
 const expected=db.prepare("SELECT label,kind,config_json FROM growth_actions WHERE action_key='info'").get();
 assert.equal((await invoke("/actions","PATCH",{key:"info",label:"Info",kind:"menu",message:"Cycle",actionKeys:["menu"],expected})).status,409);
 assert.deepEqual(db.prepare("SELECT label,kind,config_json FROM growth_actions WHERE action_key='info'").get(),expected);
 assert.equal((await invoke("/actions/info","DELETE",{confirmed:true})).status,409);
 assert.equal((await invoke("/actions/menu","DELETE",{confirmed:true})).status,200);
 assert.equal((await invoke("/actions/info","DELETE",{confirmed:true})).status,200);
 assert.equal((await invoke("/content/"+id,"DELETE",{confirmed:true})).status,200);
 assert.equal((await invoke("/actions","POST",{key:"bad",label:"Missing",kind:"content",contentId:id})).status,404);
 assert.throws(()=>db.prepare("INSERT INTO growth_actions(id,customer_id,assistant_id,campaign_id,action_key,label,kind,config_json,created_at) VALUES ('bad','c','a','g','bad','Missing','content',?,1)").run(JSON.stringify({contentId:id})),/growth_action_dependency_changed/);
 assert.equal((await invoke("/content/content","DELETE",{confirmed:true})).status,409);
 assert.equal((await invoke("/archive","POST",{confirmed:true},{...owner,role:"admin"})).status,403);
 assert.equal((await invoke("/archive","POST",{confirmed:true})).status,200);
 assert.equal(db.prepare("SELECT status FROM growth_campaigns").get().status,"archived");
 assert.equal(db.prepare("SELECT COUNT(*) n FROM growth_content").get().n,1);
 assert.equal((await invoke("/restore","POST",{confirmed:true})).status,200);
 assert.equal(db.prepare("SELECT status FROM growth_campaigns").get().status,"draft");
 const original=(await (await invoke("","GET")).json()).campaign;
 const config={expected:original,name:"New campaign name",assistantId:"a",acquisitionMode:"channel_first",generalChatId:"-100111",vipChatId:"-100222",autoApprove:true};
 assert.equal((await invoke("","PATCH",config)).status,200);
 assert.equal((await invoke("","PATCH",{...config,name:"Stale campaign name"})).status,409);
 assert.equal(db.prepare("SELECT name FROM growth_campaigns").get().name,"New campaign name");
 const current=(await (await invoke("","GET")).json()).campaign;
 const welcome={expected:{welcome_content_id:current.welcome_content_id,welcome_mode:current.welcome_mode,welcome_action_keys_json:current.welcome_action_keys_json,fallback_text:current.fallback_text},contentId:"content",mode:"reply",actionKeys:[],fallbackText:"New fallback"};
 assert.equal((await invoke("/welcome","PATCH",welcome)).status,200);
 assert.equal((await invoke("/welcome","PATCH",{...welcome,fallbackText:"Stale fallback"})).status,409);
 assert.equal(db.prepare("SELECT fallback_text FROM growth_campaign_settings").get().fallback_text,"New fallback");
 db.close();
});
test("VIP method changes are optimistic and referenced draft methods cannot be removed",async()=>{
 const {db,adapter}=await fixture();
 const {handleGrowthVipApi}=await import("../src/growth/vip-config.ts");
 db.exec("UPDATE growth_campaigns SET status='draft'");
 const owner={customerId:"c",userId:"owner",role:"owner"},row={id:"g",customer_id:"c",assistant_id:"a",status:"draft"};
 const body={kind:"partner_signup",name:"Funding",instructions:"Original",requirePhoto:true,requireReference:true};
 const call=(suffix,method,data)=>handleGrowthVipApi(new Request("https://example.test/",{method,body:JSON.stringify(data)}),adapter,owner,row,["api","growth","campaigns","g","vip-methods",...suffix]);
 const {id}=await (await call([],"POST",body)).json();
 const expected=db.prepare("SELECT * FROM growth_vip_methods WHERE id=?").get(id);
 assert.equal((await call([id],"PATCH",{...body,name:"Updated",expected,confirmed:true})).status,200);
 assert.equal((await call([id],"PATCH",{...body,name:"Stale",expected,confirmed:true})).status,409);
 db.prepare("INSERT INTO growth_actions(id,customer_id,assistant_id,campaign_id,action_key,label,kind,config_json,created_at) VALUES ('v','c','a','g','vip','VIP','vip',?,1)").run(JSON.stringify({methodId:id}));
 assert.equal((await call([id],"DELETE",{confirmed:true})).status,409);
 db.exec("DELETE FROM growth_actions WHERE id='v'");
 assert.equal((await call([id],"DELETE",{confirmed:true})).status,200);
 db.close();
});

test("paused campaign content is editable in place and confirmed hard deletion is scoped and atomic",async()=>{
 const {db,adapter}=await fixture();
 const {handleGrowthCampaignApi}=await import("../src/growth/config.ts");
 const owner={customerId:"c",userId:"owner",role:"owner"},deps={getToken:async()=>null,register:async()=>false};
 const invoke=(suffix,method,body,session=owner)=>handleGrowthCampaignApi(new Request("https://example.test/api/growth/campaigns/g"+suffix,{method,...(body?{body:JSON.stringify(body)}:{})}),adapter,session,deps);
 db.exec(`INSERT INTO growth_campaigns(id,customer_id,assistant_id,name,status,general_chat_id,vip_chat_id,created_at,updated_at) VALUES ('other','c','a','Other','draft','-100333','-100444',1,1);
 INSERT INTO growth_campaign_settings(campaign_id,customer_id,assistant_id,updated_at) VALUES ('other','c','a',1);
 INSERT INTO growth_content(id,customer_id,assistant_id,campaign_id,kind,text,created_at) VALUES ('other-content','c','a','other','text','Keep',1);
 INSERT INTO conversations(id,customer_id,assistant_id,channel,external_conversation_id) VALUES ('cv','c','a','telegram','456');
 INSERT INTO growth_contacts(id,customer_id,assistant_id,campaign_id,telegram_user_id,private_chat_id,reachability,created_at,updated_at) VALUES ('ct','c','a','g','456','456','eligible',1,1);
 INSERT INTO growth_vip_methods(id,customer_id,assistant_id,campaign_id,kind,name,instructions,created_at) VALUES ('m','c','a','g','custom','Test','Test',1);
 INSERT INTO growth_vip_applications(id,customer_id,assistant_id,campaign_id,contact_id,method_id,conversation_id,status,evidence_r2_key,created_at,updated_at,expires_at) VALUES ('app','c','a','g','ct','m','cv','expired','growth-evidence/c/a/app.jpg',1,1,2);
 INSERT INTO growth_broadcasts(id,customer_id,assistant_id,campaign_id,content_id,audience,due_at,status,created_at) VALUES ('b','c','a','g','content','all',1,'completed',1);
 INSERT INTO growth_deliveries(id,customer_id,assistant_id,campaign_id,contact_id,content_id,idempotency_key,status,due_at,created_at,updated_at,broadcast_id) VALUES ('d','c','a','g','ct','content','d','sent',1,1,1,'b');`);
 assert.equal((await invoke("","DELETE",{confirmed:true,name:"Test"})).status,409);
 db.exec("UPDATE growth_campaigns SET status='paused' WHERE id='g'; UPDATE growth_campaign_settings SET activated_at=1 WHERE campaign_id='g'");
 assert.equal((await invoke("/content/content","PATCH",{confirmed:true,kind:"text",expectedText:"Welcome",text:"New welcome"})).status,200);
 assert.equal(db.prepare("SELECT text FROM growth_content WHERE id='content'").get().text,"New welcome");
 assert.equal((await invoke("","DELETE",{confirmed:true,name:"Wrong"})).status,400);
 assert.equal((await invoke("","DELETE",{confirmed:true,name:"Test"},{...owner,role:"admin"})).status,403);
 assert.equal((await invoke("","DELETE",{confirmed:true,name:"Test"})).status,409);
 assert.equal(db.prepare("SELECT COUNT(*) n FROM growth_campaigns WHERE id='g'").get().n,1);
 db.exec("UPDATE growth_vip_applications SET evidence_r2_key=NULL,evidence_purged_at=3 WHERE id='app'");
 assert.equal((await invoke("/welcome","DELETE",{confirmed:true})).status,200);
 assert.equal(db.prepare("SELECT welcome_content_id FROM growth_campaign_settings WHERE campaign_id='g'").get().welcome_content_id,null);
 assert.equal((await invoke("","DELETE",{confirmed:true,name:"Test"})).status,200);
 for(const table of ["growth_campaign_settings","growth_content","growth_contacts","growth_vip_methods","growth_vip_applications","growth_broadcasts","growth_deliveries"])assert.equal(db.prepare("SELECT COUNT(*) n FROM "+table+" WHERE campaign_id='g'").get().n,0,table);
 assert.equal(db.prepare("SELECT COUNT(*) n FROM growth_campaigns WHERE id='g'").get().n,0);
 assert.equal(db.prepare("SELECT COUNT(*) n FROM growth_content WHERE id='other-content'").get().n,1);
 assert.equal(db.prepare("SELECT COUNT(*) n FROM assistants WHERE id='a'").get().n,1);
 assert.equal(db.prepare("SELECT COUNT(*) n FROM conversations WHERE id='cv'").get().n,1);
 db.close();
});

test("paused owner can reset a single test contact without resetting others or opt-outs",async()=>{
 const {db,adapter}=await fixture();
 const {handleGrowthCampaignApi}=await import("../src/growth/config.ts");
 const owner={customerId:"c",userId:"owner",role:"owner"},deps={getToken:async()=>null,register:async()=>false};
 const remove=id=>handleGrowthCampaignApi(new Request("https://example.test/api/growth/campaigns/g/contacts/"+id,{method:"DELETE",body:JSON.stringify({confirmed:true})}),adapter,owner,deps);
 db.exec(`INSERT INTO growth_contacts(id,customer_id,assistant_id,campaign_id,telegram_user_id,consent_state,created_at,updated_at) VALUES ('test','c','a','g','456','granted',1,1),('withdrawn','c','a','g','457','withdrawn',1,1),('keep','c','a','g','458','unknown',1,1);
 INSERT INTO growth_enrollments(id,customer_id,assistant_id,campaign_id,contact_id,sequence_key,version,next_due_at,status) VALUES ('e','c','a','g','test','test',1,1,'active');
 INSERT INTO growth_deliveries(id,customer_id,assistant_id,campaign_id,contact_id,content_id,idempotency_key,status,due_at,created_at,updated_at,enrollment_id) VALUES ('d','c','a','g','test','content','test-d','scheduled',1,1,1,'e');`);
 assert.equal((await remove("test")).status,409);
 db.exec("UPDATE growth_campaigns SET status='paused'");
 assert.equal((await remove("withdrawn")).status,409);
 assert.equal((await remove("test")).status,200);
 assert.equal(db.prepare("SELECT COUNT(*) n FROM growth_contacts").get().n,2);
 assert.equal(db.prepare("SELECT COUNT(*) n FROM growth_enrollments").get().n,0);
 assert.equal(db.prepare("SELECT COUNT(*) n FROM growth_deliveries").get().n,0);
 db.close();
});

test("deleting a configured campaign retains only withdrawal protection and fresh acquisition cannot override it",async()=>{
 const {db,adapter}=await fixture();
 const {handleGrowthCampaignApi}=await import("../src/growth/config.ts");
 const owner={customerId:"c",userId:"owner",role:"owner"},deps={getToken:async()=>null,register:async()=>false};
 db.exec("UPDATE growth_campaigns SET status='paused'; INSERT INTO growth_contacts(id,customer_id,assistant_id,campaign_id,telegram_user_id,consent_state,consent_at,created_at,updated_at) VALUES ('old','c','a','g','456','withdrawn',100,1,100)");
 const response=await handleGrowthCampaignApi(new Request("https://example.test/api/growth/campaigns/g",{method:"DELETE",body:JSON.stringify({confirmed:true,name:"Test"})}),adapter,owner,deps);
 assert.equal(response.status,200);
 assert.equal(db.prepare("SELECT COUNT(*) n FROM growth_content").get().n,0);
 assert.equal(db.prepare("SELECT COUNT(*) n FROM growth_campaign_settings").get().n,0);
 assert.equal(db.prepare("SELECT withdrawn_at FROM growth_deleted_contact_withdrawals WHERE telegram_user_id='456'").get().withdrawn_at,100);
 db.exec(`INSERT INTO growth_campaigns(id,customer_id,assistant_id,name,status,general_chat_id,vip_chat_id,created_at,updated_at) VALUES ('fresh','c','a','Fresh','active','-100111','-100222',1,1);
 INSERT INTO growth_content(id,customer_id,assistant_id,campaign_id,kind,text,created_at) VALUES ('fresh-content','c','a','fresh','text','New',1);
 INSERT INTO growth_sequences(id,customer_id,assistant_id,campaign_id,sequence_key,version,name,created_at) VALUES ('fresh-seq','c','a','fresh','test',1,'Test',1);
 INSERT INTO growth_steps(id,customer_id,assistant_id,campaign_id,sequence_key,version,step_number,delay_seconds,content_id,audience) VALUES ('fresh-step','c','a','fresh','test',1,0,0,'fresh-content','non_vip');
 INSERT INTO growth_campaign_settings(campaign_id,customer_id,assistant_id,verified_bot_id,verified_at,auto_sequence_key,auto_sequence_version,updated_at) VALUES ('fresh','c','a','123',1,'test',1,1);
 INSERT INTO growth_contacts(id,customer_id,assistant_id,campaign_id,telegram_user_id,private_chat_id,reachability,consent_state,consent_source,consent_at,created_at,updated_at) VALUES ('new','c','a','fresh','456','456','eligible','granted','website',101,101,101);`);
 assert.equal(db.prepare("SELECT consent_state FROM growth_contacts").get().consent_state,"withdrawn");
 assert.equal(db.prepare("SELECT COUNT(*) n FROM growth_enrollments").get().n,0);
 db.exec("UPDATE growth_contacts SET consent_state='granted',consent_source='telegram_explicit_subscribe',consent_at=102");
 assert.equal(db.prepare("SELECT COUNT(*) n FROM growth_deleted_contact_withdrawals").get().n,0);
 assert.equal(db.prepare("SELECT COUNT(*) n FROM growth_enrollments").get().n,1);
 db.close();
});

test("pausing before an action claim prevents the stale action from sending",async()=>{
 const {db,adapter}=await fixture(),at=Math.floor(Date.now()/1000)-5;
 db.exec(`INSERT INTO growth_contacts(id,customer_id,assistant_id,campaign_id,telegram_user_id,private_chat_id,reachability,created_at,updated_at) VALUES ('ct','c','a','g','456','456','eligible',1,1);
 INSERT INTO growth_actions(id,customer_id,assistant_id,campaign_id,action_key,label,kind,config_json,created_at) VALUES ('act','c','a','g','info','Info','content','{"contentId":"content"}',1);`);
 const {handleGrowthPrivateAction}=await import("../src/growth/actions.ts");
 const calls=[];
 await handleGrowthPrivateAction(adapter,"c","a",{chat:{type:"private",id:456},from:{id:456},date:at,text:"/start g_info"},"55",{
  token:"test",canInteract:async()=>{db.exec("UPDATE growth_campaigns SET status='paused'");return true},
  call:async(_t,m,b)=>{calls.push([m,b]);return {ok:true,result:{message_id:2}}}
 });
 assert.equal(calls.length,0);
 assert.equal(db.prepare("SELECT COUNT(*) n FROM growth_action_events").get().n,0);
 const {handleGrowthCampaignApi}=await import("../src/growth/config.ts");
 const owner={customerId:"c",userId:"owner",role:"owner"},deps={getToken:async()=>null,register:async()=>false};
 const edit=()=>handleGrowthCampaignApi(new Request("https://example.test/api/growth/campaigns/g/content/content",{method:"PATCH",body:JSON.stringify({confirmed:true,kind:"text",expectedText:"Welcome",text:"New welcome"})}),adapter,owner,deps);
 db.exec("INSERT INTO growth_action_events(id,customer_id,assistant_id,campaign_id,contact_id,action_id,telegram_update_id,status,created_at,updated_at) VALUES ('busy','c','a','g','ct','act','56','processing',1,1)");
 assert.equal((await edit()).status,409);
 assert.equal(db.prepare("SELECT text FROM growth_content").get().text,"Welcome");
 db.exec("UPDATE growth_action_events SET status='sent'");
 assert.equal((await edit()).status,200);
 db.close();
});

test("owner can refresh actual VIP membership and confirm existing website leads without another customer message",async()=>{
 const {db,adapter}=await fixture(),calls=[];
 const {handleGrowthCampaignApi}=await import("../src/growth/config.ts");
 const owner={customerId:"c",userId:"owner",role:"owner"};
 const deps={getToken:async()=>"test",register:async()=>false,read:async(_t,m,b)=>{calls.push([m,b]);return {ok:true,result:{status:"left"}}}};
 const invoke=(id,action,session=owner)=>handleGrowthCampaignApi(new Request("https://example.test/api/growth/campaigns/g/contacts/"+id+"/"+action,{method:"POST",body:JSON.stringify({confirmed:true})}),adapter,session,deps);
 db.exec(`INSERT INTO growth_contacts(id,customer_id,assistant_id,campaign_id,telegram_user_id,private_chat_id,reachability,consent_state,created_at,updated_at) VALUES ('old','c','a','g','456','456','eligible','unknown',1,1),('stopped','c','a','g','457','457','eligible','withdrawn',1,1);
 INSERT INTO growth_sequences(id,customer_id,assistant_id,campaign_id,sequence_key,version,name,created_at) VALUES ('seq','c','a','g','welcome',1,'Welcome',1);
 INSERT INTO growth_steps(id,customer_id,assistant_id,campaign_id,sequence_key,version,step_number,delay_seconds,content_id,audience) VALUES ('st','c','a','g','welcome',1,0,0,'content','non_vip');
 UPDATE growth_campaign_settings SET auto_sequence_key='welcome',auto_sequence_version=1;`);
 assert.equal((await invoke("old","refresh-vip",{...owner,customerId:"other"})).status,404);
 assert.equal((await invoke("old","website-qualified",{...owner,role:"admin"})).status,403);
 assert.equal((await invoke("old","refresh-vip")).status,200);
 assert.deepEqual(calls,[["getChatMember",{chat_id:"-100222",user_id:456}]]);
 assert.equal(db.prepare("SELECT vip_membership FROM growth_contacts WHERE id='old'").get().vip_membership,"not_member");
 assert.equal(db.prepare("SELECT consent_state FROM growth_contacts WHERE id='old'").get().consent_state,"unknown");
 assert.equal((await invoke("stopped","website-qualified")).status,409);
 assert.equal((await invoke("old","website-qualified")).status,200);
 assert.equal(db.prepare("SELECT consent_state FROM growth_contacts WHERE id='old'").get().consent_state,"granted");
 assert.equal(db.prepare("SELECT COUNT(*) n FROM growth_enrollments WHERE contact_id='old'").get().n,1);
 assert.equal(calls.length,1);
 db.close();
});

test("VIP template suppresses only extra navigation for its own three-action keyboard",async()=>{
 const {isVipTemplateWelcome,growthActionMarkup}=await import("../src/growth/telegram.ts");
 const {growthWelcomeChannelMarkup}=await import("../src/growth/acquisition.ts");
 const suffix="a".repeat(32),keys=["tplvip_","tplinfo_","tplreviews_"].map(k=>k+suffix),labels=["I want to join VIP","What are Deriv Indices?","Testimonials / Reviews"];
 const row={campaign_id:"campaign",verified_bot_username:"ExampleBot",welcome_action_keys_json:JSON.stringify(keys)};
 const actions=keys.map((key,i)=>({key,label:labels[i]}));
 assert.equal(isVipTemplateWelcome(row),true);
 const reply=growthWelcomeChannelMarkup(row,growthActionMarkup("reply","ExampleBot",actions));
 assert.deepEqual(reply.keyboard.map(x=>x[0].text),labels);
 const initial=growthWelcomeChannelMarkup(row,growthActionMarkup("deep_link","ExampleBot",actions));
 assert.equal(initial.inline_keyboard.length,3);
 assert.ok(initial.inline_keyboard.every(x=>x[0].url.includes("?start=")));
 assert.equal(growthWelcomeChannelMarkup({...row,welcome_action_keys_json:"[]"},growthActionMarkup("reply","ExampleBot",actions)).keyboard.length,4);
});

test("template resource links stay behind the Start action and support external HTTPS destinations",async()=>{
 const {normalizeGrowthResourceLink,growthActionMarkup,growthStartAction,growthTelegramPayload}=await import("../src/growth/telegram.ts");
 const key="tplreviews_"+"a".repeat(32),action={key,label:"Testimonials / Reviews"};
 const link=normalizeGrowthResourceLink("https://t.me/example_reviews/123","View reviews");
 assert.equal(link.url,"https://t.me/example_reviews/123");
 const welcome=growthActionMarkup("deep_link","ExampleBot",[action]);
 assert.equal(welcome.inline_keyboard[0][0].url,"https://t.me/ExampleBot?start=g_"+key);
 assert.equal(growthStartAction("/start g_"+key),key);
 const payload=growthTelegramPayload("123",{kind:"text",text:"Read reviews"},{inline_keyboard:[[{text:link.label,url:link.url}]]});
 assert.deepEqual(payload.body.reply_markup.inline_keyboard,[[{text:"View reviews",url:"https://t.me/example_reviews/123"}]]);
 assert.equal(normalizeGrowthResourceLink("https://example.com/watch?v=abc","Watch").url,"https://example.com/watch?v=abc");
 const credentialUrl=new URL("https://example.com");credentialUrl.username="fixture-user";credentialUrl.password="fixture-password";
 for(const bad of ["javascript:alert(1)","http://example.com",credentialUrl.href,"https://example.com/a b"])assert.throws(()=>normalizeGrowthResourceLink(bad,"Open"));
 assert.throws(()=>normalizeGrowthResourceLink("https://example.com",""));
 assert.equal(normalizeGrowthResourceLink("",""),undefined);
});

test("template child actions are consumed before AI, while normal questions fall through",async()=>{
 const {db,adapter}=await fixture(),calls=[],vipCalls=[],at=Math.floor(Date.now()/1000)-10;
 const suffix="a".repeat(32),keys=["tplvip_","tplinfo_","tplreviews_","tplyes_","tplno_"].map(x=>x+suffix);
 const labels=["I Want To Join VIP","What are Deriv Indices?","Testimonials / Reviews","Yes, I have a Deriv account","No, I do not have"];
 const kinds=["menu","content","content","vip","vip"],configs=[{actionKeys:keys.slice(3),message:"Hello {{first_name}}, do you already have an account?"},{contentId:"content"},{contentId:"content"},{methodId:"m"},{methodId:"m"}];
 db.exec("INSERT INTO growth_vip_methods(id,customer_id,assistant_id,campaign_id,kind,name,instructions,require_photo,require_reference,created_at) VALUES ('m','c','a','g','partner_signup','Deriv verification','Send screenshot',1,0,1); UPDATE growth_content SET text='Welcome {{first_name}}!'");
 for(const i of [1,2,3,4,0])db.prepare("INSERT INTO growth_actions(id,customer_id,assistant_id,campaign_id,action_key,label,kind,config_json,created_at) VALUES (?,'c','a','g',?,?,?,?,1)").run("action"+i,keys[i],labels[i],kinds[i],JSON.stringify(configs[i]));
 db.prepare("UPDATE growth_campaign_settings SET welcome_mode='reply',welcome_action_keys_json=?").run(JSON.stringify(keys.slice(0,3)));
 const deps={now:()=>at,token:"test",getToken:async()=>"test",onVip:async(...args)=>{vipCalls.push(args);return false},call:async(_t,m,body)=>{calls.push([m,body]);return {ok:true,result:m==="getMyCommands"?[]:m==="sendMessage"?{message_id:5}:true}}};
 await ingestGrowthJoin(adapter,"c","a",event(-100111,at),deps);
 assert.equal(calls[0][1].text,"Welcome Test!");
 assert.equal(calls[0][1].reply_markup.inline_keyboard.length,3);
 const {handleGrowthPrivateAction,handleGrowthCallback}=await import("../src/growth/actions.ts");
 const message={chat:{type:"private",id:456},from:{id:456,first_name:"Daniel"},date:at+1,text:"How do I register?"};
 assert.equal(await handleGrowthPrivateAction(adapter,"c","a",message,"51",deps),false);
 assert.equal(await handleGrowthPrivateAction(adapter,"c","a",{...message,date:at+2,text:labels[0]},"52",deps),true);
 assert.ok(calls.some(([m,b])=>m==="sendMessage"&&b.text==="Hello Daniel, do you already have an account?"&&b.reply_markup.inline_keyboard.length===2));
 assert.equal(await handleGrowthPrivateAction(adapter,"c","a",{...message,date:at+3,text:labels[4]},"53",deps),true);
 assert.equal(vipCalls.length,1);
 assert.ok(calls.some(([m,b])=>m==="sendMessage"&&b.text==="VIP verification is unavailable right now. Please try again or contact our team."));
 assert.equal(await handleGrowthCallback(adapter,"c","a",{id:"cb",data:"gr:"+keys[4],from:message.from,message:{chat:message.chat}},"54",deps),true);
 assert.equal(vipCalls.length,2);
 assert.equal(await handleGrowthCallback(adapter,"c","a",{id:"cb",data:"gr:"+keys[4],from:message.from,message:{chat:message.chat}},"54",deps),true);
 assert.equal(vipCalls.length,2);
 assert.equal(await handleGrowthPrivateAction(adapter,"c","a",{...message,date:at+4,text:"Can you explain the process?"},"55",deps),false);
 assert.equal(db.prepare("SELECT first_name FROM growth_contacts").get().first_name,"Daniel");
 db.close();
});

test("replacement campaign welcome retains current template buttons when media cannot load",async()=>{
 const {db,adapter}=await fixture(),calls=[];
 db.exec(`UPDATE growth_campaigns SET acquisition_mode='bot_first';
 INSERT INTO growth_actions(id,customer_id,assistant_id,campaign_id,action_key,label,kind,config_json,created_at) VALUES ('new-action','c','a','g','newvip','I want to join VIP','ai','{}',1);
 UPDATE growth_campaign_settings SET welcome_mode='reply',welcome_action_keys_json='["newvip"]';
 UPDATE growth_content SET text=' ' WHERE id='content';`);
 const msg={chat:{type:"private",id:456},from:{id:456},date:1000,text:"/start"};
 const deps={now:()=>1001,token:"token",call:async(_t,m,b)=>{calls.push([m,b]);return {ok:true,result:m==="getChatMember"?{status:"member"}:{message_id:5}}}};
 assert.equal(await handleGrowthCampaignStart(adapter,"c","a",msg,"49",deps),true);
 const sent=calls.find(x=>x[0]==="sendMessage");
 assert.equal(sent[1].reply_markup.keyboard[0][0].text,"I want to join VIP");
 db.close();
});

test("saved direct testimonials resource is editable and scoped to its campaign",async()=>{
 const {db,adapter}=await fixture();
 const {handleGrowthCampaignApi}=await import("../src/growth/config.ts");
 const {actionMarkup}=await import("../src/growth/acquisition.ts");
 const {growthStartLink}=await import("../src/growth/telegram.ts");
 db.exec("UPDATE growth_campaigns SET status='paused'");
 const owner={customerId:"c",userId:"owner",role:"owner"},deps={getToken:async()=>null,register:async()=>false};
 const invoke=(body,method="POST")=>handleGrowthCampaignApi(new Request("https://example.test/api/growth/campaigns/g/actions",{method,body:JSON.stringify(body)}),adapter,owner,deps);
 const suffix="a".repeat(32),vip="tplvip_"+suffix,reviews="tplreviews_"+suffix;
 assert.equal((await invoke({key:vip,label:"I want to join VIP",kind:"ai"})).status,201);
 const input={key:reviews,label:"Testimonials / Reviews",kind:"content",contentId:"content",resourceUrl:"https://t.me/+exampleInvite123",resourceLabel:"Open reviews",openResourceDirectly:true};
 assert.equal((await invoke(input)).status,201);
 const row={customer_id:"c",assistant_id:"a",campaign_id:"g",welcome_mode:"reply",verified_bot_username:"ExampleBot",welcome_action_keys_json:JSON.stringify([vip,reviews])};
 let markup=await actionMarkup(adapter,row);
 assert.equal(markup.inline_keyboard[1][0].url,input.resourceUrl);
 assert.equal(markup.inline_keyboard[0][0].callback_data,"gr:"+vip);
 assert.equal(growthStartLink(row.verified_bot_username,vip),"https://t.me/ExampleBot?start=g_"+vip);
 const expected=db.prepare("SELECT label,kind,config_json FROM growth_actions WHERE action_key=?").get(reviews);
 assert.equal((await invoke({...input,openResourceDirectly:false,expected},"PATCH")).status,200);
 markup=await actionMarkup(adapter,row);
 assert.equal(markup.keyboard[1][0].text,input.label);
 assert.equal(JSON.parse(db.prepare("SELECT config_json FROM growth_actions WHERE action_key=?").get(reviews).config_json).resourceLink.url,input.resourceUrl);
 db.close();
});

test("opted-in VIP template hides joining action and protects existing members using a direct link",async()=>{
 const {db,adapter}=await fixture(),calls=[],at=Math.floor(Date.now()/1000)-10;
 const keys=["tplvip_","tplinfo_","tplreviews_","tplyes_","tplno_"].map(x=>x+"b".repeat(32));
 const labels=["Join VIP","About indices","Reviews","Existing account","New account"];
 const kinds=["menu","content","content","vip","vip"],configs=[{actionKeys:keys.slice(3),message:"Choose account",hideForVipMembers:true},{contentId:"content"},{contentId:"content",resourceLink:{url:"https://t.me/+exampleInvite123",label:"Reviews"},openResourceDirectly:true},{methodId:"m"},{methodId:"m"}];
 db.exec("INSERT INTO growth_vip_methods(id,customer_id,assistant_id,campaign_id,kind,name,instructions,require_photo,require_reference,created_at) VALUES ('m','c','a','g','partner_signup','Verification','Send screenshot',1,0,1)");
 for(const i of [1,2,3,4,0])db.prepare("INSERT INTO growth_actions(id,customer_id,assistant_id,campaign_id,action_key,label,kind,config_json,created_at) VALUES (?,'c','a','g',?,?,?,?,1)").run("action"+i,keys[i],labels[i],kinds[i],JSON.stringify(configs[i]));
 db.prepare("UPDATE growth_campaign_settings SET welcome_mode='reply',welcome_action_keys_json=?").run(JSON.stringify(keys.slice(0,3)));
 let member=true;
 const deps={now:()=>at,token:"test",getToken:async()=>"test",call:async(_t,m,b)=>{calls.push([m,b]);return {ok:true,result:m==="getChatMember"?{status:member?"member":"left"}:m==="getMyCommands"?[]:m==="sendMessage"?{message_id:5}:true}}};
 await ingestGrowthJoin(adapter,"c","a",event(-100111,at),deps);
 const welcome=calls.find(([m])=>m==="sendMessage")[1];
 assert.deepEqual(welcome.reply_markup.inline_keyboard.map(x=>x[0].text),labels.slice(1,3));
 const {handleGrowthPrivateAction}=await import("../src/growth/actions.ts");
 const msg={chat:{type:"private",id:456},from:{id:456},date:at+1,text:"/start g_"+keys[0]};
 calls.length=0;
 assert.equal(await handleGrowthPrivateAction(adapter,"c","a",msg,"51",deps),true);
 assert.ok(calls.some(([m,b])=>m==="sendMessage"&&b.text==="You are already a VIP member."));
 assert.ok(!calls.some(([m,b])=>m==="sendMessage"&&b.text==="Choose account"));
 member=false;calls.length=0;
 assert.equal(await handleGrowthPrivateAction(adapter,"c","a",{...msg,date:at+2},"52",deps),true);
 assert.ok(calls.some(([m,b])=>m==="sendMessage"&&b.text==="Choose account"));
 assert.equal(db.prepare("SELECT vip_membership FROM growth_contacts").get().vip_membership,"not_member");
 // Reopening the same link in a new update must not turn a prospect into a member.
 calls.length=0;
 assert.equal(await handleGrowthPrivateAction(adapter,"c","a",{...msg,date:at+3},"53",deps),true);
 assert.ok(calls.some(([m,b])=>m==="sendMessage"&&b.text==="Choose account"));
 assert.ok(!calls.some(([m,b])=>m==="sendMessage"&&b.text==="Choose an option below or send us a message."));
 assert.equal(db.prepare("SELECT vip_membership FROM growth_contacts").get().vip_membership,"not_member");
 assert.equal(db.prepare("SELECT COUNT(*) AS n FROM growth_vip_entitlements").get().n,0);
 assert.equal(db.prepare("SELECT COUNT(*) AS n FROM growth_vip_applications").get().n,0);
 db.close();
});


test("owner can rename applied template buttons on an active campaign without replacing the action or sending messages",async()=>{
 const {db,adapter}=await fixture();
 const {handleGrowthCampaignApi}=await import("../src/growth/config.ts");
 const {actionMarkup}=await import("../src/growth/acquisition.ts");
 const key="tplreviews_"+"a".repeat(32),other="tplinfo_"+"a".repeat(32);
 const insert=db.prepare("INSERT INTO growth_actions(id,customer_id,assistant_id,campaign_id,action_key,label,kind,config_json,created_at) VALUES (?,'c','a','g',?,?,?,?,1)");
 insert.run("review",key,"⭐ Reviews","content",JSON.stringify({contentId:"content",resourceLink:{url:"https://example.test/reviews",label:"Open reviews"},openResourceDirectly:true}));
 insert.run("info",other,"Info","content",JSON.stringify({contentId:"content"}));
 db.prepare("UPDATE growth_campaign_settings SET welcome_mode='reply',welcome_action_keys_json=?").run(JSON.stringify([key,other]));
 const owner={customerId:"c",userId:"owner",role:"owner"},deps={getToken:async()=>{throw Error("label edits must not request a bot token")},register:async()=>{throw Error("label edits must not register a webhook")}};
 const invoke=(label,expectedLabel="⭐ Reviews",session=owner,actionKey=key)=>handleGrowthCampaignApi(new Request("https://example.test/api/growth/campaigns/g/actions/"+actionKey+"/label",{method:"PATCH",body:JSON.stringify({label,expectedLabel})}),adapter,session,deps);
 const before=db.prepare("SELECT * FROM growth_actions WHERE action_key=?").get(key),settings=db.prepare("SELECT * FROM growth_campaign_settings").get(),campaign=db.prepare("SELECT * FROM growth_campaigns").get();
 assert.equal((await invoke("Reviews","⭐ Reviews",{...owner,role:"admin"})).status,403);
 assert.equal((await invoke("Reviews","⭐ Reviews",{...owner,customerId:"other"})).status,404);
 assert.equal((await invoke("Reviews","⭐ Reviews",owner,"missing")).status,404);
 assert.equal((await invoke("Info")).status,409);
 for(const label of ["","/start","Stop","Join Free Channel","x".repeat(121)])assert.equal((await invoke(label)).status,400);
 assert.equal((await invoke("Reviews")).status,200);
 assert.deepEqual({...db.prepare("SELECT * FROM growth_actions WHERE action_key=?").get(key)},{...before,label:"Reviews"});
 assert.deepEqual(db.prepare("SELECT * FROM growth_campaign_settings").get(),settings);
 assert.deepEqual(db.prepare("SELECT * FROM growth_campaigns").get(),campaign);
 const markup=await actionMarkup(adapter,{...settings,campaign_id:"g"});
 assert.equal(markup.inline_keyboard[0][0].text,"Reviews");
 assert.equal(markup.inline_keyboard[0][0].url,"https://example.test/reviews");
 assert.equal((await invoke("Stale")).status,409);
 assert.equal((await invoke("Reviews","Reviews")).status,200);
 assert.equal(db.prepare("SELECT COUNT(*) n FROM audit_events WHERE action='growth.action.label.updated'").get().n,1);
 db.exec("UPDATE growth_campaigns SET status='archived'");
 assert.equal((await invoke("Other","Reviews")).status,409);
 db.close();
});

test("partial applied template cannot be reapplied as a fresh default template",async()=>{
 const {db,adapter}=await fixture();
 const {applyVipTemplate}=await import("../src/growth/template.ts");
 db.exec("UPDATE growth_campaigns SET status='paused'");
 db.prepare("INSERT INTO growth_actions(id,customer_id,assistant_id,campaign_id,action_key,label,kind,config_json,created_at) VALUES ('info','c','a','g',?,'Info','content',?,1)").run("tplinfo_"+"b".repeat(32),JSON.stringify({contentId:"content"}));
 const row=db.prepare("SELECT g.*,s.welcome_content_id,s.welcome_mode,s.welcome_action_keys_json,s.fallback_text FROM growth_campaigns g JOIN growth_campaign_settings s ON s.campaign_id=g.id").get();
 const response=await applyVipTemplate(new Request("https://example.test/api/growth/campaigns/g/vip-template",{method:"POST",body:JSON.stringify({confirmed:true,question:"Choose",welcome:"Welcome"})}),adapter,{customerId:"c",userId:"owner",role:"owner"},row);
 assert.equal(response.status,409);
 assert.equal((await response.json()).error,"growth_template_already_applied_edit_actions");
 assert.equal(db.prepare("SELECT COUNT(*) n FROM growth_actions").get().n,1);
 db.close();
});

test("portal keeps the applied template visible without allowing fresh application",async()=>{
 const ui=await readFile(new URL("../src/ui.ts",import.meta.url),"utf8");
 assert.ok(ui.includes("Existing template &amp; actions"));
 assert.ok(ui.includes("Edit button label"));
 assert.ok(ui.includes("Edit action / remove"));
 assert.ok(ui.includes("Pause to edit full configuration"));
 assert.ok(ui.includes("g.acquisition_mode==='channel_first'?"));
 assert.ok(ui.includes("VIP conversion template · Applied"));
 assert.ok(ui.includes("owner&&editable&&!applied"));
 assert.ok(ui.includes("if(applied){byId('growthSavedActions').scrollIntoView"));
 assert.ok(ui.includes("if(!owner||!editable)"));
 assert.ok(ui.includes("growthRepeatBehavior"));
 assert.ok(ui.includes("growthMenuPrompt"));
 assert.ok(ui.includes("expectedLabel:a.label"));
 assert.ok(ui.includes("'/label'"));
 assert.ok(ui.includes("data-growth-manage-action"));
});

test("content action sends once per revision, refers to the confirmed original and supports resend",async()=>{
 const {db,adapter}=await fixture(),calls=[],at=Math.floor(Date.now()/1000)-10;
 db.exec("INSERT INTO growth_contacts(id,customer_id,assistant_id,campaign_id,telegram_user_id,private_chat_id,reachability,created_at,updated_at) VALUES ('ct','c','a','g','456','456','eligible',1,1); INSERT INTO growth_actions(id,customer_id,assistant_id,campaign_id,action_key,label,kind,config_json,created_at) VALUES ('act','c','a','g','info','Info','content','{\"contentId\":\"content\"}',1)");
 const {handleGrowthPrivateAction}=await import("../src/growth/actions.ts");
 const msg={chat:{type:"private",id:456},from:{id:456},date:at,text:"/start g_info"};
 const deps={token:"test",call:async(_t,m,b)=>{calls.push([m,b]);return {ok:true,result:{message_id:42}}}};
 const run=async id=>assert.equal(await handleGrowthPrivateAction(adapter,"c","a",msg,String(id),deps),true);
 await run(51);await run(52);
 assert.equal(calls.filter(([m,b])=>m==="sendMessage"&&b.text==="Welcome").length,1);
 assert.equal(calls.find(([m,b])=>b.reply_parameters)?.[1].reply_parameters.message_id,42);
 db.exec("UPDATE growth_content SET text='Updated' WHERE id='content'");
 await run(53);assert.ok(calls.some(([m,b])=>m==="sendMessage"&&b.text==="Updated"));
 db.prepare("UPDATE growth_actions SET config_json=? WHERE id='act'").run(JSON.stringify({contentId:"content",repeatBehavior:"resend",menuPrompt:""}));
 await run(54);await run(55);
 assert.equal(calls.filter(([m,b])=>m==="sendMessage"&&b.text==="Updated").length,3);
 db.close();
});
test("direct resource accepts no content but rejects missing or unsafe URL",async()=>{
 const {db,adapter}=await fixture();db.exec("UPDATE growth_campaigns SET status='paused'");
 const {handleGrowthCampaignApi}=await import("../src/growth/config.ts");
 const {actionMarkup}=await import("../src/growth/acquisition.ts");
 const owner={customerId:"c",userId:"owner",role:"owner"},deps={getToken:async()=>null,register:async()=>false};
 const input={key:"resource",label:"Open group",kind:"content",openResourceDirectly:true,resourceUrl:"https://t.me/example_group",contentId:""};
 const invoke=body=>handleGrowthCampaignApi(new Request("https://example.test/api/growth/campaigns/g/actions",{method:"POST",body:JSON.stringify(body)}),adapter,owner,deps);
 assert.equal((await invoke({...input,resourceUrl:"http://example.com"})).status,400);
 assert.equal((await invoke({...input,openResourceDirectly:false,resourceLabel:"Open group"})).status,404);
 assert.equal((await invoke(input)).status,201);
 const cfg=JSON.parse(db.prepare("SELECT config_json FROM growth_actions WHERE action_key='resource'").get().config_json);
 assert.equal(cfg.contentId,undefined);
 const markup=await actionMarkup(adapter,{customer_id:"c",assistant_id:"a",campaign_id:"g",welcome_mode:"reply",verified_bot_username:"ExampleBot",welcome_action_keys_json:'["resource"]'});
 assert.equal(markup.inline_keyboard[0][0].url,input.resourceUrl);
 db.close();
});

test("ambiguous content send and concurrent clicks do not replay the same revision",async()=>{
 const {db,adapter}=await fixture(),at=Math.floor(Date.now()/1000)-10,calls=[];
 db.exec("INSERT INTO growth_contacts(id,customer_id,assistant_id,campaign_id,telegram_user_id,private_chat_id,reachability,created_at,updated_at) VALUES ('ct','c','a','g','456','456','eligible',1,1); INSERT INTO growth_actions(id,customer_id,assistant_id,campaign_id,action_key,label,kind,config_json,created_at) VALUES ('act','c','a','g','info','Info','content','{\"contentId\":\"content\"}',1)");
 const {handleGrowthPrivateAction}=await import("../src/growth/actions.ts");
 const msg={chat:{type:"private",id:456},from:{id:456},date:at,text:"/start g_info"};
 let release,started;
 const entered=new Promise(resolve=>{started=resolve}),hold=new Promise(resolve=>{release=resolve});
 const deps={token:"test",call:async(_t,m,b)=>{calls.push([m,b]);started();await hold;return {ok:false,transportUnknown:true}}};
 const run=id=>handleGrowthPrivateAction(adapter,"c","a",msg,String(id),deps);
 const first=run(51);await entered;
 try{assert.equal(await run(52),true);assert.equal(calls.length,1)}finally{release()}
 assert.equal(await first,true);
 assert.equal(await run(53),true);
 assert.equal(calls.length,1);
 assert.equal(db.prepare("SELECT status FROM growth_action_events WHERE telegram_update_id='51'").get().status,"unknown");
 db.close();
});

test("current inline campaign menu follows delivered content and its repeat reference",async()=>{
 const {db,adapter}=await fixture(),calls=[],at=Math.floor(Date.now()/1000)-10;
 const keys=["tplvip_","tplinfo_","tplreviews_"].map(x=>x+"c".repeat(32));
 db.exec("INSERT INTO growth_contacts(id,customer_id,assistant_id,campaign_id,telegram_user_id,private_chat_id,reachability,created_at,updated_at) VALUES ('ct','c','a','g','456','456','eligible',1,1)");
 const insert=db.prepare("INSERT INTO growth_actions(id,customer_id,assistant_id,campaign_id,action_key,label,kind,config_json,created_at) VALUES (?,'c','a','g',?,?,?,?,1)");
 insert.run("info",keys[1],"Learn","content",JSON.stringify({contentId:"content",resourceLink:{url:"https://example.test/learn",label:"Read more"}}));
 insert.run("reviews",keys[2],"Reviews","content",JSON.stringify({openResourceDirectly:true,resourceLink:{url:"https://example.test/reviews",label:"Reviews"}}));
 insert.run("vip",keys[0],"Join VIP","menu",JSON.stringify({message:"Choose",actionKeys:[keys[1]],hideForVipMembers:true}));
 db.prepare("UPDATE growth_campaign_settings SET welcome_mode='reply',welcome_action_keys_json=?").run(JSON.stringify(keys));
 const {handleGrowthPrivateAction}=await import("../src/growth/actions.ts");
 const msg={chat:{type:"private",id:456},from:{id:456},date:at,text:"/start g_"+keys[1]};
 const deps={token:"test",call:async(_t,m,b)=>{calls.push([m,b]);return {ok:true,result:m==="getChatMember"?{status:"member"}:m==="getMyCommands"?[]:m==="sendMessage"?{message_id:42}:true}}};
 await handleGrowthPrivateAction(adapter,"c","a",msg,"51",deps);
 await handleGrowthPrivateAction(adapter,"c","a",msg,"52",deps);
 const messages=calls.filter(([m])=>m==="sendMessage");
 assert.equal(messages.length,2);
 assert.equal(messages[0][1].text,"Welcome");
 assert.equal(messages[1][1].reply_parameters.message_id,42);
 for(const [,b] of messages){
  const buttons=b.reply_markup.inline_keyboard.flat();
  assert.deepEqual(buttons.map(x=>x.text),["Read more","Learn","Reviews"]);
  assert.equal(buttons[2].url,"https://example.test/reviews");
  assert.ok(!buttons.some(x=>x.text==="Join VIP"));
 }
 db.close();
});


test("configured four-button welcome keeps free channel inside the menu, not the main keyboard",async()=>{
 const {db,adapter}=await fixture(),calls=[],at=Math.floor(Date.now()/1000)-10;
 const keys=["info","reviews","vip","menu"],labels=["Information","Reviews","VIP","Menu"];
 for(let i=0;i<3;i++)db.prepare("INSERT INTO growth_actions(id,customer_id,assistant_id,campaign_id,action_key,label,kind,config_json,created_at) VALUES (?,'c','a','g',?,?,'content',?,1)").run("action"+i,keys[i],labels[i],JSON.stringify({contentId:"content"}));
 db.prepare("INSERT INTO growth_actions(id,customer_id,assistant_id,campaign_id,action_key,label,kind,config_json,created_at) VALUES ('menu-action','c','a','g','menu','Menu','menu',?,1)").run(JSON.stringify({actionKeys:["info","reviews"],message:"Choose"}));
 db.prepare("UPDATE growth_campaign_settings SET welcome_mode='reply',welcome_action_keys_json=?").run(JSON.stringify(keys));
 const deps={now:()=>at,token:"test",getToken:async()=>"test",call:async(_t,m,b)=>{calls.push([m,b]);return {ok:true,result:m==="sendMessage"?{message_id:5}:true}}};
 await ingestGrowthJoin(adapter,"c","a",event(-100111,at),deps);
 const welcome=calls.find(([m])=>m==="sendMessage")[1];
 assert.deepEqual(welcome.reply_markup.inline_keyboard.flat().map(x=>x.text),labels);
 const {handleGrowthPrivateAction}=await import("../src/growth/actions.ts");
 const msg={chat:{type:"private",id:456},from:{id:456},date:at+1,text:"/start g_menu"};
 assert.equal(await handleGrowthPrivateAction(adapter,"c","a",msg,"701",deps),true);
 const menu=calls.at(-1)[1].reply_markup.inline_keyboard.flat().map(x=>x.text);
 assert.deepEqual(menu,["Information","Reviews","Main Menu","Join Free Channel"]);
 assert.equal(await handleGrowthPrivateAction(adapter,"c","a",{...msg,date:at+2,text:"/start g_info"},"702",deps),true);
 const content=calls.at(-1)[1].reply_markup;
 assert.ok(!JSON.stringify(content).includes("Join Free Channel"));
 const {growthWelcomeChannelMarkup}=await import("../src/growth/acquisition.ts");
 const base={campaign_id:"g",verified_bot_username:"ExampleBot"};
 assert.equal(growthWelcomeChannelMarkup(base,{keyboard:[[{text:"Info"}]]}).keyboard.length,2);
 assert.equal(growthWelcomeChannelMarkup({...base,welcome_has_menu:1},{keyboard:[[{text:"Info"}]]}).keyboard.length,1);
 db.close();
});
