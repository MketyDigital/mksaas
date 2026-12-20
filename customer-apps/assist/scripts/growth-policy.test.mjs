import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { DatabaseSync } from "node:sqlite";
import { growthEnabled, handleGrowthPolicyApi, handleGrowthOperatorApi } from "../src/growth/policy.ts";

async function fixture(){
 const db=new DatabaseSync(":memory:");db.exec(`PRAGMA foreign_keys=ON;
 CREATE TABLE customers(id TEXT PRIMARY KEY,status TEXT); INSERT INTO customers VALUES ('c1','active'),('c2','active');
 CREATE TABLE assistants(id TEXT PRIMARY KEY,customer_id TEXT,name TEXT,status TEXT,created_at INTEGER); INSERT INTO assistants VALUES ('a1','c1','Test','active',1),('a2','c2','Other','active',1);
 CREATE TABLE users(id TEXT PRIMARY KEY); INSERT INTO users VALUES ('owner');
 CREATE TABLE feature_policy(customer_id TEXT PRIMARY KEY,telegram_enabled INTEGER,updated_at INTEGER); INSERT INTO feature_policy VALUES ('c1',1,1),('c2',1,1);
 CREATE TABLE assistant_channels(customer_id TEXT,assistant_id TEXT,channel TEXT,status TEXT); INSERT INTO assistant_channels VALUES ('c1','a1','telegram','active');
 CREATE TABLE human_approval_requests(id TEXT PRIMARY KEY);
 CREATE TABLE audit_events(id TEXT PRIMARY KEY,actor_type TEXT,actor_id TEXT,customer_id TEXT,action TEXT,target_type TEXT,target_id TEXT,metadata_json TEXT,created_at INTEGER);
 `);
 for(const name of ["0060_growth_campaigns.sql","0061_growth_entitlement.sql","0078_growth_assistant_limit.sql"])db.exec(await readFile(new URL("../migrations/"+name,import.meta.url),"utf8"));
 const adapter={prepare(sql){return {bind(...args){return {async first(){return db.prepare(sql).get(...args)??null},async all(){return {results:db.prepare(sql).all(...args)}},async run(){return {meta:{changes:Number(db.prepare(sql).run(...args).changes)}}}}}}},async batch(stmts){db.exec("BEGIN");try{const out=[];for(const stmt of stmts)out.push(await stmt.run());db.exec("COMMIT");return out}catch(e){db.exec("ROLLBACK");throw e}}};
 return {db,adapter};
}
const patch=(path,body)=>new Request("https://example.test"+path,{method:"PATCH",headers:{"content-type":"application/json"},body:JSON.stringify(body)});
test("operator then owner opt-in, scoped and fail closed, revoke does not resume",async()=>{
 const {db,adapter}=await fixture();
 const owner={customerId:"c1",userId:"owner",role:"owner"};
 const change=(session,assistantId,enabled)=>handleGrowthPolicyApi(patch("/api/growth-policy",{assistantId,enabled}),adapter,"c1",session);
 const grant=enabled=>handleGrowthOperatorApi(patch("/api/ops/growth-entitlement",{customerId:"c1",enabled}),adapter,"ops");
 assert.equal(await growthEnabled(adapter,"c1","a1"),false);
 assert.equal((await change(owner,"a1",true)).status,403);
 assert.equal((await grant(true)).status,200);
 assert.equal(await growthEnabled(adapter,"c1","a1"),false);
 assert.equal((await change({...owner,role:"admin"},"a1",true)).status,403);
 assert.equal((await change(owner,"a2",true)).status,404);
 assert.equal((await change(owner,"a1",true)).status,200);
 assert.equal(await growthEnabled(adapter,"c1","a1"),true);
 db.exec("INSERT INTO growth_campaigns(id,customer_id,assistant_id,name,status,general_chat_id,vip_chat_id,created_at,updated_at) VALUES ('g','c1','a1','Test','active','-1001','-1002',1,1)");
 assert.equal((await grant(false)).status,200);
 assert.equal(await growthEnabled(adapter,"c1","a1"),false);
 assert.equal(db.prepare("SELECT status FROM growth_campaigns").get().status,"paused");
 assert.equal((await grant(true)).status,200);
 assert.equal(await growthEnabled(adapter,"c1","a1"),false);
 assert.equal((await change(owner,"a1",true)).status,200);
 assert.equal(db.prepare("SELECT status FROM growth_campaigns").get().status,"paused");
 assert.equal((await change(owner,"a1",false)).status,200);
 assert.equal(await growthEnabled(adapter,"c1","a1"),false);
 assert.throws(()=>db.exec("INSERT INTO growth_assistant_policies(assistant_id,customer_id,enabled,updated_at) VALUES ('a2','c1',1,1)"));
 assert.throws(()=>db.exec("INSERT INTO growth_campaigns(id,customer_id,assistant_id,name,general_chat_id,vip_chat_id,created_at,updated_at) VALUES ('bad','c1','a2','Other','-1003','-1004',1,1)"));
 assert.equal(db.prepare("SELECT COUNT(*) n FROM audit_events").get().n,6);
 db.close();
});

