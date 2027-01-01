import { handleGrowthAudienceApi } from "../src/growth/audience.ts";
import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { DatabaseSync } from "node:sqlite";
import { processGrowthDeliveries, reserveGrowthSend, growthDeliveryLimits } from "../src/growth/delivery.ts";
import { normalizeSequence, enrollGrowthContact, normalizeScheduledActions, handleGrowthScheduleApi } from "../src/growth/schedule-config.ts";
async function fixture(){
 const db=new DatabaseSync(":memory:");
 db.exec(`PRAGMA foreign_keys=ON;
 CREATE TABLE customers(id TEXT PRIMARY KEY,status TEXT,automation_paused INTEGER); INSERT INTO customers VALUES ('c','active',0);
 CREATE TABLE assistants(id TEXT PRIMARY KEY,customer_id TEXT,status TEXT,automation_paused INTEGER); INSERT INTO assistants VALUES ('a','c','active',0);
 CREATE TABLE users(id TEXT PRIMARY KEY);
 CREATE TABLE audit_events(id TEXT PRIMARY KEY,actor_type TEXT,actor_id TEXT,customer_id TEXT,action TEXT,target_type TEXT,target_id TEXT,metadata_json TEXT,created_at INTEGER);
 CREATE TABLE feature_policy(customer_id TEXT PRIMARY KEY,telegram_enabled INTEGER,updated_at INTEGER); INSERT INTO feature_policy VALUES ('c',1,1);
 CREATE TABLE assistant_channels(customer_id TEXT,assistant_id TEXT,channel TEXT,status TEXT,external_id TEXT); INSERT INTO assistant_channels VALUES ('c','a','telegram','active','123');
 CREATE TABLE conversations(id TEXT PRIMARY KEY,customer_id TEXT,assistant_id TEXT,channel TEXT,external_conversation_id TEXT,business_connection_id TEXT);
 CREATE TABLE human_approval_requests(id TEXT PRIMARY KEY,customer_id TEXT,assistant_id TEXT,conversation_id TEXT,requested_by TEXT,kind TEXT,evidence_message_ids_json TEXT,status TEXT,decided_by_user_id TEXT,decided_at INTEGER,expires_at INTEGER);
 CREATE TABLE human_approval_audit(id TEXT PRIMARY KEY,customer_id TEXT,assistant_id TEXT,approval_id TEXT,actor_user_id TEXT,action TEXT,created_at INTEGER);`);
 for(const name of ["0060_growth_campaigns.sql","0061_growth_entitlement.sql","0062_growth_campaign_settings.sql","0063_growth_acquisition.sql","0064_growth_actions.sql","0065_growth_transport_safety.sql","0066_growth_delivery.sql","0067_growth_vip_applications.sql","0068_growth_vip_review.sql","0073_growth_audience_indexes.sql","0074_growth_schedule_actions.sql","0076_growth_delivery_fairness.sql","0070_growth_activation_safety.sql","0072_growth_activation.sql","0079_growth_configuration_integrity.sql","0080_growth_upstream_qualification.sql","0081_growth_studio_sync.sql","0092_growth_content_action_reuse.sql"])db.exec(await readFile(new URL("../migrations/"+name,import.meta.url),"utf8"));
 db.exec(`UPDATE feature_policy SET growth_campaigns_enabled=1;
 INSERT INTO growth_assistant_policies(assistant_id,customer_id,enabled,updated_at) VALUES ('a','c',1,1);
 INSERT INTO growth_campaigns(id,customer_id,assistant_id,name,status,general_chat_id,vip_chat_id,created_at,updated_at) VALUES ('g','c','a','Test','active','-100111','-100222',1,1);`);
 db.exec(`INSERT INTO growth_content(id,customer_id,assistant_id,campaign_id,kind,text,created_at) VALUES ('content','c','a','g','text','Welcome',1);
 INSERT INTO growth_campaign_settings(campaign_id,customer_id,assistant_id,verified_bot_id,verified_bot_username,verified_at,welcome_content_id,updated_at) VALUES ('g','c','a','123','ExampleBot',1,'content',1);
 INSERT INTO growth_contacts(id,customer_id,assistant_id,campaign_id,telegram_user_id,private_chat_id,reachability,consent_state,vip_membership,created_at,updated_at) VALUES ('ct','c','a','g','456','456','eligible','granted','unknown',1,1);
 INSERT INTO growth_sequences(id,customer_id,assistant_id,campaign_id,sequence_key,version,name,created_at) VALUES ('sq','c','a','g','welcome',1,'Welcome',1);
 INSERT INTO growth_steps(id,customer_id,assistant_id,campaign_id,sequence_key,version,step_number,delay_seconds,content_id,audience) VALUES ('s0','c','a','g','welcome',1,0,0,'content','non_vip'),('s1','c','a','g','welcome',1,1,120,'content','non_vip');`);
 // Cache identical SQLite statements in this synthetic adapter. No production cache or
 // D1 behavior is simulated by this; it avoids re-parsing identical SQL thousands of times.
 const prepared=new Map();
 function getPrepared(sql){if(!prepared.has(sql))prepared.set(sql,db.prepare(sql));return prepared.get(sql)}
 function stmt(sql,args=[]){return {
  bind(...values){return stmt(sql,values)},
  async first(){return getPrepared(sql).get(...args)??null},
  async all(){return {results:getPrepared(sql).all(...args)}},
  async run(){return {meta:{changes:Number(getPrepared(sql).run(...args).changes)}}}
 }}
 const adapter={prepare:stmt,async batch(stmts){db.exec("BEGIN");try{const out=[];for(const s of stmts)out.push(await s.run());db.exec("COMMIT");return out}catch(e){db.exec("ROLLBACK");throw e}}};
 return {db,adapter};
}
const scope={customerId:"c",assistantId:"a",campaignId:"g",contactId:"ct"};
test("lazy sequence sends only next step; unknown VIP reconciles; repeated ticks do not resend",async()=>{
 const {db,adapter}=await fixture(),calls=[];let at=1000;
 const deps={now:()=>at,getToken:async()=>"token",canDeliver:async()=>true,call:async(_t,m)=>{calls.push(m);return {ok:true,result:m==="getChatMember"?{status:"left"}:{message_id:9}}}};
 assert.equal(await enrollGrowthContact(adapter,scope,"welcome",1,at),true);
 assert.equal(await enrollGrowthContact(adapter,scope,"welcome",1,at),false);
 await processGrowthDeliveries(adapter,deps);await processGrowthDeliveries(adapter,deps);
 assert.deepEqual(calls,["getChatMember","sendMessage"]);
 assert.equal(db.prepare("SELECT COUNT(*) n FROM growth_deliveries").get().n,1);
 at=1121;await processGrowthDeliveries(adapter,deps);
 assert.deepEqual(calls,["getChatMember","sendMessage","sendMessage"]);
 db.close();
});
test("broadcast cursor and unknown outcome do not duplicate sends",async()=>{
 const {db,adapter}=await fixture(),calls=[];
 db.exec("INSERT INTO growth_broadcasts(id,customer_id,assistant_id,campaign_id,content_id,audience,due_at,status,created_at) VALUES ('b','c','a','g','content','all',1,'scheduled',1)");
 const deps={now:()=>1000,getToken:async()=>"token",canDeliver:async()=>true,call:async(_t,m)=>{calls.push(m);return {ok:false,transportUnknown:true}}};
 await processGrowthDeliveries(adapter,deps);await processGrowthDeliveries(adapter,deps);
 assert.deepEqual(calls,["sendMessage"]);
 assert.equal(db.prepare("SELECT status FROM growth_deliveries").get().status,"unknown");
 assert.equal(db.prepare("SELECT status FROM growth_broadcasts").get().status,"completed");
 db.close();
});
test("VIP membership, revoked qualification and unresolved lookups never send non-VIP promotions",async()=>{
 for(const variant of ["vip","optout","unknown"]){
  const {db,adapter}=await fixture(),calls=[];let at=1000;
  if(variant==="optout")db.exec("UPDATE growth_contacts SET consent_state='withdrawn'");
  db.exec("INSERT INTO growth_broadcasts(id,customer_id,assistant_id,campaign_id,content_id,audience,due_at,status,created_at) VALUES ('b','c','a','g','content','non_vip',1,'scheduled',1)");
  const deps={now:()=>at,getToken:async()=>"token",canDeliver:async()=>true,call:async(_t,m)=>{calls.push(m);return variant==="vip"?{ok:true,result:{status:"member"}}:{ok:false,transportUnknown:true}}};
  await processGrowthDeliveries(adapter,deps);
  if(variant==="unknown"){
   assert.equal(db.prepare("SELECT status FROM growth_deliveries").get().status,"scheduled");
   for(let i=0;i<3;i++){at+=60;await processGrowthDeliveries(adapter,deps)}
   assert.equal(calls.length,4);
   assert.equal(db.prepare("SELECT last_error FROM growth_deliveries").get().last_error,"vip_membership_unconfirmed");
  }
  assert.equal(calls.includes("sendMessage"),false);
  if(variant!=="optout")assert.equal(db.prepare("SELECT status FROM growth_deliveries").get().status,"suppressed");
  db.close();
 }
});
test("temporary VIP lookup failure retries then sends exactly once when Telegram confirms non-VIP",async()=>{
 const {db,adapter}=await fixture(),calls=[];let at=1000,lookups=0;
 db.exec("INSERT INTO growth_broadcasts(id,customer_id,assistant_id,campaign_id,content_id,audience,due_at,status,created_at) VALUES ('b','c','a','g','content','non_vip',1,'scheduled',1)");
 const deps={now:()=>at,getToken:async()=>"token",canDeliver:async()=>true,call:async(_t,m,b)=>{
  calls.push(m);
  if(m==="getChatMember"){assert.equal(b.user_id,456);assert.equal(b.chat_id,"-100222");return ++lookups===1?{ok:false,transportUnknown:true}:{ok:true,result:{status:"left"}}}
  return {ok:true,result:{message_id:9}};
 }};
 await processGrowthDeliveries(adapter,deps);
 assert.equal(db.prepare("SELECT status FROM growth_deliveries").get().status,"scheduled");
 assert.equal(db.prepare("SELECT vip_membership FROM growth_contacts").get().vip_membership,"unknown");
 at+=59;await processGrowthDeliveries(adapter,deps);assert.equal(lookups,1);
 at++;await processGrowthDeliveries(adapter,deps);await processGrowthDeliveries(adapter,deps);
 assert.equal(db.prepare("SELECT vip_membership FROM growth_contacts").get().vip_membership,"not_member");
 assert.equal(db.prepare("SELECT status FROM growth_deliveries").get().status,"sent");
 assert.deepEqual(calls,["getChatMember","getChatMember","sendMessage"]);
 db.close();
});
test("a newer VIP webhook wins over an in-flight non-member lookup",async()=>{
 const {db,adapter}=await fixture(),calls=[];
 db.exec("INSERT INTO growth_broadcasts(id,customer_id,assistant_id,campaign_id,content_id,audience,due_at,status,created_at) VALUES ('b','c','a','g','content','non_vip',1,'scheduled',1)");
 await processGrowthDeliveries(adapter,{now:()=>1000,getToken:async()=>"token",canDeliver:async()=>true,call:async(_t,m)=>{
  calls.push(m);
  if(m==="getChatMember"){db.exec("UPDATE growth_contacts SET vip_membership='joined',vip_membership_at=1000,vip_event_id=5");return {ok:true,result:{status:"left"}}}
  return {ok:true,result:{message_id:9}};
 }});
 assert.deepEqual(calls,["getChatMember"]);
 assert.equal(db.prepare("SELECT vip_membership FROM growth_contacts").get().vip_membership,"joined");
 assert.equal(db.prepare("SELECT last_error FROM growth_deliveries").get().last_error,"vip_member_excluded");
 db.close();
});
test("per-bot budget is bounded and sequence validation rejects unsafe values",async()=>{
 const {db,adapter}=await fixture();
 for(let i=0;i<4;i++)assert.equal(await reserveGrowthSend(adapter,"123",1000),true);
 assert.equal(await reserveGrowthSend(adapter,"123",1000),false);
 assert.equal(await reserveGrowthSend(adapter,"123",1060),true);
 assert.throws(()=>normalizeSequence({key:"x",name:"Test",steps:[{contentId:"c",audience:"all",delaySeconds:-1}]}));
 db.close();
});

