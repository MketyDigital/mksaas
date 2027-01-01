import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { DatabaseSync } from "node:sqlite";
import { growthActionMarkup, growthStartAction, growthCallbackAction, growthStartLink, normalizeGrowthAdminUrl, welcomeWindowOpen, growthReachabilityAfter, growthDeliveryEligible, growthTelegramPayload } from "../src/growth/telegram.ts";

test("three interaction modes route separately and preserve existing start/callback namespaces", () => {
 const actions=[{key:"vip",label:"Join VIP"}];
 assert.deepEqual(growthActionMarkup("reply","ExampleBot",actions).keyboard,[[{text:"Join VIP"}]]);
 assert.equal(growthActionMarkup("callback","ExampleBot",actions).inline_keyboard[0][0].callback_data,"gr:vip");
 assert.equal(growthActionMarkup("deep_link","ExampleBot",actions).inline_keyboard[0][0].url,"https://t.me/ExampleBot?start=g_vip");
 assert.equal(growthStartAction("/start g_vip"),"vip");
 assert.equal(growthStartAction("/start link_recovery"),null);
 assert.equal(growthCallbackAction("ha:approval"),null);
 assert.equal(growthCallbackAction("ho:approval"),null);
 assert.equal(growthCallbackAction("fu:followup"),null);
 assert.equal(growthCallbackAction("gr:vip"),"vip");
 assert.throws(()=>growthStartLink("ExampleBot","x".repeat(49)));
 assert.throws(()=>growthActionMarkup("reply","ExampleBot",[...actions,...actions]));
});

test("business URL opens chat only; reject unrelated or deceptive destinations",()=>{
 assert.equal(normalizeGrowthAdminUrl("https://t.me/m/Business123"),"https://t.me/m/Business123");
 assert.equal(normalizeGrowthAdminUrl("https://t.me/ExampleAdmin"),"https://t.me/ExampleAdmin");
 for(const value of ["https://t.me.evil.invalid/ExampleAdmin","https://evil.invalid@t.me/ExampleAdmin","http://t.me/ExampleAdmin","https://t.me/ExampleAdmin?start=abc"]) {
  assert.throws(()=>normalizeGrowthAdminUrl(value));
 }
});

test("temporary join access never becomes eligible from callback or approval",()=>{
 assert.equal(welcomeWindowOpen(100,399,false),true);
 assert.equal(welcomeWindowOpen(100,400,false),false);
 assert.equal(welcomeWindowOpen(100,101,true),false);
 assert.equal(growthReachabilityAfter("unknown","join_request"),"temporary");
 assert.equal(growthReachabilityAfter("temporary","callback"),"temporary");
 assert.equal(growthReachabilityAfter("temporary","private_message"),"eligible");
 assert.equal(growthReachabilityAfter("eligible","blocked"),"blocked");
 assert.equal(growthReachabilityAfter("blocked","unblocked"),"unknown");
});

test("promotional eligibility fails closed on consent, reachability, pause and VIP membership",()=>{
 const input={campaignActive:true,paused:false,consent:"granted",reachability:"eligible",privateChatId:"123",vipMembership:"not_member",verification:"none",audience:"non_vip"};
 assert.equal(growthDeliveryEligible(input),true);
 for(const patch of [{campaignActive:false},{paused:true},{consent:"withdrawn"},{consent:"unknown"},{reachability:"temporary"},{reachability:"blocked"},{privateChatId:null},{vipMembership:"unknown"},{vipMembership:"joined"}]){
  assert.equal(growthDeliveryEligible({...input,...patch}),false);
 }
 assert.equal(growthDeliveryEligible({...input,audience:"vip",vipMembership:"joined"}),true);
 for(const verification of ["pending","granted","rejected"])for(const vipMembership of ["not_member","left","requested"]){
  assert.equal(growthDeliveryEligible({...input,verification,vipMembership}),true);
  assert.equal(growthDeliveryEligible({...input,verification,vipMembership:"joined"}),false);
 }
});

