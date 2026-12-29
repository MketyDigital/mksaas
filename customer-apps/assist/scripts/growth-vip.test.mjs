import { processGrowthEvidenceRetention } from "../src/growth/retention.ts";
import { ingestGrowthVipJoin, processGrowthVipAccess } from "../src/growth/vip-access.ts";
import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { DatabaseSync } from "node:sqlite";
import { normalizeVipMethod, handleGrowthVipApi } from "../src/growth/vip-config.ts";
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
 CREATE TABLE audit_events(id TEXT PRIMARY KEY,actor_type TEXT,actor_id TEXT,customer_id TEXT,action TEXT,target_type TEXT,target_id TEXT,metadata_json TEXT,created_at INTEGER);
 CREATE TABLE messages(id TEXT PRIMARY KEY,customer_id TEXT,assistant_id TEXT,conversation_id TEXT,role TEXT,content TEXT,created_at INTEGER);
 `);
 const migration=async name=>db.exec(await readFile(new URL("../migrations/"+name,import.meta.url),"utf8"));
 await migration("0037_human_approvals.sql");
 db.exec("ALTER TABLE human_approval_requests ADD COLUMN proposed_response TEXT; ALTER TABLE human_approval_audit ADD COLUMN actor_telegram_user_id TEXT; ALTER TABLE human_approval_audit ADD COLUMN destination_id TEXT;");
 for(const name of ["0060_growth_campaigns.sql","0061_growth_entitlement.sql","0062_growth_campaign_settings.sql","0063_growth_acquisition.sql","0064_growth_actions.sql","0065_growth_transport_safety.sql","0066_growth_delivery.sql","0067_growth_vip_applications.sql","0068_growth_vip_review.sql","0069_growth_vip_access.sql","0070_growth_activation_safety.sql","0075_growth_evidence_purge.sql","0077_growth_evidence_retention.sql","0081_growth_studio_sync.sql","0091_growth_vip_customer_messages.sql","0092_growth_content_action_reuse.sql"])await migration(name);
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

test("known pending VIP request is fulfilled only after audited grant; shared link cannot admit strangers",async()=>{
 const {db,adapter}=await fixture(),calls=[];
 const app=await apply(db,adapter,[]);
 db.exec("UPDATE growth_campaign_settings SET vip_link_bot_id='123',vip_link_verified_at=1000");
 let at=1000;
 const deps={now:()=>at,getToken:async()=>"token",call:async(_t,m,b)=>{calls.push([m,b]);return {ok:true,result:m==="approveChatJoinRequest"?true:m==="getChatMember"?{status:"left"}:{message_id:9}}}};
 const event=user=>({update_id:user,chat_join_request:{chat:{id:-100222,type:"channel"},from:{id:user},user_chat_id:999,date:at}});
 assert.equal(await ingestGrowthVipJoin(adapter,"c","a",event(999),deps),true);
 assert.equal(await ingestGrowthVipJoin(adapter,"c","a",event(456),deps),true);
 assert.equal(calls.length,0);
 assert.equal(db.prepare("SELECT COUNT(*) n FROM growth_vip_join_requests").get().n,1);
 await decideHumanApproval(adapter,{customerId:"c",assistantId:"a",approvalId:app.approval_id,actorUserId:"reviewer",decision:"approved",decisionText:"Verified",now:1001});
 at=1001;await processGrowthVipAccess(adapter,deps);await processGrowthVipAccess(adapter,deps);
 assert.deepEqual(calls.map(c=>c[0]),["approveChatJoinRequest"]);
 assert.equal(calls[0][1].user_id,"456");
 assert.equal(db.prepare("SELECT vip_membership FROM growth_contacts").get().vip_membership,"joined");
 assert.equal(db.prepare("SELECT invite_status FROM growth_vip_applications").get().invite_status,"not_needed");
 db.close();
});
test("verified applicant receives only a bot-managed protected link, once",async()=>{
 const {db,adapter}=await fixture(),app=await apply(db,adapter,[]),calls=[];
 db.exec("UPDATE growth_campaign_settings SET vip_link_bot_id='123',vip_link_verified_at=1000");
 await decideHumanApproval(adapter,{customerId:"c",assistantId:"a",approvalId:app.approval_id,actorUserId:"reviewer",decision:"approved",decisionText:"Verified",now:1001});
 const deps={now:()=>1001,getToken:async()=>"token",call:async(_t,m,b)=>{calls.push([m,b]);return {ok:true,result:{message_id:9}}}};
 await processGrowthVipAccess(adapter,deps);await processGrowthVipAccess(adapter,deps);
 assert.deepEqual(calls.map(c=>c[0]),["sendMessage"]);
 assert.equal(calls[0][1].chat_id,"456");
 assert.equal(calls[0][1].reply_markup.inline_keyboard[0][0].url,"https://t.me/+example");
 assert.equal(db.prepare("SELECT invite_status FROM growth_vip_applications").get().invite_status,"sent");
 db.close();
});

test("owner evidence purge hides and retries storage deletion without revoking an audited approval",async()=>{
 const {db,adapter}=await fixture(),app=await apply(db,adapter,[]);
 const owner={customerId:"c",userId:"reviewer",role:"owner"},row={id:"g",customer_id:"c",assistant_id:"a",status:"active"};
 const key="growth-evidence/c/a/"+app.id+".jpg",path=["api","growth","campaigns","g","vip-applications",app.id,"evidence"];
 let fail=true,deleted=[];
 const media={delete:async k=>{deleted.push(k);if(fail)throw Error("R2 unavailable")},get:async()=>{throw Error("purge must hide evidence")}};
 const invoke=(session=owner,method="DELETE")=>handleGrowthVipApi(new Request("https://example.test/evidence",{method,...(method==="DELETE"?{body:JSON.stringify({confirmed:true,reason:"Retention request"})}:{})}),adapter,session,row,path,media);
 db.prepare("UPDATE growth_vip_applications SET evidence_r2_key=? WHERE id=?").run(key,app.id);
 assert.equal((await invoke({...owner,role:"admin"})).status,403);
 assert.equal((await invoke({...owner,customerId:"other"})).status,403);
 assert.equal((await invoke()).status,409);
 await decideHumanApproval(adapter,{customerId:"c",assistantId:"a",approvalId:app.approval_id,actorUserId:"reviewer",decision:"approved",decisionText:"Verified",now:1001});
 assert.equal((await invoke()).status,503);
 assert.equal(db.prepare("SELECT evidence_text FROM growth_vip_applications").get().evidence_text,null);
 assert.equal((await invoke(owner,"GET")).status,404);
 fail=false;assert.equal((await invoke()).status,200);assert.equal((await invoke()).status,200);
 assert.deepEqual(deleted,[key,key]);
 assert.equal(db.prepare("SELECT evidence_r2_key FROM growth_vip_applications").get().evidence_r2_key,null);
 assert.equal(db.prepare("SELECT status FROM growth_vip_entitlements").get().status,"granted");
 assert.equal(db.prepare("SELECT status FROM human_approval_requests").get().status,"approved");
 assert.equal(db.prepare("SELECT COUNT(*) n FROM audit_events").get().n,2);
 db.close();
});

test("retention is opt-in and prospective; hold and disabled policy prevent deletion; retry preserves approval",async()=>{
 const {db,adapter}=await fixture(),owner={customerId:"c",userId:"reviewer",role:"owner"},row={id:"g",customer_id:"c",assistant_id:"a",status:"active"};
 const policy=days=>handleGrowthVipApi(new Request("https://example.test/retention",{method:"PATCH",body:JSON.stringify({days,confirmed:true})}),adapter,owner,row,["api","growth","campaigns","g","evidence-retention"]);
 assert.equal((await policy(29)).status,400);
 assert.equal((await policy(30)).status,200);
 const app=await apply(db,adapter,[]),key="growth-evidence/c/a/"+app.id+".jpg";
 db.prepare("UPDATE growth_vip_applications SET evidence_r2_key=? WHERE id=?").run(key,app.id);
 await decideHumanApproval(adapter,{customerId:"c",assistantId:"a",approvalId:app.approval_id,actorUserId:"reviewer",decision:"approved",decisionText:"Verified",now:1001});
 const due=1001+30*86400;
 assert.equal(db.prepare("SELECT evidence_retention_due_at FROM growth_vip_applications").get().evidence_retention_due_at,due);
 let fail=true,deleted=[];
 const media={delete:async k=>{deleted.push(k);if(fail)throw Error("temporary R2 failure")}};
 const hold=value=>handleGrowthVipApi(new Request("https://example.test/hold",{method:"PATCH",body:JSON.stringify({hold:value,confirmed:true})}),adapter,owner,row,["api","growth","campaigns","g","vip-applications",app.id,"evidence-hold"]);
 await processGrowthEvidenceRetention(adapter,media,due-1);assert.equal(deleted.length,0);
 assert.equal((await hold(true)).status,200);
 await processGrowthEvidenceRetention(adapter,media,due);assert.equal(deleted.length,0);
 assert.equal((await hold(false)).status,200);
 await processGrowthEvidenceRetention(adapter,media,due);
 assert.equal(db.prepare("SELECT evidence_text FROM growth_vip_applications").get().evidence_text,null);
 assert.equal(deleted.length,1);
 fail=false;await processGrowthEvidenceRetention(adapter,media,due+3600);
 assert.deepEqual(deleted,[key,key]);
 assert.equal(db.prepare("SELECT evidence_purged_at FROM growth_vip_applications").get().evidence_purged_at,due+3600);
 assert.equal(db.prepare("SELECT status FROM growth_vip_entitlements").get().status,"granted");
 assert.equal((await policy(null)).status,200);
 db.close();
});

test("disabling or changing retention cancels old scheduled purges without deleting historical evidence",async()=>{
 for(const replacement of [null,60]){
  const {db,adapter}=await fixture(),owner={customerId:"c",userId:"reviewer",role:"owner"},row={id:"g",customer_id:"c",assistant_id:"a",status:"active"};
  const policy=days=>handleGrowthVipApi(new Request("https://example.test/retention",{method:"PATCH",body:JSON.stringify({days,confirmed:true})}),adapter,owner,row,["api","growth","campaigns","g","evidence-retention"]);
  assert.equal((await policy(30)).status,200);
  const app=await apply(db,adapter,[]);
  await decideHumanApproval(adapter,{customerId:"c",assistantId:"a",approvalId:app.approval_id,actorUserId:"reviewer",decision:"approved",decisionText:"Verified",now:1001});
  assert.equal((await policy(replacement)).status,200);
  await processGrowthEvidenceRetention(adapter,{delete:async()=>{throw Error("must not delete")}},1001+365*86400);
  const evidence=db.prepare("SELECT evidence_text,evidence_retention_due_at,evidence_purge_requested_at FROM growth_vip_applications").get();
  assert.equal(evidence.evidence_text,"reference-123");
  assert.equal(evidence.evidence_retention_due_at,null);
  assert.equal(evidence.evidence_purge_requested_at,null);
  db.close();
 }
});

test("VIP delivery never uses old token after replacement and re-verification",async()=>{
 for(const variant of ["invite","join"]){
  const {db,adapter}=await fixture(),app=await apply(db,adapter,[]),calls=[];
  db.exec("UPDATE growth_campaign_settings SET vip_link_bot_id='123',vip_link_verified_at=1000");
  await decideHumanApproval(adapter,{customerId:"c",assistantId:"a",approvalId:app.approval_id,actorUserId:"reviewer",decision:"approved",decisionText:"Verified",now:1001});
  let replaced=false;
  const deps={now:()=>1001,getToken:async()=>{
   if(!replaced){
    replaced=true;
    db.exec("UPDATE assistant_channels SET external_id='999'; UPDATE growth_assistant_policies SET enabled=1; UPDATE growth_campaigns SET status='active'; UPDATE growth_campaign_settings SET verified_bot_id='999',verified_at=1001,vip_link_bot_id='999',vip_link_verified_at=1001; UPDATE growth_contacts SET reachability='eligible',private_chat_id='456';");
   }
   return "old-token";
  },call:async(_t,m)=>{calls.push(m);return {ok:true,result:true}}};
  if(variant==="invite")await processGrowthVipAccess(adapter,deps);
  else await ingestGrowthVipJoin(adapter,"c","a",{update_id:999,chat_join_request:{chat:{type:"channel",id:-100222},from:{id:456},date:1001}},deps);
  assert.deepEqual(calls,[]);
  db.close();
 }
});

test("template onboarding supports delayed screenshot-only proof via command or direct upload",async()=>{
 for(const validityDays of [undefined,90]){
  const {db,adapter}=await fixture(),calls=[],stored=[];
  db.exec("UPDATE growth_vip_methods SET require_photo=1,require_reference=0; INSERT INTO growth_content(id,customer_id,assistant_id,campaign_id,kind,text,created_at) VALUES ('onboard','c','a','g','text','Complete the setup first.',1)");
  let at=1000;
  const deps={now:()=>at,getToken:async()=>"token",media:{put:async(key)=>stored.push(key)},downloadPhoto:async()=>new Uint8Array([255,216,255,0]).buffer,notify:async input=>calls.push(["notice",input.approvalId]),call:async(_t,m,b)=>{calls.push([m,b]);return {ok:true,result:{message_id:1}}}};
  assert.equal(await beginGrowthVipApplication(adapter,scope,"m","conv","456","456",deps,"token",{validityDays,onboardingContentId:"onboard",resourceLink:{url:"https://example.com/guide",label:"Open guide"}},true),true);
  const first=db.prepare("SELECT * FROM growth_vip_applications").get();
  assert.equal(first.expires_at,1000+(validityDays??30)*86400);
  assert.equal(calls[0][1].text,"Complete the setup first.");
  assert.equal(calls[1][1].reply_markup.inline_keyboard[0][0].url,"https://example.com/guide");
  assert.equal(calls[1][1].reply_markup.inline_keyboard[1][0].url,"https://t.me/ExampleBot?start=gp_g");
  at+=10*86400;
  assert.equal(await handleGrowthVipEvidence(adapter,"c","a",{...msg,text:"/start gp_g"},"100",deps,"token"),true);
  assert.equal(await handleGrowthVipEvidence(adapter,"c","a",{...msg,text:"/proof"},"101",deps,"token"),true);
  assert.equal(db.prepare("SELECT expires_at FROM growth_vip_applications").get().expires_at,first.expires_at);
  assert.equal(await handleGrowthVipEvidence(adapter,"c","a",{...msg,text:"What is a synthetic index?"},"102",deps,"token"),false);
  assert.equal(await handleGrowthVipEvidence(adapter,"c","a",{...msg,text:"/start gp_wrong"},"103",deps,"token"),false);
  assert.equal(await handleGrowthVipEvidence(adapter,"c","a",{...msg,text:"",photo:[{file_id:"photo",file_size:4}]},"104",deps,"token"),true);
  const reviewed=db.prepare("SELECT * FROM growth_vip_applications").get();
  assert.equal(reviewed.status,"review");assert.equal(reviewed.evidence_text,null);
  assert.equal(stored.length,1);assert.equal(calls.filter(x=>x[0]==="notice").length,1);
  assert.equal(await handleGrowthVipEvidence(adapter,"c","a",{...msg,text:"/proof"},"105",deps,"token"),true);
  assert.match(calls.at(-1)[1].text,/already been received/);
  db.close();
 }
});
test("VIP template defaults to 30 days and validates configurable lifetime and proof links",async()=>{
 const {normalizeGrowthVipOnboarding,growthProofCommand,growthProofLink}=await import("../src/growth/telegram.ts");
 assert.equal(normalizeGrowthVipOnboarding({}).validityDays,30);
 assert.equal(normalizeGrowthVipOnboarding({},7).validityDays,7);
 assert.equal(normalizeGrowthVipOnboarding({validityDays:"180"}).validityDays,180);
 for(const value of [0,-1,1.5,3651,"oops"])assert.throws(()=>normalizeGrowthVipOnboarding({validityDays:value}));
 assert.equal(growthProofCommand("/proof"),true);
 assert.equal(growthProofCommand("/start gp_g"),true);
 assert.equal(growthProofCommand("How can I submit proof?"),false);
 assert.equal(growthProofLink("ExampleBot","g"),"https://t.me/ExampleBot?start=gp_g");
 assert.equal(parseVipEvidence({photo:[{file_id:"photo"}]},{require_photo:1,require_reference:0}).valid,true);
});

test("VIP template accepts never-activated draft with selected welcome content and blank welcome text",async()=>{
 const {db,adapter}=await fixture();
 const {applyVipTemplate}=await import("../src/growth/template.ts");
 db.exec("UPDATE growth_campaigns SET status='draft',acquisition_mode='channel_first'; INSERT INTO growth_content(id,customer_id,assistant_id,campaign_id,kind,text,created_at) VALUES ('welcome','c','a','g','text','Saved welcome',1)");
 const row=db.prepare("SELECT g.*,s.verified_bot_id,s.verified_bot_username,s.welcome_content_id,s.welcome_mode,s.welcome_action_keys_json,s.fallback_text FROM growth_campaigns g JOIN growth_campaign_settings s ON s.campaign_id=g.id").get();
 const owner={customerId:"c",userId:"reviewer",role:"owner"};
 const body={confirmed:true,labels:["Join VIP","Learn","Reviews","Yes","No"],question:"Do you already have an account?",welcome:"",welcomeContentId:"welcome",infoUrl:"https://example.com/info",reviewsText:"Reviews",methodNames:["Existing account","New account"],onboarding:[{text:"Follow the guide",validityDays:"30"},{resourceUrl:"https://example.com/signup",validityDays:"90"}]};
 const apply=(input)=>applyVipTemplate(new Request("https://example.test/template",{method:"POST",body:JSON.stringify(input)}),adapter,owner,row);
 for(const [patch,code] of [[{welcomeContentId:""},"growth_template_welcome_content_or_text_required"],[{question:""},"growth_template_vip_question_required"],[{labels:["Join VIP","Learn","Reviews","Yes","Yes"]},"growth_template_buttons_must_be_unique_nonempty_and_not_reserved"],[{infoUrl:"http://example.com"},"growth_template_educational_invalid_https_link"],[{infoUrl:""},"growth_template_educational_content_text_or_link_required"]]){
  const bad=await apply({...body,...patch});assert.equal(bad.status,400);assert.equal((await bad.json()).error,code);assert.equal(db.prepare("SELECT COUNT(*) n FROM growth_actions").get().n,0);
 }
 const result=await apply(body);const data=await result.json();assert.equal(result.status,200,JSON.stringify(data));
 assert.equal(db.prepare("SELECT status FROM growth_campaigns").get().status,"draft");
 assert.equal(db.prepare("SELECT welcome_content_id FROM growth_campaign_settings").get().welcome_content_id,"welcome");
 assert.equal(db.prepare("SELECT COUNT(*) n FROM growth_actions").get().n,5);
 const info=db.prepare("SELECT config_json FROM growth_actions WHERE action_key=?").get(data.actionKeys[1]);
 assert.equal(JSON.parse(info.config_json).resourceLink.label,"Open link");
 assert.equal(JSON.parse(info.config_json).openResourceDirectly,true);
 assert.equal(JSON.parse(info.config_json).contentId,undefined);
 const methods=db.prepare("SELECT require_photo,require_reference FROM growth_vip_methods WHERE id<>'m'").all();
 assert.equal(methods.length,2);assert.ok(methods.every(x=>x.require_photo===1&&x.require_reference===0));
 db.close();
});

test("active VIP method copy is editable by owner/admin, preserves evidence rules and renders custom messages",async()=>{
 const {db,adapter}=await fixture(),calls=[];
 const row=db.prepare("SELECT * FROM growth_campaigns").get();
 const admin={customerId:"c",userId:"reviewer",role:"admin"},owner={...admin,role:"owner"};
 const method=db.prepare("SELECT * FROM growth_vip_methods WHERE id='m'").get();
 const invoke=(messages,expectedMessages=null,session=admin,expectedInstructions=method.instructions)=>handleGrowthVipApi(new Request("https://example.test/api/growth/campaigns/g/vip-methods/m/messages",{method:"PATCH",body:JSON.stringify({messages,expectedMessages,expectedInstructions})}),adapter,session,row,["api","growth","campaigns","g","vip-methods","m","messages"]);
 const messages={instructions:"Hello {{first_name}}. Submit your account reference here.",proofButton:"Send proof",cancelled:"Application closed.",submitted:"Thanks. Our team will review.",invitation:"Your access is ready.",inviteButton:"Open VIP"};
 assert.equal((await invoke(messages,null,{...admin,role:"member"})).status,403);
 assert.equal((await invoke(messages,null,{...admin,customerId:"other"})).status,403);
 assert.equal((await invoke({instructions:""})).status,400);
 assert.equal((await invoke({unknown:"no"})).status,400);
 assert.equal((await invoke({proofButton:"x".repeat(121)})).status,400);
 assert.equal((await invoke(messages,null,admin,"stale")).status,409);
 const deps={now:()=>1000,getToken:async()=>"token",media:{put:async()=>{throw Error("text must not use R2")}},notify:async()=>{},call:async(_t,m,b)=>{calls.push([m,b]);return {ok:true,result:{message_id:1}}}};
 db.exec("UPDATE growth_contacts SET first_name='Ada'");
 assert.equal(await beginGrowthVipApplication(adapter,scope,"m","conv","456","456",deps,"token",undefined,true),true);
 assert.match(calls.at(-1)[1].text,/\/cancelvip/);
 const originalApp=db.prepare("SELECT * FROM growth_vip_applications").get();
 assert.equal((await invoke(messages)).status,200);
 assert.deepEqual(db.prepare("SELECT * FROM growth_vip_applications").get(),originalApp);
 const changed=db.prepare("SELECT * FROM growth_vip_methods WHERE id='m'").get();
 assert.deepEqual({...changed,customer_messages_json:null},{...method,customer_messages_json:null});
 assert.equal((await invoke(messages)).status,409);
 assert.equal(await beginGrowthVipApplication(adapter,scope,"m","conv","456","456",deps,"token",undefined,true),true);
 assert.equal(calls.at(-1)[1].text,"Hello Ada. Submit your account reference here.");
 assert.equal(calls.at(-1)[1].reply_markup.inline_keyboard[0][0].text,"Send proof");
 assert.equal(await handleGrowthVipEvidence(adapter,"c","a",{...msg,text:"/cancelvip"},"100",deps,"token"),true);
 assert.equal(calls.at(-1)[1].text,"Application closed.");
 assert.equal(db.prepare("SELECT status FROM growth_vip_applications").get().status,"cancelled");
 assert.equal((await invoke({},changed.customer_messages_json,owner)).status,200);
 assert.equal(db.prepare("SELECT customer_messages_json FROM growth_vip_methods").get().customer_messages_json,null);
 db.close();
});

test("VIP message editor has prefilled defaults, direct action controls and optimistic save",async()=>{
 const ui=await readFile(new URL("../src/ui.ts",import.meta.url),"utf8");
 assert.ok(ui.includes("Edit verification messages"));
 assert.ok(ui.includes("expectedMessages:m.customer_messages_json??null"));
 assert.ok(ui.includes("messageDefaults"));
 assert.ok(ui.includes("Restore defaults"));
});