test("contact pagination and explicit bounded backfill are scoped and idempotent",async()=>{
 const {db,adapter}=await fixture();
 for(let i=0;i<65;i++)db.prepare("INSERT INTO growth_contacts(id,customer_id,assistant_id,campaign_id,telegram_user_id,private_chat_id,reachability,consent_state,created_at,updated_at) VALUES (?,'c','a','g',?,?,'eligible',?,1,1)").run("lead"+String(i).padStart(3,"0"),String(1000+i),String(1000+i),i===0?"withdrawn":"granted");
 const row={id:"g",customer_id:"c",assistant_id:"a",status:"active"},owner={customerId:"c",userId:"owner",role:"owner"};
 const req=(action,after="",session=owner)=>handleGrowthAudienceApi(new Request("https://example.test/contacts?after="+after),adapter,session,row,["api","growth","campaigns","g",action]);
 const first=await (await req("contacts")).json();assert.equal(first.contacts.length,50);assert.ok(first.nextCursor);
 const second=await (await req("contacts",first.nextCursor)).json();assert.equal(second.contacts.length,16);assert.equal(second.nextCursor,null);
 assert.equal((await req("contacts","",{...owner,customerId:"other"})).status,403);
 const summary=await (await req("audience-summary")).json();assert.equal(summary.counts.captured,66);assert.equal(summary.counts.messaging_candidates,65);
 const enroll=(after="",session=owner)=>handleGrowthAudienceApi(new Request("https://example.test/enroll",{method:"POST",body:JSON.stringify({sequenceKey:"welcome",version:1,after,confirmed:true})}),adapter,session,row,["api","growth","campaigns","g","enroll-existing"]);
 assert.equal((await enroll("",{...owner,role:"admin"})).status,403);
 const b=await (await enroll()).json();assert.equal(b.scanned,50);assert.equal(b.enrolled,49);
 assert.equal((await (await enroll()).json()).enrolled,0);
 assert.equal((await (await enroll(b.nextCursor)).json()).enrolled,16);
 assert.equal(db.prepare("SELECT COUNT(*) n FROM growth_enrollments").get().n,65);
 db.close();
});

