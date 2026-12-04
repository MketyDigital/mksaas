import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";
import { SettlementJournal } from "../src/billing/settlement-journal.ts";
import { inspectDueAttemptProjections, nextAttemptInspection } from "../src/billing/attempt-inspection.ts";
import { recordAttemptProjection } from "../src/billing/reconciliation.ts";

const now=1800000000;
const fields=`attempt_id TEXT PRIMARY KEY,customer_id TEXT NOT NULL,
 reservation_id TEXT NOT NULL,request_hash TEXT NOT NULL,model_alias TEXT NOT NULL,conversation_id TEXT NOT NULL DEFAULT '',
 provider TEXT NOT NULL,model TEXT NOT NULL,status TEXT NOT NULL,started_at INTEGER NOT NULL,updated_at INTEGER NOT NULL,
 input_units INTEGER,output_units INTEGER,reasoning_units INTEGER,provider_cost_micros INTEGER,rate_snapshot_json TEXT NOT NULL DEFAULT '{}',
 requested_reasoning_mode TEXT NOT NULL DEFAULT 'standard',applied_reasoning_mode TEXT NOT NULL DEFAULT 'standard',resolved_at INTEGER`;
function makeDb(){
 const sqlite=new DatabaseSync(":memory:");
 sqlite.exec(`CREATE TABLE inference_attempt_index(${fields},assistant_id TEXT NOT NULL,reply_job_id TEXT,media_kind TEXT);
 CREATE TABLE workload_inference_attempt_index(${fields},workload_type TEXT NOT NULL,workload_id TEXT NOT NULL);
 `);
 sqlite.exec(readFileSync(new URL("../migrations/0055_attempt_inspection_budget.sql",import.meta.url),"utf8"));
 let calls=0;
 const wrap=(sql,params=[])=>({bind(...values){return wrap(sql,values);},async first(){calls++;return sqlite.prepare(sql).get(...params)??null;},
 async all(){calls++;return {results:sqlite.prepare(sql).all(...params)};},async run(){calls++;return {meta:{changes:sqlite.prepare(sql).run(...params).changes}};}});
 const db={prepare:sql=>wrap(sql),async batch(stmts){const out=[];for(const s of stmts)out.push(await s.all());return out;}};
 return {sqlite,db,calls:()=>calls};
}
function makeNamespace(){
 const records=new Map(),calls=[];
 const getJournal=name=>{
   if(!records.has(name)){
     const data=new Map(),io={batchReads:0,batchWrites:0};
     const storage={async get(k){return structuredClone(data.get(k));},async put(k,v){data.set(k,structuredClone(v));},
       async transaction(fn){const copy=new Map(data);const result=await fn({
         async get(k){if(Array.isArray(k)){io.batchReads++;return new Map(k.filter(key=>copy.has(key)).map(key=>[key,structuredClone(copy.get(key))]));}return structuredClone(copy.get(k));},
         async put(k,v){if(typeof k==="object"){io.batchWrites++;for(const [key,value] of Object.entries(k))copy.set(key,structuredClone(value));}else copy.set(k,structuredClone(v));}
       });data.clear();for(const [k,v] of copy)data.set(k,v);return result;}};
     records.set(name,{data,io,journal:new SettlementJournal({storage})});
   }
   return records.get(name);
 };
 return {getJournal,calls,namespace:{idFromName:n=>n,get:n=>({fetch:async(url,init)=>{calls.push(n);return getJournal(n).journal.fetch(new Request(url,init));}})}};
}
const projection=(attemptId,extra={})=>({attemptId,customerId:"c1",assistantId:"a1",reservationId:"res",requestHash:"hash",modelAlias:"alias",provider:"route",model:"initial",rateSnapshot:{},...extra});
const identity=(attemptId,extra={})=>({attemptId,customerId:"c1",assistantId:"a1",reservationId:"res",requestHash:"hash",provider:"route",model:"initial",idempotencyKey:attemptId,startedAt:1,...extra});