test("enabling Growth in an existing workspace leaves sibling assistants and other workspaces disabled",async()=>{
 const {db,adapter}=await fixture();
 db.exec("INSERT INTO assistants VALUES ('pilot','c1','New test assistant','active',2); INSERT INTO assistant_channels VALUES ('c1','pilot','telegram','active'); INSERT INTO assistant_channels VALUES ('c2','a2','telegram','active')");
 const owner={customerId:"c1",userId:"owner",role:"owner"};
 assert.equal(db.prepare("SELECT COUNT(*) n FROM feature_policy WHERE growth_campaigns_enabled<>0").get().n,0);
 assert.equal((await handleGrowthOperatorApi(patch("/api/ops/growth-entitlement",{customerId:"c1",enabled:true}),adapter,"ops")).status,200);
 assert.equal(await growthEnabled(adapter,"c1","a1"),false);
 assert.equal(await growthEnabled(adapter,"c1","pilot"),false);
 assert.equal((await handleGrowthPolicyApi(patch("/api/growth-policy",{assistantId:"pilot",enabled:true}),adapter,"c1",owner)).status,200);
 assert.equal(await growthEnabled(adapter,"c1","pilot"),true);
 assert.equal(await growthEnabled(adapter,"c1","a1"),false);
 assert.equal(await growthEnabled(adapter,"c2","a2"),false);
 assert.equal(db.prepare("SELECT COUNT(*) n FROM growth_campaigns WHERE status='active'").get().n,0);
 db.close();
});

test("workspace quota is enforced atomically, idempotent at capacity and adjustable only by Ops",async()=>{
 const {db,adapter}=await fixture();
 db.exec("INSERT INTO assistants VALUES ('pilot','c1','Pilot','active',2); INSERT INTO assistant_channels VALUES ('c1','pilot','telegram','active'); INSERT INTO assistant_channels VALUES ('c2','a2','telegram','active')");
 const owner={customerId:"c1",userId:"owner",role:"owner"};
 const grant=(enabled,maxGrowthAssistants,customerId="c1")=>handleGrowthOperatorApi(patch("/api/ops/growth-entitlement",{customerId,enabled,maxGrowthAssistants}),adapter,"ops");
 const set=(assistantId,enabled,session=owner)=>handleGrowthPolicyApi(patch("/api/growth-policy",{assistantId,enabled}),adapter,"c1",session);
 const quota=async()=> (await (await handleGrowthPolicyApi(new Request("https://example.test/api/growth-policy"),adapter,"c1",owner)).json()).quota;
 assert.equal((await grant(true,0)).status,400);assert.equal((await grant(true,1.5)).status,400);
 assert.equal((await grant(true,1)).status,200);assert.equal((await set("a1",true)).status,200);
 assert.equal((await set("a1",true)).status,200); // idempotent upsert at cap
 const blocked=await set("pilot",true);assert.equal(blocked.status,409);assert.equal((await blocked.json()).error,"growth_assistant_limit_reached");
 assert.deepEqual(await quota(),{entitled:1,maximum:1,used:1});
 assert.throws(()=>db.exec("INSERT INTO growth_assistant_policies(assistant_id,customer_id,enabled,updated_at) VALUES ('pilot','c1',1,1)"),/growth_assistant_limit_reached/);
 assert.equal((await grant(true,2)).status,200);assert.equal((await set("pilot",true,{...owner,role:"admin"})).status,403);
 assert.equal((await set("pilot",true)).status,200);
 assert.equal((await grant(true,1)).status,409);assert.equal(await growthEnabled(adapter,"c1","a1"),true);assert.equal(await growthEnabled(adapter,"c1","pilot"),true);
 assert.equal((await set("a1",false)).status,200);assert.equal((await grant(true,1)).status,200);
 assert.deepEqual(await quota(),{entitled:1,maximum:1,used:1});
 assert.equal((await set("a1",true)).status,409);
 assert.equal((await grant(true,1,"c2")).status,200);
 assert.equal((await handleGrowthPolicyApi(patch("/api/growth-policy",{assistantId:"a2",enabled:true}),adapter,"c2",{...owner,customerId:"c2"})).status,200);
 assert.equal((await grant(false,1)).status,200);assert.equal((await grant(true,1)).status,200);
 assert.deepEqual(await quota(),{entitled:1,maximum:1,used:0});
 assert.equal(await growthEnabled(adapter,"c2","a2"),true);
 db.close();
});
test("limit migration grandfathers existing enabled allocations without deactivating campaigns",async()=>{
 const {db}=await fixture();
 db.exec("DROP TRIGGER growth_limit_insert; DROP TRIGGER growth_limit_update; DROP TRIGGER growth_limit_reduce; ALTER TABLE feature_policy DROP COLUMN max_growth_assistants; UPDATE feature_policy SET growth_campaigns_enabled=1 WHERE customer_id='c1'; INSERT INTO assistants VALUES ('pilot','c1','Pilot','active',2); INSERT INTO growth_assistant_policies(assistant_id,customer_id,enabled,updated_at) VALUES ('a1','c1',1,1),('pilot','c1',1,1)");
 db.exec(await readFile(new URL("../migrations/0078_growth_assistant_limit.sql",import.meta.url),"utf8"));
 assert.equal(db.prepare("SELECT max_growth_assistants FROM feature_policy WHERE customer_id='c1'").get().max_growth_assistants,2);
 assert.equal(db.prepare("SELECT COUNT(*) n FROM growth_assistant_policies WHERE enabled=1").get().n,2);
 assert.equal(db.prepare("SELECT max_growth_assistants FROM feature_policy WHERE customer_id='c2'").get().max_growth_assistants,1);
 db.close();
});