test("Telegram media is sent using existing file IDs and caption entities",()=>{
 assert.deepEqual(growthTelegramPayload("123",{kind:"video",text:"Welcome",fileId:"telegram-file"}),{method:"sendVideo",body:{chat_id:"123",video:"telegram-file",caption:"Welcome"}});
 assert.equal(growthTelegramPayload("123",{kind:"photo",text:"",fileId:"photo-id"}).method,"sendPhoto");
 assert.throws(()=>growthTelegramPayload("123",{kind:"video",text:"Welcome"}));
 assert.throws(()=>growthTelegramPayload("123",{kind:"text",text:""}));
});

test("growth migration is additive, idempotent and defaults to draft",async()=>{
 const db=new DatabaseSync(":memory:");
 db.exec("PRAGMA foreign_keys=ON; CREATE TABLE customers(id TEXT PRIMARY KEY); CREATE TABLE assistants(id TEXT PRIMARY KEY); CREATE TABLE human_approval_requests(id TEXT PRIMARY KEY); INSERT INTO customers VALUES ('c1'),('c2'); INSERT INTO assistants VALUES ('a1');");
 const sql=await readFile(new URL("../migrations/0060_growth_campaigns.sql",import.meta.url),"utf8");
 db.exec(sql); db.exec(sql);
 db.exec("INSERT INTO growth_campaigns(id,customer_id,assistant_id,name,general_chat_id,vip_chat_id,created_at,updated_at) VALUES ('g1','c1','a1','Test','-1001','-1002',1,1)");
 assert.equal(db.prepare("SELECT status FROM growth_campaigns").get().status,"draft");
 assert.throws(()=>db.exec("INSERT INTO growth_contacts(id,customer_id,assistant_id,campaign_id,telegram_user_id,created_at,updated_at) VALUES ('x','c2','a1','g1','123',1,1)"));
 assert.equal(db.prepare("PRAGMA foreign_key_check").all().length,0);
 db.close();
});

test("personalized Growth text and captions preserve formatting and fallback safely",()=>{
 const text="Hello {{first_name}}! Read this",token="{{first_name}}";
 const content={kind:"text",text,entities:[{type:"bold",offset:6,length:token.length},{type:"italic",offset:text.indexOf("Read"),length:9}]};
 for(const name of ["Fx High Priest","Daniel","😊 Name","$& <b>"]){
  const p=growthTelegramPayload("456",content,undefined,name);
  assert.equal(p.body.text,"Hello "+name+"! Read this");
  assert.equal(p.body.entities[0].length,name.length);
  assert.equal(p.body.entities[1].offset,p.body.text.indexOf("Read"));
 }
 assert.equal(growthTelegramPayload("456",content,undefined,null).body.text,"Hello there! Read this");
 assert.equal(growthTelegramPayload("456",content).body.text,text);
 const caption=growthTelegramPayload("456",{kind:"photo",fileId:"file",text:token+"x".repeat(1024-token.length)},undefined,"A".repeat(120));
 assert.equal(caption.body.caption.length,1024);
 assert.equal(content.text,text);
});

test("direct resource buttons opt only their configured menu into inline URLs",async()=>{
 const {growthDirectResourceUrl}=await import("../src/growth/telegram.ts");
 const resource="https://t.me/+exampleInvite123";
 const actions=[{key:"vip",label:"Join VIP"},{key:"reviews",label:"Testimonials",directResourceUrl:resource}];
 assert.deepEqual(growthActionMarkup("reply","ExampleBot",actions).inline_keyboard,[[{text:"Join VIP",callback_data:"gr:vip"}],[{text:"Testimonials",url:resource}]]);
 assert.equal(growthActionMarkup("deep_link","ExampleBot",actions).inline_keyboard[1][0].url,resource);
 assert.equal(growthDirectResourceUrl({kind:"content",config_json:JSON.stringify({resourceLink:{url:resource,label:"Reviews"}})}),undefined);
 assert.equal(growthDirectResourceUrl({kind:"content",config_json:JSON.stringify({resourceLink:{url:resource,label:"Reviews"},openResourceDirectly:true})}),resource);
 assert.throws(()=>growthDirectResourceUrl({kind:"content",config_json:JSON.stringify({openResourceDirectly:true})}));
 assert.deepEqual(growthActionMarkup("reply","ExampleBot",actions.slice(0,1)).keyboard,[[{text:"Join VIP"}]]);
});