test("due maintenance uses partial indexes, one RPC per scope, backs off and does not rewrite unchanged audit timestamps",async()=>{
 const {db,sqlite}=makeDb(),{namespace,getJournal,calls}=makeNamespace();
 const a=getJournal("c1:a1"),b=getJournal("c1:api_key:k1");
 for(const id of ["u1","u2","missing","settled","fresh","result","old-started"]){
   await recordAttemptProjection(db,projection(id));
   if(id!=="missing")await a.journal.recordAttemptStarted(identity(id));
 }
 await recordAttemptProjection(db,projection("api",{assistantId:undefined,workloadType:"api_key",workloadId:"k1"}));
 await b.journal.recordAttemptStarted(identity("api",{assistantId:undefined,workloadType:"api_key",workloadId:"k1"}));
 for(const id of ["u1","u2"])await a.journal.markAttemptUnknown(identity(id));
 await b.journal.markAttemptUnknown(identity("api",{assistantId:undefined,workloadType:"api_key",workloadId:"k1"}));
 await a.journal.recordAttemptResult(identity("result"),{responseText:"private provider response",inputUnits:3,outputUnits:4,providerCostMicros:5,credits:6,metadata:{provider:"actual",providerModel:"actual-model"}});
 sqlite.exec(`UPDATE inference_attempt_index SET updated_at=${now-120},status='unknown_outcome' WHERE attempt_id IN ('u1','u2'); UPDATE inference_attempt_index SET updated_at=${now-120} WHERE attempt_id IN ('missing','result','old-started'); UPDATE inference_attempt_index SET status='settled',updated_at=1 WHERE attempt_id='settled'; UPDATE inference_attempt_index SET updated_at=${now} WHERE attempt_id='fresh'; UPDATE workload_inference_attempt_index SET status='unknown_outcome',updated_at=${now-120}`);
 a.data.get("attempt:old-started").updatedAt=Date.now()-360000;
 const query=sqlite.prepare("EXPLAIN QUERY PLAN SELECT attempt_id FROM inference_attempt_index WHERE status IN ('started','unknown_outcome','result_recorded') AND MAX(updated_at+60,inspection_not_before)<=? ORDER BY MAX(updated_at+60,inspection_not_before),attempt_id LIMIT 50").all(now);
 assert.ok(query.some(r=>String(r.detail).includes("idx_assist_attempt_inspection_due")));
 assert.deepEqual(await inspectDueAttemptProjections(db,namespace,now),{inspected:6,rpcs:2});
 assert.deepEqual(calls.sort(),["c1:a1","c1:api_key:k1"]);
 assert.deepEqual(a.io,{batchReads:1,batchWrites:1});
 assert.deepEqual(b.io,{batchReads:1,batchWrites:0});
 const u=sqlite.prepare("SELECT * FROM inference_attempt_index WHERE attempt_id='u1'").get();
 assert.equal(u.updated_at,now-120);assert.equal(u.inspection_not_before,now+900);
 const result=sqlite.prepare("SELECT * FROM inference_attempt_index WHERE attempt_id='result'").get();
 assert.equal(result.status,"result_recorded");assert.equal(result.provider,"actual");assert.equal(result.input_units,3);
 assert.equal(sqlite.prepare("SELECT status FROM inference_attempt_index WHERE attempt_id='old-started'").get().status,"unknown_outcome");
 assert.equal(sqlite.prepare("SELECT inspection_not_before FROM inference_attempt_index WHERE attempt_id='missing'").get().inspection_not_before,now+300);
 assert.deepEqual(await inspectDueAttemptProjections(db,namespace,now+1),{inspected:0,rpcs:0});
 const compact=await a.journal.inspectAttempts({customerId:"c1",assistantId:"a1",attemptIds:["result"]});
 assert.equal(compact[0].result.responseText,undefined);
 assert.equal(nextAttemptInspection(null,now),now+300);
 sqlite.close();
});

test("projection writes use one insert roundtrip, replay validates identity without reopening resolved attempts",async()=>{
 const {db,sqlite,calls}=makeDb();
 const p=projection("attempt");
 await recordAttemptProjection(db,p);assert.equal(calls(),1);
 sqlite.exec("UPDATE inference_attempt_index SET status='settled',updated_at=12 WHERE attempt_id='attempt'");
 await recordAttemptProjection(db,p);
 assert.equal(calls(),3);
 assert.equal(sqlite.prepare("SELECT status FROM inference_attempt_index").get().status,"settled");
 await assert.rejects(()=>recordAttemptProjection(db,{...p,customerId:"other"}),/attempt_projection_identity_conflict/);
 sqlite.exec("UPDATE inference_attempt_index SET status='not_submitted' WHERE attempt_id='attempt'");
 await assert.rejects(()=>recordAttemptProjection(db,{...p,requestHash:"other"}),/attempt_projection_identity_conflict/);
 assert.equal(sqlite.prepare("SELECT status FROM inference_attempt_index").get().status,"not_submitted");
 await recordAttemptProjection(db,p);
 assert.equal(sqlite.prepare("SELECT status FROM inference_attempt_index").get().status,"started");
 sqlite.close();
});

test("inspection respects concurrent projection transition and journal scope; duplicate settlement is no-write",async()=>{
 const {db,sqlite}=makeDb(),{namespace,getJournal}=makeNamespace();
 await recordAttemptProjection(db,projection("race"));
 sqlite.exec(`UPDATE inference_attempt_index SET updated_at=${now-120} WHERE attempt_id='race'`);
 const a=getJournal("c1:a1");
 await a.journal.recordAttemptStarted(identity("race"));
 await a.journal.recordAttemptResult(identity("race"),{responseText:"result",inputUnits:1,outputUnits:1,providerCostMicros:1,credits:1});
 const underlying=namespace.get;
 namespace.get=name=>({fetch:async(url,init)=>{
   const res=await underlying(name).fetch(url,init);
   sqlite.exec(`UPDATE inference_attempt_index SET status='settled',updated_at=${now} WHERE attempt_id='race'`);
   return res;
 }});
 await inspectDueAttemptProjections(db,namespace,now);
 assert.equal(sqlite.prepare("SELECT status FROM inference_attempt_index").get().status,"settled");
 await assert.rejects(()=>a.journal.inspectAttempts({customerId:"other",assistantId:"a1",attemptIds:["race"]}),/attempt_scope_mismatch/);
 await a.journal.markAttemptSettled({...identity("race"),settlementId:"res"});
 const prior=await a.journal.getAttempt(identity("race"));
 await a.journal.markAttemptSettled({...identity("race"),settlementId:"res"});
 assert.deepEqual(await a.journal.getAttempt(identity("race")),prior);
 await assert.rejects(()=>a.journal.markAttemptSettled({...identity("race"),settlementId:"other"}),/settlement_identity_conflict/);
 sqlite.close();
});