test("scheduled buttons preserve scoped actions in both broadcasts and sequence deliveries",async()=>{
 const {db,adapter}=await fixture(),calls=[];
 db.exec("INSERT INTO growth_actions(id,customer_id,assistant_id,campaign_id,action_key,label,kind,config_json,created_at) VALUES ('action','c','a','g','admin','Chat with admin','url','{"+'"url":"https://t.me/ExampleAdmin"'+"}',1)");
 assert.throws(()=>normalizeScheduledActions({actionMode:"reply",actionKeys:["admin"]}));
 assert.throws(()=>normalizeScheduledActions({actionKeys:["admin","admin"]}));
 const row={id:"g",customer_id:"c",assistant_id:"a",status:"active",verified_bot_id:"123",verified_bot_username:"ExampleBot"},session={customerId:"c",userId:"owner",role:"owner"};
 const timestamp=Math.floor(Date.now()/1000);
 const broadcast=async keys=>handleGrowthScheduleApi(new Request("https://example.test/broadcasts",{method:"POST",body:JSON.stringify({contentId:"content",audience:"all",dueAt:timestamp,actionMode:"callback",actionKeys:keys})}),adapter,session,row,["api","growth","campaigns","g","broadcasts"]);
 assert.equal((await broadcast(["missing"])).status,400);
 assert.equal((await broadcast(["admin"])).status,201);
 const deps={now:()=>timestamp,getToken:async()=>"token",canDeliver:async()=>true,call:async(_t,m,b)=>{calls.push([m,b]);return {ok:true,result:m==="getChatMember"?{status:"left"}:{message_id:1}}}};
 await processGrowthDeliveries(adapter,deps);
 assert.equal(calls[0][1].reply_markup.inline_keyboard[0][0].url,"https://t.me/ExampleAdmin");
 db.exec("UPDATE growth_steps SET action_mode='deep_link',action_keys_json='[\"admin\"]' WHERE step_number=0");
 await enrollGrowthContact(adapter,scope,"welcome",1,timestamp);
 await processGrowthDeliveries(adapter,deps);
 assert.equal(calls.filter(c=>c[0]==="sendMessage").length,2);
 assert.equal(calls.filter(c=>c[0]==="sendMessage")[1][1].reply_markup.inline_keyboard[0][0].url,"https://t.me/ExampleAdmin");
 db.close();
});

test("broadcast pilot handles 121 known contacts with bounded per-tick sends and no duplicate recipients",async()=>{
 const {db,adapter}=await fixture();
 for(let i=0;i<120;i++)db.prepare("INSERT INTO growth_contacts(id,customer_id,assistant_id,campaign_id,telegram_user_id,private_chat_id,reachability,consent_state,created_at,updated_at) VALUES (?,'c','a','g',?,?,'eligible','granted',1,1)").run("load"+String(i).padStart(3,"0"),String(10000+i),String(10000+i));
 db.exec("INSERT INTO growth_broadcasts(id,customer_id,assistant_id,campaign_id,content_id,audience,due_at,status,created_at) VALUES ('load','c','a','g','content','all',1,'scheduled',1)");
 let at=1200;const sent=new Set();let tickSends=0;
 const deps={now:()=>at,getToken:async()=>"token",canDeliver:async()=>true,call:async(_t,m,b)=>{
  assert.equal(m,"sendMessage");assert.equal(sent.has(b.chat_id),false);sent.add(b.chat_id);tickSends++;return {ok:true,result:{message_id:sent.size}};
 }};
 for(let tick=0;tick<70;tick++){
  tickSends=0;await processGrowthDeliveries(adapter,deps);assert.ok(tickSends<=4);at+=60;
  if(db.prepare("SELECT status FROM growth_broadcasts WHERE id='load'").get().status==="completed")break;
 }
 assert.equal(sent.size,121);
 assert.equal(db.prepare("SELECT COUNT(*) n FROM growth_deliveries WHERE status='sent'").get().n,121);
 assert.equal(db.prepare("SELECT status FROM growth_broadcasts WHERE id='load'").get().status,"completed");
 await processGrowthDeliveries(adapter,deps);assert.equal(sent.size,121);
 db.close();
});
test("429 cooldown is respected and revocation immediately before send suppresses delivery",async()=>{
 {
 const {db,adapter}=await fixture();let at=1200,attempts=0;
 db.exec("INSERT INTO growth_broadcasts(id,customer_id,assistant_id,campaign_id,content_id,audience,due_at,status,created_at) VALUES ('retry','c','a','g','content','all',1,'scheduled',1)");
 const deps={now:()=>at,getToken:async()=>"token",canDeliver:async()=>true,call:async()=>{attempts++;return attempts===1?{ok:false,error_code:429,parameters:{retry_after:120}}:{ok:true,result:{message_id:1}}}};
 await processGrowthDeliveries(adapter,deps);assert.equal(attempts,1);
 at+=60;await processGrowthDeliveries(adapter,deps);assert.equal(attempts,1);
 at+=60;await processGrowthDeliveries(adapter,deps);assert.equal(attempts,2);
 assert.equal(db.prepare("SELECT status FROM growth_deliveries").get().status,"sent");db.close();
 }
 {
 const {db,adapter}=await fixture();let sends=0;
 db.exec("INSERT INTO growth_broadcasts(id,customer_id,assistant_id,campaign_id,content_id,audience,due_at,status,created_at) VALUES ('race','c','a','g','content','all',1,'scheduled',1)");
 await processGrowthDeliveries(adapter,{now:()=>1200,getToken:async()=>"token",canDeliver:async()=>{db.exec("UPDATE growth_contacts SET consent_state='withdrawn'");return true},call:async()=>{sends++;return {ok:true,result:{message_id:1}}}});
 assert.equal(sends,0);assert.equal(db.prepare("SELECT status FROM growth_deliveries").get().status,"suppressed");db.close();
 }
});

