import test from "node:test";
import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {DatabaseSync} from "node:sqlite";
import {handleFundingLinksOps,readFundingLink,fundingLinkMethods,fundingLinkProjection,insertFundingLinkCheckout} from "../src/payments/funding-links.ts";
const owner={customerId:"c",userId:"u",role:"owner"},other={customerId:"other",userId:"u2",role:"owner"};
const path="https://ops.test/api/ops/mkredit-funding-links",linkId="a".repeat(32);
async function fixture(){
 const db=new DatabaseSync(":memory:");
 db.exec(`PRAGMA foreign_keys=ON;
 CREATE TABLE customers(id TEXT PRIMARY KEY,status TEXT,billing_status TEXT,grace_until INTEGER,updated_at INTEGER);
 INSERT INTO customers VALUES ('c','active','current',NULL,0),('other','active','current',NULL,0);
 CREATE TABLE customer_domains(customer_id TEXT,hostname TEXT,is_primary INTEGER,status TEXT);INSERT INTO customer_domains VALUES ('c','c.assist.mkety.app',1,'active'),('other','other.assist.mkety.app',1,'active');
 CREATE TABLE commercial_policy(customer_id TEXT PRIMARY KEY,topup_enabled INTEGER);INSERT INTO commercial_policy VALUES ('c',1),('other',1);
 CREATE TABLE credit_accounts(customer_id TEXT PRIMARY KEY,balance INTEGER,lifetime_granted INTEGER,lifetime_consumed INTEGER,updated_at INTEGER);INSERT INTO credit_accounts VALUES ('c',0,0,0,0),('other',0,0,0,0);
 CREATE TABLE credit_ledger(id TEXT PRIMARY KEY,customer_id TEXT,assistant_id TEXT,delta INTEGER,kind TEXT,reference_id TEXT,balance_after INTEGER,metadata_json TEXT,created_at INTEGER);
 CREATE TABLE audit_events(id TEXT PRIMARY KEY,actor_type TEXT,actor_id TEXT,customer_id TEXT,action TEXT,target_type TEXT,target_id TEXT,metadata_json TEXT,created_at INTEGER);
 CREATE TABLE payment_checkouts(id TEXT PRIMARY KEY,customer_id TEXT,user_id TEXT,reference TEXT UNIQUE,provider TEXT,credits INTEGER,canonical_amount_minor INTEGER,canonical_currency TEXT,status TEXT,created_at INTEGER,purchase_type TEXT,provider_payment_status TEXT);
 CREATE TABLE feature_policy(customer_id TEXT PRIMARY KEY,growth_analytics_enabled INTEGER,growth_campaigns_enabled INTEGER,telegram_enabled INTEGER,growth_analytics_wallet_enabled INTEGER);
 CREATE TABLE growth_analytics_months(customer_id TEXT,period TEXT,extra INTEGER,PRIMARY KEY(customer_id,period));`);
 for(const name of ["0101_growth_analytics_payment_links.sql","0103_mkredit_funding_links.sql"])db.exec(await readFile(new URL("../migrations/"+name,import.meta.url),"utf8"));
 function stmt(sql,args=[]){return{bind(...args){return stmt(sql,args)},async first(){return db.prepare(sql).get(...args)??null},async all(){return {results:db.prepare(sql).all(...args)}},async run(){return {meta:{changes:Number(db.prepare(sql).run(...args).changes)}}}}}
 const adapter={prepare:stmt,async batch(stmts){db.exec("BEGIN");try{const out=[];for(const s of stmts)out.push(await s.run());db.exec("COMMIT");return out}catch(e){db.exec("ROLLBACK");throw e}}};
 return {db,adapter};
}
const req=(adapter,method,body)=>handleFundingLinksOps(new Request(path,{method,...(body?{body:JSON.stringify(body)}:{})}),adapter,"ops");
const offer={customerId:"c",linkId,amountMinor:6000,validHours:24,method:"any"};
const checkout=(patch={})=>({id:"checkout",customerId:"c",userId:"u",reference:"ASSIST-MKA-test",provider:"nowpayments",credits:600000000,amountMinor:6000,linkId,at:Math.floor(Date.now()/1000),...patch});
test("Ops creates exact owner-bound MKredit link without charging or granting",async()=>{
 const {db,adapter}=await fixture();const res=await req(adapter,"POST",offer);assert.equal(res.status,201);
 assert.equal((await res.json()).link.url,"https://c.assist.mkety.app/?fundingPay="+linkId);
 assert.equal((await req(adapter,"POST",offer)).status,201);
 assert.equal((await req(adapter,"POST",{...offer,amountMinor:6100})).status,409);
 assert.equal(db.prepare("SELECT COUNT(*) n FROM audit_events").get().n,1);
 assert.equal(await readFundingLink(adapter,other,linkId),null);
 assert.equal(await readFundingLink(adapter,{...owner,role:"admin"},linkId),null);
 const l=await readFundingLink(adapter,owner,linkId);assert.equal(fundingLinkProjection(l,["nowpayments","flutterwave"]).mkredit,60000);
 assert.equal(db.prepare("SELECT balance FROM credit_accounts WHERE customer_id='c'").get().balance,0);db.close();
});
test("exact checkout reservation is one pending per link; verified payment credits through existing trigger",async()=>{
 const {db,adapter}=await fixture();await req(adapter,"POST",offer);
 assert.equal(await insertFundingLinkCheckout(adapter,checkout({customerId:"other"})),false);
 assert.equal(await insertFundingLinkCheckout(adapter,checkout({credits:1})),false);
 assert.equal(await insertFundingLinkCheckout(adapter,checkout()),true);
 assert.equal(await insertFundingLinkCheckout(adapter,checkout({id:"second",reference:"ASSIST-MKA-second"})),false);
 assert.deepEqual(fundingLinkMethods(await readFundingLink(adapter,owner,linkId),["nowpayments","flutterwave"]),["nowpayments"]);
 db.exec("UPDATE payment_checkouts SET funding_checkout_json='{}' WHERE id='checkout'; UPDATE payment_checkouts SET status='paid' WHERE id='checkout'; UPDATE payment_checkouts SET status='paid' WHERE id='checkout';");
 assert.equal(db.prepare("SELECT balance FROM credit_accounts WHERE customer_id='c'").get().balance,600000000);
 assert.equal(db.prepare("SELECT COUNT(*) n FROM credit_ledger").get().n,1);
 assert.equal(db.prepare("SELECT funding_checkout_json FROM payment_checkouts").get().funding_checkout_json,null);
 assert.equal(fundingLinkProjection(await readFundingLink(adapter,owner,linkId),[]).status,"paid");
 assert.equal(await insertFundingLinkCheckout(adapter,checkout({id:"second",reference:"ASSIST-MKA-second"})),false);
 assert.throws(()=>db.exec("UPDATE payment_checkouts SET credits=1 WHERE id='checkout'"));db.close();
});
test("revoking a link prevents new invoice creation but preserves verified late funding",async()=>{
 const {db,adapter}=await fixture();await req(adapter,"POST",{...offer,method:"flutterwave"});
 assert.equal(await insertFundingLinkCheckout(adapter,checkout()),false);
 assert.equal(await insertFundingLinkCheckout(adapter,checkout({provider:"flutterwave"})),true);
 assert.equal((await req(adapter,"PATCH",{customerId:"c",linkId,action:"revoke"})).status,200);
 assert.equal(await insertFundingLinkCheckout(adapter,checkout({id:"second",reference:"ASSIST-MKA-second",provider:"flutterwave"})),false);
 db.exec("UPDATE payment_checkouts SET status='paid' WHERE id='checkout'");
 assert.equal(db.prepare("SELECT balance FROM credit_accounts WHERE customer_id='c'").get().balance,600000000);
 assert.equal(fundingLinkProjection(await readFundingLink(adapter,owner,linkId),[]).status,"paid");db.close();
});
