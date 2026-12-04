import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";
import { FOLLOW_UP_ACTIVITY_SQL, STALE_FOLLOW_UP_DELIVERIES_SQL } from "../src/conversation/follow-up-queries.ts";
function fixture(){
 const db=new DatabaseSync(":memory:");
 db.exec(`CREATE TABLE feature_policy(customer_id TEXT PRIMARY KEY,conversation_followups_enabled INTEGER);
 CREATE TABLE follow_up_policies(customer_id TEXT,assistant_id TEXT PRIMARY KEY,enabled INTEGER);
 CREATE TABLE conversation_opportunities(id TEXT PRIMARY KEY,customer_id TEXT,assistant_id TEXT,conversation_id TEXT,status TEXT);
 CREATE UNIQUE INDEX idx_follow_up_one_active_per_conversation ON conversation_opportunities(customer_id,assistant_id,conversation_id) WHERE status IN ('active','scheduled','waiting_for_customer_interaction','owner_action_required','paused');
 CREATE TABLE follow_up_candidates(id TEXT PRIMARY KEY,customer_id TEXT,assistant_id TEXT,conversation_id TEXT,status TEXT,owner_review_only INTEGER,last_error TEXT,created_at INTEGER);
 CREATE TABLE follow_up_events(id TEXT PRIMARY KEY,customer_id TEXT,assistant_id TEXT,opportunity_id TEXT,status TEXT,claimed_at INTEGER);
 CREATE INDEX idx_follow_up_events_due ON follow_up_events(status,claimed_at);
 INSERT INTO feature_policy VALUES ('c',1),('disabled',0),('other',1);
 INSERT INTO follow_up_policies VALUES ('c','a',1),('c','off',0),('disabled','d',1),('other','b',1);
 INSERT INTO conversation_opportunities VALUES ('active','c','a','thread','paused'),('old','c','a','thread','resolved'),('foreign','other','b','thread','active');
 INSERT INTO follow_up_candidates VALUES ('earlier','c','a','thread','failed',0,'earlier',100),('latest','c','a','thread','pending',1,'latest',100),('foreign','other','b','thread','failed',0,'foreign',200);
 INSERT INTO follow_up_events VALUES ('expired','c','a','active','processing',1),('live','c','a','active','processing',2000),('sent','c','a','old','sent',1);
 `);
 db.exec(readFileSync(new URL("../migrations/0058_follow_up_query_budget.sql",import.meta.url),"utf8"));
 return db;
}
test("activity lookup preserves eligibility, tenant isolation and same-second latest row",()=>{
 const db=fixture();
 try{
  const row=db.prepare(FOLLOW_UP_ACTIVITY_SQL).get("c","a","thread");
  assert.equal(row.opportunity_id,"active");assert.equal(row.opportunity_status,"paused");
  assert.equal(row.last_candidate_status,"pending");assert.equal(row.last_candidate_owner_review,1);assert.equal(row.last_candidate_error,"latest");
  assert.equal(db.prepare(FOLLOW_UP_ACTIVITY_SQL).get("c","off","thread"),undefined);
  assert.equal(db.prepare(FOLLOW_UP_ACTIVITY_SQL).get("disabled","d","thread"),undefined);
  assert.equal(db.prepare(FOLLOW_UP_ACTIVITY_SQL).get("c","b","thread"),undefined);
  const empty=db.prepare(FOLLOW_UP_ACTIVITY_SQL).get("c","a","new");
  assert.equal(empty.opportunity_id,null);assert.equal(empty.last_candidate_status,null);
  const plan=db.prepare("EXPLAIN QUERY PLAN "+FOLLOW_UP_ACTIVITY_SQL).all("c","a","thread");
  assert.ok(plan.some(r=>r.detail.includes("idx_follow_up_candidates_latest")));
 }finally{db.close();}
});
test("stale delivery selection uses the active lease index and never includes sent events",()=>{
 const db=fixture();try{
  assert.deepEqual(db.prepare(STALE_FOLLOW_UP_DELIVERIES_SQL).all(1000).map(r=>r.id),["expired"]);
  assert.ok(db.prepare("EXPLAIN QUERY PLAN "+STALE_FOLLOW_UP_DELIVERIES_SQL).all(1000).some(r=>r.detail.includes("idx_follow_up_events_processing_lease")));
 }finally{db.close();}
});
test("scheduler batches candidate housekeeping but claims each candidate before work; reminder retains its due date on failure",()=>{
 const source=readFileSync(new URL("../src/runtime.ts",import.meta.url),"utf8");
 const body=source.slice(source.indexOf("export async function processFollowUpCandidates("),source.indexOf("async function finishFollowUpCandidate("));
 assert.match(body,/const \[,rows\] = await env\.DB\.batch/);
 assert.match(body,/ORDER BY claimed_at,id LIMIT 100/);
 assert.match(body,/for \(const item of rows\.results \?\? \[\]\) \{[\s\S]*?const claimed = await env\.DB\.prepare/);
 assert.match(source,/SELECT r\.id,r\.customer_id,r\.assistant_id,r\.conversation_id,r\.due_at,r\.payload_json/);
});