test("saturated bot budget avoids redundant token retrieval, membership checks and delivery claims",async()=>{
 const {db,adapter}=await fixture();
 for(let i=0;i<19;i++)db.prepare("INSERT INTO growth_contacts(id,customer_id,assistant_id,campaign_id,telegram_user_id,private_chat_id,reachability,consent_state,created_at,updated_at) VALUES (?,'c','a','g',?,?,'eligible','granted',1,1)").run("budget"+String(i).padStart(2,"0"),String(20000+i),String(20000+i));
 db.exec("INSERT INTO growth_broadcasts(id,customer_id,assistant_id,campaign_id,content_id,audience,due_at,status,created_at) VALUES ('budget','c','a','g','content','non_vip',1,'scheduled',1)");
 let tokens=0,members=0,sends=0,at=1200;
 const deps={now:()=>at,getToken:async()=>{tokens++;return "token"},canDeliver:async()=>true,call:async(_t,m)=>{if(m==="getChatMember"){members++;return {ok:true,result:{status:"left"}}}sends++;return {ok:true,result:{message_id:sends}}}};
 await processGrowthDeliveries(adapter,deps);
 assert.deepEqual([tokens,members,sends],[4,4,4]);
 assert.equal(db.prepare("SELECT COUNT(*) n FROM growth_deliveries WHERE status='scheduled' AND attempts=0 AND last_error IS NULL").get().n,16);
 await processGrowthDeliveries(adapter,deps);
 assert.deepEqual([tokens,members,sends],[4,4,4]);
 at+=60;await processGrowthDeliveries(adapter,deps);
 assert.deepEqual([tokens,members,sends],[8,8,8]);
 db.close();
});

test("deployment tuning is bounded, defaults are unchanged and higher pilot limits are exercised without live sends",async()=>{
 assert.deepEqual(growthDeliveryLimits(),{perBot:4,perTick:10});
 assert.deepEqual(growthDeliveryLimits("0","1000"),{perBot:4,perTick:10});
 assert.deepEqual(growthDeliveryLimits("20","20"),{perBot:20,perTick:20});
 assert.deepEqual(growthDeliveryLimits("4.5","NaN"),{perBot:4,perTick:10});
 const {db,adapter}=await fixture();
 for(let i=0;i<24;i++)db.prepare("INSERT INTO growth_contacts(id,customer_id,assistant_id,campaign_id,telegram_user_id,private_chat_id,reachability,consent_state,created_at,updated_at) VALUES (?,'c','a','g',?,?,'eligible','granted',1,1)").run("tune"+String(i).padStart(2,"0"),String(30000+i),String(30000+i));
 db.exec("INSERT INTO growth_broadcasts(id,customer_id,assistant_id,campaign_id,content_id,audience,due_at,status,created_at) VALUES ('tune','c','a','g','content','all',1,'scheduled',1)");
 const sent=new Set();let at=1200;
 const deps={now:()=>at,limits:growthDeliveryLimits("20","20"),getToken:async()=>"token",canDeliver:async()=>true,call:async(_t,m,b)=>{assert.equal(m,"sendMessage");assert.equal(sent.has(b.chat_id),false);sent.add(b.chat_id);return {ok:true,result:{message_id:sent.size}}}};
 await processGrowthDeliveries(adapter,deps);assert.equal(sent.size,20);
 assert.equal(await reserveGrowthSend(adapter,"123",at,20),false);
 at+=60;await processGrowthDeliveries(adapter,deps);assert.equal(sent.size,25);
 db.close();
});

test("1,000-contact synthetic broadcast completes at bounded tuned limit with no duplicate sends",async()=>{
 const {db,adapter}=await fixture();
 const insert=db.prepare("INSERT INTO growth_contacts(id,customer_id,assistant_id,campaign_id,telegram_user_id,private_chat_id,reachability,consent_state,created_at,updated_at) VALUES (?,'c','a','g',?,?,'eligible','granted',1,1)");
 db.exec("BEGIN");for(let i=0;i<999;i++)insert.run("bulk"+String(i).padStart(4,"0"),String(40000+i),String(40000+i));db.exec("COMMIT");
 db.exec("INSERT INTO growth_broadcasts(id,customer_id,assistant_id,campaign_id,content_id,audience,due_at,status,created_at) VALUES ('bulk','c','a','g','content','all',1,'scheduled',1)");
 const recipients=new Set();let at=1200,tickSends=0,ticks=0;
 const deps={now:()=>at,limits:growthDeliveryLimits("20","20"),getToken:async()=>"token",canDeliver:async()=>true,call:async(_t,m,b)=>{assert.equal(m,"sendMessage");assert.equal(recipients.has(b.chat_id),false);recipients.add(b.chat_id);tickSends++;return {ok:true,result:{message_id:recipients.size}}}};
 for(;ticks<60;ticks++){
  tickSends=0;await processGrowthDeliveries(adapter,deps);assert.ok(tickSends<=20);at+=60;
  if(db.prepare("SELECT status FROM growth_broadcasts WHERE id='bulk'").get().status==="completed")break;
 }
 assert.equal(recipients.size,1000);
 assert.equal(db.prepare("SELECT COUNT(*) n FROM growth_deliveries WHERE status='sent'").get().n,1000);
 assert.equal(db.prepare("SELECT status FROM growth_broadcasts WHERE id='bulk'").get().status,"completed");
 db.close();
});

