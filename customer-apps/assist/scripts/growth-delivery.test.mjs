import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { DatabaseSync } from "node:sqlite";
import { processGrowthDeliveries, reserveGrowthSend } from "../src/growth/delivery.ts";
import { normalizeSequence, enrollGrowthContact } from "../src/growth/schedule-config.ts";
async function fixture(){
 const db=new DatabaseSync(":memory:");
 db.exec(`PRAGMA foreign_keys=ON;
 CREATE TABLE customers(id TEXT PRIMARY KEY,status TEXT,automation_paused INTEGER); INSERT INTO customers VALUES ('c','active',0);
 CREATE TABLE assistants(id TEXT PRIMARY KEY,customer_id TEXT,status TEXT,automation_paused INTEGER); INSERT INTO assistants VALUES ('a','c','active',0);
 CREATE TABLE users(id TEXT PRIMARY KEY);
 CREATE TABLE feature_policy(customer_id TEXT PRIMARY KEY,telegram_enabled INTEGER,updated_at INTEGER); INSERT INTO feature_policy VALUES ('c',1,1);
 CREATE TABLE assistant_channels(customer_id TEXT,assistant_id TEXT,channel TEXT,status TEXT,external_id TEXT); INSERT INTO assistant_channels VALUES ('c','a','telegram','active','123');
 CREATE TABLE conversations(id TEXT PRIMARY KEY,customer_id TEXT,assistant_id TEXT,channel TEXT,external_conversation_id TEXT,business_connection_id TEXT);
 CREATE TABLE human_approval_requests(id TEXT PRIMARY KEY,customer_id TEXT,assistant_id TEXT,conversation_id TEXT,requested_by TEXT,kind TEXT,evidence_message_ids_json TEXT,status TEXT,decided_by_user_id TEXT,decided_at INTEGER,expires_at INTEGER);
 CREATE TABLE human_approval_audit(id TEXT PRIMARY KEY,customer_id TEXT,assistant_id TEXT,approval_id TEXT,actor_user_id TEXT,action TEXT,created_at INTEGER);`);
 for(const name of ["0060_growth_campaigns.sql","0061_growth_entitlement.sql","0062_growth_campaign_settings.sql","0063_growth_acquisition.sql","0064_growth_actions.sql","0065_growth_transport_safety.sql","0066_growth_delivery.sql","0067_growth_vip_applications.sql","0068_growth_vip_review.sql"])db.exec(await readFile(new URL("../migrations/"+name,import.meta.url),"utf8"));
 db.exec(`UPDATE feature_policy SET growth_campaigns_enabled=1;
 INSERT INTO growth_assistant_policies(assistant_id,customer_id,enabled,updated_at) VALUES ('a','c',1,1);
 INSERT INTO growth_campaigns(id,customer_id,assistant_id,name,status,general_chat_id,vip_chat_id,created_at,updated_at) VALUES ('g','c','a','Test','active','-100111','-100222',1,1);`);
 db.exec(`INSERT INTO growth_content(id,customer_id,assistant_id,campaign_id,kind,text,created_at) VALUES ('content','c','a','g','text','Welcome',1);
 INSERT INTO growth_campaign_settings(campaign_id,customer_id,assistant_id,verified_bot_id,verified_bot_username,verified_at,welcome_content_id,updated_at) VALUES ('g','c','a','123','ExampleBot',1,'content',1);
 INSERT INTO growth_contacts(id,customer_id,assistant_id,campaign_id,telegram_user_id,private_chat_id,reachability,consent_state,vip_membership,created_at,updated_at) VALUES ('ct','c','a','g','456','456','eligible','granted','unknown',1,1);
 INSERT INTO growth_sequences(id,customer_id,assistant_id,campaign_id,sequence_key,version,name,created_at) VALUES ('sq','c','a','g','welcome',1,'Welcome',1);
 INSERT INTO growth_steps(id,customer_id,assistant_id,campaign_id,sequence_key,version,step_number,delay_seconds,content_id,audience) VALUES ('s0','c','a','g','welcome',1,0,0,'content','non_vip'),('s1','c','a','g','welcome',1,1,120,'content','non_vip');`);
 function stmt(sql,args=[]){return {
  bind(...values){return stmt(sql,values)},
  async first(){return db.prepare(sql).get(...args)??null},
  async all(){return {results:db.prepare(sql).all(...args)}},
  async run(){return {meta:{changes:Number(db.prepare(sql).run(...args).changes)}}}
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
test("VIP join, revoked consent and unknown membership suppress promotional delivery",async()=>{
 for(const variant of ["vip","optout","unknown"]){
  const {db,adapter}=await fixture(),calls=[];
  if(variant==="optout")db.exec("UPDATE growth_contacts SET consent_state='withdrawn'");
  db.exec("INSERT INTO growth_broadcasts(id,customer_id,assistant_id,campaign_id,content_id,audience,due_at,status,created_at) VALUES ('b','c','a','g','content','non_vip',1,'scheduled',1)");
  await processGrowthDeliveries(adapter,{now:()=>1000,getToken:async()=>"token",canDeliver:async()=>true,call:async(_t,m)=>{calls.push(m);return variant==="vip"?{ok:true,result:{status:"member"}}:{ok:false,transportUnknown:true}}});
  assert.equal(calls.includes("sendMessage"),false);
  if(variant!=="optout")assert.equal(db.prepare("SELECT status FROM growth_deliveries").get().status,"suppressed");
  db.close();
 }
});
test("per-bot budget is bounded and sequence validation rejects unsafe values",async()=>{
 const {db,adapter}=await fixture();
 for(let i=0;i<4;i++)assert.equal(await reserveGrowthSend(adapter,"123",1000),true);
 assert.equal(await reserveGrowthSend(adapter,"123",1000),false);
 assert.equal(await reserveGrowthSend(adapter,"123",1060),true);
 assert.throws(()=>normalizeSequence({key:"x",name:"Test",steps:[{contentId:"c",audience:"all",delaySeconds:-1}]}));
 db.close();
});
