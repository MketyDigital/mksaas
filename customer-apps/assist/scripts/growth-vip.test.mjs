import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { DatabaseSync } from "node:sqlite";
import { normalizeVipMethod } from "../src/growth/vip-config.ts";
import { beginGrowthVipApplication,handleGrowthVipEvidence,parseVipEvidence } from "../src/growth/vip.ts";
import { decideHumanApproval } from "../src/human-approvals.ts";

async function fixture(){
 const db=new DatabaseSync(":memory:");
 db.exec(`PRAGMA foreign_keys=ON;
 CREATE TABLE customers(id TEXT PRIMARY KEY,status TEXT,automation_paused INTEGER); INSERT INTO customers VALUES ('c','active',0),('other','active',0);
 CREATE TABLE assistants(id TEXT PRIMARY KEY,customer_id TEXT,status TEXT,automation_paused INTEGER); INSERT INTO assistants VALUES ('a','c','active',0);
 CREATE TABLE users(id TEXT PRIMARY KEY); INSERT INTO users VALUES ('reviewer');
 CREATE TABLE feature_policy(customer_id TEXT PRIMARY KEY,telegram_enabled INTEGER,updated_at INTEGER); INSERT INTO feature_policy VALUES ('c',1,1);
 CREATE TABLE assistant_channels(customer_id TEXT,assistant_id TEXT,channel TEXT,status TEXT,external_id TEXT); INSERT INTO assistant_channels VALUES ('c','a','telegram','active','123');
 CREATE TABLE conversations(id TEXT PRIMARY KEY,customer_id TEXT,assistant_id TEXT,channel TEXT,external_conversation_id TEXT,business_connection_id TEXT);
 INSERT INTO conversations VALUES ('conv','c','a','telegram','456',NULL),('wrong','c','a','telegram','789',NULL);
 CREATE TABLE messages(id TEXT PRIMARY KEY,customer_id TEXT,assistant_id TEXT,conversation_id TEXT,role TEXT,content TEXT,created_at INTEGER);
 `);
 const migration=async name=>db.exec(await readFile(new URL("../migrations/"+name,import.meta.url),"utf8"));
 await migration("0037_human_approvals.sql");
 db.exec("ALTER TABLE human_approval_requests ADD COLUMN proposed_response TEXT; ALTER TABLE human_approval_audit ADD COLUMN actor_telegram_user_id TEXT; ALTER TABLE human_approval_audit ADD COLUMN destination_id TEXT;");
 for(const name of ["0060_growth_campaigns.sql","0061_growth_entitlement.sql","0062_growth_campaign_settings.sql","0063_growth_acquisition.sql","0064_growth_actions.sql","0065_growth_transport_safety.sql","0066_growth_delivery.sql","0067_growth_vip_applications.sql","0068_growth_vip_review.sql"])await migration(name);
 db.exec(`UPDATE feature_policy SET growth_campaigns_enabled=1;
 INSERT INTO growth_assistant_policies(assistant_id,customer_id,enabled,updated_at) VALUES ('a','c',1,1);
 INSERT INTO growth_campaigns(id,customer_id,assistant_id,name,status,general_chat_id,vip_chat_id,vip_invite_url,created_at,updated_at) VALUES ('g','c','a','Test','active','-100111','-100222','https://t.me/+example',1,1);
 INSERT INTO growth_campaign_settings(campaign_id,customer_id,assistant_id,verified_bot_id,verified_bot_username,verified_at,updated_at) VALUES ('g','c','a','123','ExampleBot',1,1);
 INSERT INTO growth_contacts(id,customer_id,assistant_id,campaign_id,telegram_user_id,private_chat_id,reachability,created_at,updated_at) VALUES ('ct','c','a','g','456','456','eligible',1,1);
 INSERT INTO growth_vip_methods(id,customer_id,assistant_id,campaign_id,kind,name,instructions,require_photo,require_reference,created_at) VALUES ('m','c','a','g','partner_signup','Deriv','Verify your account',0,1,1);
 INSERT INTO human_operations_settings(customer_id,assistant_id,approvals_enabled,updated_at) VALUES ('c','a',1,1);`);
 function stmt(sql,args=[]){return {bind(...values){return stmt(sql,values)},async first(){return db.prepare(sql).get(...args)??null},async all(){return {results:db.prepare(sql).all(...args)}},async run(){return {meta:{changes:Number(db.prepare(sql).run(...args).changes)}}}}}
 const adapter={prepare:stmt,async batch(stmts){db.exec("BEGIN");try{const out=[];for(const s of stmts)out.push(await s.run());db.exec("COMMIT");return out}catch(e){db.exec("ROLLBACK");throw e}}};
 return {db,adapter};
}
const scope={customerId:"c",assistantId:"a",campaignId:"g",contactId:"ct"};
const msg={chat:{type:"private",id:456},from:{id:456},text:"/verify reference-123"};
async function apply(db,adapter,calls){
 const deps={now:()=>1000,getToken:async()=>"token",media:{put:async()=>{throw Error("text must not use R2")}},notify:async input=>{calls.push(["notice",input.approvalId])},call:async(_t,m,b)=>{calls.push([m,b]);return {ok:true,result:{message_id:1}}}};
 assert.equal(await beginGrowthVipApplication(adapter,scope,"m","conv","456","456",deps,"token"),true);
 assert.equal(await handleGrowthVipEvidence(adapter,"c","a",msg,"99",deps,"token"),true);
 const app=db.prepare("SELECT * FROM growth_vip_applications").get();
 assert.equal(app.status,"review");
 assert.equal(app.evidence_text,"reference-123");
 assert.equal(db.prepare("SELECT status FROM growth_vip_entitlements").get().status,"pending");
 assert.equal(db.prepare("SELECT content FROM messages").get().content.includes("reference-123"),false);
 assert.equal(calls.filter(c=>c[0]==="notice").length,1);
 return app;
}
test("human decision grants only scoped VIP entitlement; evidence is not AI context",async()=>{
 const {db,adapter}=await fixture(),calls=[];
 const app=await apply(db,adapter,calls);
 assert.equal(await decideHumanApproval(adapter,{customerId:"other",assistantId:"a",approvalId:app.approval_id,actorUserId:"reviewer",decision:"approved",decisionText:"",now:1001}),false);
 assert.equal(db.prepare("SELECT status FROM growth_vip_entitlements").get().status,"pending");
 assert.equal(await decideHumanApproval(adapter,{customerId:"c",assistantId:"a",approvalId:app.approval_id,actorUserId:"reviewer",decision:"approved",decisionText:"Verified in broker dashboard",now:1001}),true);
 assert.equal(db.prepare("SELECT status FROM growth_vip_entitlements").get().status,"granted");
 assert.equal(db.prepare("SELECT status FROM growth_vip_applications").get().status,"approved");
 assert.equal(db.prepare("SELECT invite_retry_at FROM growth_vip_applications").get().invite_retry_at,1001);
 assert.equal(await decideHumanApproval(adapter,{customerId:"c",assistantId:"a",approvalId:app.approval_id,actorUserId:"reviewer",decision:"rejected",decisionText:"",now:1002}),false);
 db.close();
});
test("rejected verification never grants membership or invitation",async()=>{
 const {db,adapter}=await fixture(),app=await apply(db,adapter,[]);
 await decideHumanApproval(adapter,{customerId:"c",assistantId:"a",approvalId:app.approval_id,actorUserId:"reviewer",decision:"rejected",decisionText:"Not verified",now:1001});
 assert.equal(db.prepare("SELECT status FROM growth_vip_entitlements").get().status,"rejected");
 assert.equal(db.prepare("SELECT status FROM growth_vip_applications").get().status,"rejected");
 assert.equal(db.prepare("SELECT invite_retry_at FROM growth_vip_applications").get().invite_retry_at,null);
 db.close();
});
test("application and entitlement scope cannot be forged, and screenshot requirements are enforced",async()=>{
 const {db}=await fixture();
 assert.throws(()=>db.exec("INSERT INTO growth_vip_applications(id,customer_id,assistant_id,campaign_id,contact_id,method_id,conversation_id,created_at,updated_at,expires_at) VALUES ('bad','c','a','g','ct','m','wrong',1,1,100)"),/scope_mismatch/);
 assert.equal(parseVipEvidence(msg,{require_photo:1,require_reference:1}).valid,false);
 assert.equal(parseVipEvidence({...msg,text:"Hello"},{require_photo:0,require_reference:1}),null);
 assert.equal(parseVipEvidence({...msg,text:"",caption:"123",photo:[{file_id:"file",file_size:100}]},{require_photo:1,require_reference:1}).valid,true);
 assert.throws(()=>normalizeVipMethod({kind:"verified_purchase",name:"VIP",instructions:"Pay",requirePhoto:true,requireReference:true}));
 db.close();
});