test("a large first campaign does not crowd a second bot out of the delivery window",async()=>{
 const {db,adapter}=await fixture();
 db.exec(`INSERT INTO customers VALUES ('c2','active',0);
 INSERT INTO assistants VALUES ('a2','c2','active',0);
 INSERT INTO feature_policy(customer_id,telegram_enabled,updated_at,growth_campaigns_enabled) VALUES ('c2',1,1,1);
 INSERT INTO assistant_channels VALUES ('c2','a2','telegram','active','999');
 INSERT INTO growth_assistant_policies(assistant_id,customer_id,enabled,updated_at) VALUES ('a2','c2',1,1);
 INSERT INTO growth_campaigns(id,customer_id,assistant_id,name,status,general_chat_id,vip_chat_id,created_at,updated_at) VALUES ('z','c2','a2','Small','active','-100333','-100444',1,1);
 INSERT INTO growth_campaign_settings(campaign_id,customer_id,assistant_id,verified_bot_id,verified_bot_username,verified_at,updated_at) VALUES ('z','c2','a2','999','SecondBot',1,1);
 INSERT INTO growth_content(id,customer_id,assistant_id,campaign_id,kind,text,created_at) VALUES ('csmall','c2','a2','z','text','Small',1);
 INSERT INTO growth_contacts(id,customer_id,assistant_id,campaign_id,telegram_user_id,private_chat_id,reachability,consent_state,created_at,updated_at) VALUES ('small','c2','a2','z','987','987','eligible','granted',1,1);
 INSERT INTO growth_deliveries(id,customer_id,assistant_id,campaign_id,contact_id,content_id,idempotency_key,due_at,created_at,updated_at) VALUES ('small-delivery','c2','a2','z','small','csmall','small',2,1,1);`);
 for(let i=0;i<25;i++){
  const id="large"+i,user=String(60000+i);
  db.prepare("INSERT INTO growth_contacts(id,customer_id,assistant_id,campaign_id,telegram_user_id,private_chat_id,reachability,consent_state,created_at,updated_at) VALUES (?,'c','a','g',?,?,'eligible','granted',1,1)").run(id,user,user);
  db.prepare("INSERT INTO growth_deliveries(id,customer_id,assistant_id,campaign_id,contact_id,content_id,idempotency_key,due_at,created_at,updated_at) VALUES (?,'c','a','g',?,'content',?,1,1,1)").run(id,id,id);
 }
 const sends=[];
 const deps={now:()=>1200,getToken:async id=>id,canDeliver:async()=>true,call:async(token,m,b)=>{sends.push([token,b.chat_id]);return {ok:true,result:{message_id:sends.length}}}};
 await processGrowthDeliveries(adapter,deps);
 assert.equal(sends.filter(x=>x[0]==="a").length,4);
 assert.deepEqual(sends.filter(x=>x[0]==="a2"),[["a2","987"]]);
 assert.equal(db.prepare("SELECT status FROM growth_deliveries WHERE id='small-delivery'").get().status,"sent");
 db.close();
});

test("10,000-contact synthetic broadcast completes at bounded tuned limit with no duplicate sends",{skip:process.env.MKETY_ASSIST_GROWTH_STRESS!=="1"},async()=>{
 const {db,adapter}=await fixture();
 const counts={first:0,all:0,run:0,batch:0};
 const wrap=s=>({bind(...args){return wrap(s.bind(...args))},async first(){counts.first++;return s.first()},async all(){counts.all++;return s.all()},async run(){counts.run++;return s.run()}});
 const measured={prepare:sql=>wrap(adapter.prepare(sql)),async batch(stmts){counts.batch++;return adapter.batch(stmts)}};
 const started=performance.now();
 const insert=db.prepare("INSERT INTO growth_contacts(id,customer_id,assistant_id,campaign_id,telegram_user_id,private_chat_id,reachability,consent_state,created_at,updated_at) VALUES (?,'c','a','g',?,?,'eligible','granted',1,1)");
 db.exec("BEGIN");for(let i=0;i<9999;i++)insert.run("bulk"+String(i).padStart(4,"0"),String(40000+i),String(40000+i));db.exec("COMMIT");
 db.exec("INSERT INTO growth_broadcasts(id,customer_id,assistant_id,campaign_id,content_id,audience,due_at,status,created_at) VALUES ('bulk','c','a','g','content','all',1,'scheduled',1)");
 const recipients=new Set();let at=1200,tickSends=0,ticks=0;
 const deps={now:()=>at,limits:growthDeliveryLimits("20","20"),getToken:async()=>"token",canDeliver:async()=>true,call:async(_t,m,b)=>{assert.equal(m,"sendMessage");assert.equal(recipients.has(b.chat_id),false);recipients.add(b.chat_id);tickSends++;return {ok:true,result:{message_id:recipients.size}}}};
 for(;ticks<520;ticks++){
  tickSends=0;await processGrowthDeliveries(measured,deps);assert.ok(tickSends<=20);at+=60;
  if(db.prepare("SELECT status FROM growth_broadcasts WHERE id='bulk'").get().status==="completed")break;
 }
 assert.equal(recipients.size,10000);
 assert.equal(db.prepare("SELECT COUNT(*) n FROM growth_deliveries WHERE status='sent'").get().n,10000);
 assert.equal(db.prepare("SELECT status FROM growth_broadcasts WHERE id='bulk'").get().status,"completed");
 console.log("growth synthetic 10000 metrics "+JSON.stringify({ticks:ticks+1,recipients:recipients.size,...counts,elapsedMs:Math.round(performance.now()-started)}));
 db.close();
});

test("a reverified replacement bot cannot inherit an already loaded token during delivery",async()=>{
 const {db,adapter}=await fixture();let sends=0;
 db.exec("INSERT INTO growth_broadcasts(id,customer_id,assistant_id,campaign_id,content_id,audience,due_at,status,created_at) VALUES ('transport-race','c','a','g','content','all',1,'scheduled',1)");
 await processGrowthDeliveries(adapter,{
  now:()=>1200,getToken:async()=>{
   // Simulate replacement, explicit owner reactivation and contact starting the new bot
   // while the old token is being fetched by the in-flight scheduler.
   db.exec("UPDATE assistant_channels SET external_id='999'; UPDATE growth_assistant_policies SET enabled=1; UPDATE growth_campaigns SET status='active'; UPDATE growth_campaign_settings SET verified_bot_id='999',verified_at=1200; UPDATE growth_contacts SET private_chat_id='456',reachability='eligible';");
   return "old-token";
  },canDeliver:async()=>true,call:async()=>{sends++;return {ok:true,result:{message_id:1}}}
 });
 assert.equal(sends,0);
 assert.equal(db.prepare("SELECT status FROM growth_deliveries").get().status,"suppressed");
 db.close();
});

test("delivery diagnostics distinguish no recipients from sent broadcasts and show actual enrollment",async()=>{
 const {db,adapter}=await fixture();
 db.exec("UPDATE growth_contacts SET consent_state='unknown'; INSERT INTO growth_broadcasts(id,customer_id,assistant_id,campaign_id,content_id,audience,due_at,status,created_at) VALUES ('b','c','a','g','content','all',1,'scheduled',1)");
 const deps={now:()=>1000,getToken:async()=>"test",canDeliver:async()=>true,call:async()=>({ok:true,result:{message_id:3}})};
 await processGrowthDeliveries(adapter,deps);
 const session={customerId:"c",userId:"owner",role:"owner"},row={customer_id:"c",assistant_id:"a",id:"g",status:"active"};
 const summary=async()=>await (await handleGrowthScheduleApi(new Request("https://example.test/delivery-summary"),adapter,session,row,["api","growth","campaigns","g","delivery-summary"])).json();
 const empty=await summary();assert.equal(empty.audience.reachable,1);assert.equal(empty.audience.updates_not_enabled,1);assert.equal(empty.audience.eligible,0);
 assert.equal(empty.broadcasts[0].status,"completed");assert.equal(empty.broadcasts[0].recipients,0);assert.equal(empty.broadcasts[0].sent,0);
 db.exec("UPDATE growth_contacts SET consent_state='granted'; UPDATE growth_campaign_settings SET auto_sequence_key='welcome',auto_sequence_version=1; INSERT INTO growth_broadcasts(id,customer_id,assistant_id,campaign_id,content_id,audience,due_at,status,created_at) VALUES ('b2','c','a','g','content','all',1,'scheduled',2)");
 await enrollGrowthContact(adapter,scope,"welcome",1,1000);
 await processGrowthDeliveries(adapter,deps);
 const data=await summary();assert.equal(data.audience.eligible,1);assert.equal(data.settings.auto_sequence_key,"welcome");assert.equal(data.enrollments[0].count,1);
 assert.equal(data.broadcasts[0].recipients,1);assert.equal(data.broadcasts[0].sent,1);
 db.close();
});

test("automatic conversion sequences end for VIP contacts while separate broadcasts still reach them",async()=>{
 const {db,adapter}=await fixture(),calls=[];
 db.exec("UPDATE growth_campaign_settings SET auto_sequence_key='welcome',auto_sequence_version=1; UPDATE growth_steps SET audience='all'; UPDATE growth_contacts SET vip_membership='joined',vip_membership_at=1000;");
 assert.equal(await enrollGrowthContact(adapter,scope,"welcome",1,1000),true);
 db.exec("INSERT INTO growth_broadcasts(id,customer_id,assistant_id,campaign_id,content_id,audience,due_at,status,created_at) VALUES ('b','c','a','g','content','all',1000,'scheduled',1)");
 const deps={now:()=>1000,getToken:async()=>"token",canDeliver:async()=>true,call:async(_t,m,b)=>{calls.push([m,b]);return {ok:true,result:{message_id:9}}}};
 await processGrowthDeliveries(adapter,deps);
 assert.equal(db.prepare("SELECT status FROM growth_enrollments").get().status,"converted");
 assert.equal(db.prepare("SELECT status FROM growth_deliveries WHERE enrollment_id IS NOT NULL").get().status,"suppressed");
 assert.equal(db.prepare("SELECT status FROM growth_deliveries WHERE broadcast_id='b'").get().status,"sent");
 assert.equal(calls.filter(x=>x[0]==="sendMessage").length,1);
 db.close();
});

test("broadcast edits are compare-and-set before expansion and preserve history after sending",async()=>{
 const {db,adapter}=await fixture();
 const now=Math.floor(Date.now()/1000),session={customerId:"c",userId:"owner",role:"owner"},row={id:"g",customer_id:"c",assistant_id:"a",status:"active",verified_bot_id:"123",verified_bot_username:"ExampleBot"};
 const request=(suffix,method,body)=>handleGrowthScheduleApi(new Request("https://example.test/",{method,...(body?{body:JSON.stringify(body)}:{})}),adapter,session,row,["api","growth","campaigns","g","broadcasts",...suffix]);
 const {id}=await (await request([],"POST",{contentId:"content",audience:"all",dueAt:now+600})).json();
 const edit={action:"edit",contentId:"content",audience:"non_vip",dueAt:now+1200,expectedDueAt:now+600,expectedContentId:"content",expectedAudience:"all",expectedActionMode:"callback",expectedActionKeys:"[]"};
 assert.equal((await request([id],"PATCH",edit)).status,200);
 assert.equal((await request([id],"PATCH",edit)).status,409);
 assert.equal(db.prepare("SELECT due_at FROM growth_broadcasts").get().due_at,now+1200);
 const calls=[];
 await processGrowthDeliveries(adapter,{now:()=>now+1200,getToken:async()=>"token",canDeliver:async()=>true,call:async(_t,m)=>{calls.push(m);return {ok:true,result:m==="getChatMember"?{status:"left"}:{message_id:9}}}});
 assert.equal(calls.filter(m=>m==="sendMessage").length,1);
 assert.equal((await request([id],"PATCH",{...edit,expectedDueAt:now+1200,expectedAudience:"non_vip"})).status,409);
 assert.equal((await request([id],"DELETE",{confirmed:true})).status,409);
 const fresh=await (await request([],"POST",{contentId:"content",audience:"all",dueAt:now+1200})).json();
 assert.equal((await request([fresh.id],"PATCH",{action:"cancel"})).status,200);
 assert.equal((await request([fresh.id],"DELETE",{confirmed:true})).status,200);
 db.exec("UPDATE growth_campaigns SET status='paused'");
 assert.equal(db.prepare("SELECT COUNT(*) n FROM growth_deliveries").get().n,1);
 assert.equal((await request([id],"DELETE",{confirmed:true})).status,200);
 assert.equal(db.prepare("SELECT COUNT(*) n FROM growth_deliveries").get().n,0);
 db.close();
});
test("sequence revision read, disable, cancel and unused removal preserve delivered records",async()=>{
 const {db,adapter}=await fixture();
 const now=Math.floor(Date.now()/1000),session={customerId:"c",userId:"owner",role:"owner"},row={id:"g",customer_id:"c",assistant_id:"a",status:"active",verified_bot_id:"123",verified_bot_username:"ExampleBot"};
 const request=(suffix,method,body)=>handleGrowthScheduleApi(new Request("https://example.test/",{method,...(body?{body:JSON.stringify(body)}:{})}),adapter,session,row,["api","growth","campaigns","g","sequences",...suffix]);
 const loaded=await (await request(["sq"],"GET")).json();assert.equal(loaded.steps.length,2);
 db.exec("UPDATE growth_campaign_settings SET auto_sequence_key='welcome',auto_sequence_version=1");
 assert.equal((await request([],"PATCH",{action:"disable_automatic",expectedKey:"welcome",expectedVersion:2})).status,409);
 assert.equal((await request([],"PATCH",{action:"disable_automatic",expectedKey:"welcome",expectedVersion:1})).status,200);
 assert.equal(await enrollGrowthContact(adapter,scope,"welcome",1,now),true);
 await processGrowthDeliveries(adapter,{now:()=>now,getToken:async()=>"token",canDeliver:async()=>true,call:async(_t,m)=>({ok:true,result:m==="getChatMember"?{status:"left"}:{message_id:9}})});
 assert.equal((await request(["sq"],"PATCH",{action:"cancel_enrollments",confirmed:true})).status,409);
 db.exec("UPDATE growth_campaigns SET status='paused'");
 assert.equal((await request(["sq"],"PATCH",{action:"cancel_enrollments",confirmed:true})).status,200);
 assert.equal(db.prepare("SELECT status FROM growth_enrollments").get().status,"cancelled");
 assert.equal(db.prepare("SELECT status FROM growth_deliveries").get().status,"sent");
 assert.equal((await request(["sq"],"DELETE",{confirmed:true})).status,409);
 db.exec("UPDATE growth_campaigns SET status='draft'");
 const created=await (await request([],"POST",{key:"unused",name:"Unused",steps:[{contentId:"content",audience:"all",delaySeconds:120}]})).json();
 assert.equal((await request([created.id],"DELETE",{confirmed:true})).status,200);
 assert.equal(db.prepare("SELECT COUNT(*) n FROM growth_steps WHERE sequence_key='unused'").get().n,0);
 db.close();
});

test("paused sequence edits replace steps atomically without allocating another version",async()=>{
 const {db,adapter}=await fixture(),at=Math.floor(Date.now()/1000);
 const session={customerId:"c",userId:"owner",role:"owner"},row={id:"g",customer_id:"c",assistant_id:"a",status:"paused",verified_bot_id:"123",verified_bot_username:"ExampleBot"};
 const call=(method,body)=>handleGrowthScheduleApi(new Request("https://example.test/",{method,body:JSON.stringify(body)}),adapter,session,row,["api","growth","campaigns","g","sequences","sq"]);
 assert.equal(await enrollGrowthContact(adapter,scope,"welcome",1,at),true);
 const body={action:"edit",confirmed:true,key:"welcome",name:"New sequence",automatic:true,steps:[{contentId:"content",audience:"all",delaySeconds:30}],expectedToken:null,restart:false};
 assert.equal((await call("PATCH",body)).status,409);
 db.exec("UPDATE growth_campaigns SET status='paused'");
 assert.equal((await call("PATCH",body)).status,409);
 assert.equal(db.prepare("SELECT COUNT(*) n FROM growth_steps").get().n,2);
 assert.equal((await call("PATCH",{...body,restart:true})).status,200);
 assert.equal(db.prepare("SELECT COUNT(*) n FROM growth_sequences").get().n,1);
 assert.equal(db.prepare("SELECT COUNT(*) n FROM growth_enrollments").get().n,0);
 assert.equal(db.prepare("SELECT COUNT(*) n FROM growth_steps").get().n,1);
 assert.equal(db.prepare("SELECT audience FROM growth_steps").get().audience,"non_vip");
 assert.equal(db.prepare("SELECT version FROM growth_sequences").get().version,1);
 assert.equal((await call("PATCH",{...body,restart:true})).status,409);
 db.exec("UPDATE growth_campaign_settings SET auto_sequence_key=NULL,auto_sequence_version=NULL");
 assert.equal((await call("DELETE",{confirmed:true,deleteHistory:true})).status,200);
 assert.equal(db.prepare("SELECT COUNT(*) n FROM growth_steps").get().n,0);
 db.close();
});

 test("upstream campaign accepts unknown status without changing it; withdrawn and temporary remain excluded",async()=>{
 const {db,adapter}=await fixture(),calls=[];
 db.exec("UPDATE growth_campaign_settings SET external_consent_enabled=1,consent_attested_at=1,auto_sequence_key='welcome',auto_sequence_version=1; UPDATE growth_contacts SET consent_state='unknown'; INSERT INTO growth_contacts(id,customer_id,assistant_id,campaign_id,telegram_user_id,private_chat_id,reachability,consent_state,created_at,updated_at) VALUES ('stopped','c','a','g','457','457','eligible','withdrawn',1,1),('temporary','c','a','g','458',NULL,'temporary','unknown',1,1);");
 assert.equal(db.prepare("SELECT COUNT(*) AS n FROM growth_enrollments").get().n,1);
 db.exec("INSERT INTO growth_broadcasts(id,customer_id,assistant_id,campaign_id,content_id,audience,due_at,status,created_at) VALUES ('b','c','a','g','content','non_vip',1000,'scheduled',1)");
 const deps={now:()=>1000,getToken:async()=> "token",canDeliver:async()=>true,call:async(_t,m,body)=>{if(m==='sendMessage')calls.push(body.chat_id);return {ok:true,result:m==='getChatMember'?{status:'left'}:{message_id:9}}}};
 await processGrowthDeliveries(adapter,deps);
 assert.deepEqual(calls,['456']);
 assert.equal(db.prepare("SELECT consent_state FROM growth_contacts WHERE id='ct'").get().consent_state,'unknown');
 db.close();
 });

test("active schedules allow unused edits and duplication without resetting existing enrollments",async()=>{
 const {db,adapter}=await fixture(),at=Math.floor(Date.now()/1000);
 const session={customerId:"c",userId:"owner",role:"owner"},row={id:"g",customer_id:"c",assistant_id:"a",status:"active",verified_bot_id:"123",verified_bot_username:"ExampleBot"};
 const request=(kind,suffix,method,body,actor=session)=>handleGrowthScheduleApi(new Request("https://example.test/",{method,...(body?{body:JSON.stringify(body)}:{})}),adapter,actor,row,["api","growth","campaigns","g",kind,...suffix]);
 const steps=[{contentId:"content",audience:"non_vip",delaySeconds:60}];
 const edit={action:"edit",confirmed:true,expectedToken:null,restart:false,key:"welcome",name:"Revised welcome",steps,automatic:false};
 assert.equal((await request("sequences",["sq"],"PATCH",edit)).status,200);
 assert.equal(db.prepare("SELECT COUNT(*) n FROM growth_steps").get().n,1);
 assert.equal(await enrollGrowthContact(adapter,scope,"welcome",1,at),true);
 const previous=db.prepare("SELECT * FROM growth_enrollments").get();
 const token=db.prepare("SELECT edit_token FROM growth_sequences WHERE id='sq'").get().edit_token;
 assert.equal((await request("sequences",["sq"],"PATCH",{...edit,expectedToken:token,restart:true})).status,409);
 assert.equal((await request("sequences",["sq"],"DELETE",{confirmed:true,deleteHistory:true})).status,409);
 const next=await request("sequences",[],"POST",{key:"welcome",name:"Version 2",steps,createVersion:true,automatic:true});
 assert.equal(next.status,201);assert.equal((await next.json()).version,2);
 assert.deepEqual(db.prepare("SELECT * FROM growth_enrollments WHERE id=?").get(previous.id),previous);
 assert.equal(db.prepare("SELECT auto_sequence_version FROM growth_campaign_settings").get().auto_sequence_version,2);
 const copy=await request("sequences",[],"POST",{key:"welcome_copy",name:"Copy",steps,automatic:false});assert.equal(copy.status,201);
 const copied=await copy.json();assert.equal(db.prepare("SELECT auto_sequence_key FROM growth_campaign_settings").get().auto_sequence_key,"welcome");
 assert.equal((await request("sequences",[copied.id],"DELETE",{confirmed:true}, {...session,role:"admin"})).status,403);
 assert.equal((await request("sequences",[copied.id],"DELETE",{confirmed:true})).status,200);
 db.close();
});
test("broadcast reuse creates a new schedule; active deletion is limited to safe states",async()=>{
 const {db,adapter}=await fixture(),at=Math.floor(Date.now()/1000);
 const session={customerId:"c",userId:"owner",role:"owner"},row={id:"g",customer_id:"c",assistant_id:"a",status:"active",verified_bot_id:"123",verified_bot_username:"ExampleBot"};
 const request=(suffix,method,body)=>handleGrowthScheduleApi(new Request("https://example.test/",{method,...(body?{body:JSON.stringify(body)}:{})}),adapter,session,row,["api","growth","campaigns","g","broadcasts",...suffix]);
 const original=await (await request([],"POST",{contentId:"content",audience:"all",dueAt:at+600})).json();
 const copy=await (await request([],"POST",{contentId:"content",audience:"all",dueAt:at+1200})).json();
 assert.notEqual(original.id,copy.id);
 assert.equal(db.prepare("SELECT due_at FROM growth_broadcasts WHERE id=?").get(original.id).due_at,at+600);
 assert.equal((await request([copy.id],"DELETE",{confirmed:true})).status,200);
 db.prepare("UPDATE growth_broadcasts SET status='processing',audience_cutoff_at=? WHERE id=?").run(at,original.id);
 assert.equal((await request([original.id],"DELETE",{confirmed:true})).status,409);
 db.prepare("UPDATE growth_broadcasts SET status='completed',expanded_at=? WHERE id=?").run(at,original.id);
 assert.equal((await request([original.id],"DELETE",{confirmed:true})).status,200);
 db.close();
});

test("all non-VIP application states remain eligible for broadcasts and conversion sequences until actual VIP join",async()=>{
 for(const state of ["awaiting_evidence","capturing","evidence_ready","review","rejected","expired","cancelled"]){
  const {db,adapter}=await fixture(),calls=[];
  db.exec("INSERT INTO conversations VALUES ('conv','c','a','telegram','456',NULL); INSERT INTO growth_vip_methods(id,customer_id,assistant_id,campaign_id,kind,name,instructions,require_photo,require_reference,created_at) VALUES ('method','c','a','g','partner_signup','New account','Send screenshot',1,0,1); UPDATE growth_contacts SET vip_membership='not_member',vip_membership_at=1000; UPDATE growth_campaign_settings SET auto_sequence_key='welcome',auto_sequence_version=1;");
  db.prepare("INSERT INTO growth_vip_applications(id,customer_id,assistant_id,campaign_id,contact_id,method_id,conversation_id,status,created_at,updated_at,expires_at) VALUES ('app','c','a','g','ct','method','conv',?,1,1,2592000)").run(state);
  assert.equal(await enrollGrowthContact(adapter,scope,"welcome",1,1000),true);
  db.exec("INSERT INTO growth_broadcasts(id,customer_id,assistant_id,campaign_id,content_id,audience,due_at,status,created_at) VALUES ('nonvip','c','a','g','content','non_vip',1000,'scheduled',1),('all','c','a','g','content','all',1000,'scheduled',1)");
  const deps={now:()=>1000,getToken:async()=>"token",canDeliver:async()=>true,call:async(_t,m,b)=>{calls.push([m,b]);return {ok:true,result:{message_id:9}}}};
  await processGrowthDeliveries(adapter,deps);
  assert.equal(calls.filter(x=>x[0]==="sendMessage").length,3,state);
  const deliveries=db.prepare("SELECT audience,status,last_error FROM growth_deliveries ORDER BY audience").all();
  assert.equal(deliveries.length,3,state);
  assert.equal(deliveries.find(x=>x.audience==="all").status,"sent",state);
  assert.ok(deliveries.filter(x=>x.audience==="non_vip").every(x=>x.status==="sent"),state);
  db.close();
 }
});

test("archived Studio content is suppressed before any Telegram request",async()=>{
 const {db,adapter}=await fixture(),calls=[];
 db.exec("UPDATE growth_content SET source_chat_id='-100333',source_message_id='42',studio_archived_at=900; INSERT INTO growth_broadcasts(id,customer_id,assistant_id,campaign_id,content_id,audience,due_at,status,created_at) VALUES ('b','c','a','g','content','all',1,'scheduled',1)");
 await processGrowthDeliveries(adapter,{now:()=>1000,getToken:async()=>{throw Error("unexpected token read")},canDeliver:async()=>true,call:async(_t,m)=>{calls.push(m);return {ok:true}}});
 assert.equal(calls.length,0);
 assert.equal(db.prepare("SELECT status FROM growth_deliveries").get().status,"suppressed");
 assert.equal(db.prepare("SELECT last_error FROM growth_deliveries").get().last_error,"studio_source_unavailable");
 db.close();
});


test("identical content in a new broadcast sends again to the still eligible non-VIP recipient only once per schedule",async()=>{
 const {db,adapter}=await fixture(),calls=[];let at=1000;
 db.exec("UPDATE growth_contacts SET vip_membership='requested',vip_membership_at=1000; INSERT INTO growth_broadcasts(id,customer_id,assistant_id,campaign_id,content_id,audience,due_at,status,created_at) VALUES ('first','c','a','g','content','non_vip',1000,'scheduled',1),('second','c','a','g','content','non_vip',1060,'scheduled',2),('third','c','a','g','content','non_vip',1120,'scheduled',3)");
 const deps={now:()=>at,getToken:async()=>"token",canDeliver:async()=>true,call:async(_t,m,b)=>{calls.push(m);return {ok:true,result:{message_id:9}}}};
 await processGrowthDeliveries(adapter,deps);await processGrowthDeliveries(adapter,deps);
 at=1060;await processGrowthDeliveries(adapter,deps);await processGrowthDeliveries(adapter,deps);
 assert.deepEqual(calls,["sendMessage","sendMessage"]);
 db.exec("UPDATE growth_contacts SET vip_membership='joined',vip_membership_at=1120");
 at=1120;await processGrowthDeliveries(adapter,deps);await processGrowthDeliveries(adapter,deps);
 assert.deepEqual(calls,["sendMessage","sendMessage"]);
 assert.deepEqual(db.prepare("SELECT broadcast_id,status FROM growth_deliveries ORDER BY broadcast_id").all().map(r=>[r.broadcast_id,r.status]),[["first","sent"],["second","sent"],["third","suppressed"]]);
 db.close();
});
