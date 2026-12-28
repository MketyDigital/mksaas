import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";
import { recoverDueReplyJobs, REPLY_RECOVERY_DUE, shouldPrunePromptCache, shouldSyncTelegramCapabilities } from "../src/queues/recovery.ts";
function makeDb(){
 const sqlite=new DatabaseSync(":memory:");
 sqlite.exec(`CREATE TABLE reply_jobs(id TEXT PRIMARY KEY,customer_id TEXT,assistant_id TEXT,status TEXT,due_at INTEGER,last_enqueued_at INTEGER,locked_at INTEGER,updated_at INTEGER,last_error TEXT);
 CREATE TABLE prompt_cache(cache_key TEXT PRIMARY KEY,expires_at INTEGER);
 CREATE INDEX idx_prompt_cache_expiry ON prompt_cache(expires_at);
 CREATE TABLE assistant_channels(customer_id TEXT,assistant_id TEXT,channel TEXT,status TEXT,updated_at INTEGER);
 `);
 sqlite.exec(readFileSync(new URL("../migrations/0056_scheduled_recovery_indexes.sql",import.meta.url),"utf8"));
 const wrap=(sql,params=[])=>({bind(...values){return wrap(sql,values);},async all(){return {results:sqlite.prepare(sql).all(...params)};},async run(){return {meta:{changes:sqlite.prepare(sql).run(...params).changes}};}});
 const db={prepare:sql=>wrap(sql),async batch(stmts){sqlite.exec("BEGIN");try{const out=[];for(const s of stmts)out.push(await s.all());sqlite.exec("COMMIT");return out;}catch(e){sqlite.exec("ROLLBACK");throw e;}}};
 return {db,sqlite};
}
test("due recovery only claims eligible jobs; a repeated run does not re-enqueue",async()=>{
 const {db,sqlite}=makeDb(),now=1800000000;
 const insert=sqlite.prepare("INSERT INTO reply_jobs VALUES (?,'c','a',?,?,?,?,?,NULL)");
 insert.run("due","pending",now-1,null,null,1);
 insert.run("queued","pending",now-1,now-5,null,1);
 insert.run("future","pending",now+1,null,null,1);
 insert.run("stale-queue","retry",now-121,now-121,null,1);
 insert.run("locked","processing",now-1,now-1,now-10,1);
 insert.run("expired-lock","processing",now-1,now-1,now-301,1);
 insert.run("delivered","delivered",1,null,null,1);
 const sent=[],queue={async send(body){sent.push(body.jobId)}};
 assert.deepEqual(await recoverDueReplyJobs(db,queue,now,60_000),{claimed:3,enqueued:3,failed:0});
 assert.deepEqual(sent.sort(),["due","expired-lock","stale-queue"]);
 assert.deepEqual(await recoverDueReplyJobs(db,queue,now,60_000),{claimed:0,enqueued:0,failed:0});
 assert.equal(sqlite.prepare("SELECT status FROM reply_jobs WHERE id='expired-lock'").get().status,"retry");
 assert.equal(sqlite.prepare("SELECT updated_at FROM reply_jobs WHERE id='due'").get().updated_at,1);
 const plan=sqlite.prepare(`EXPLAIN QUERY PLAN SELECT id FROM reply_jobs WHERE status IN ('pending','retry') AND (${REPLY_RECOVERY_DUE})<=? ORDER BY (${REPLY_RECOVERY_DUE}),id LIMIT 100`).all(now);
 assert.ok(plan.some(r=>String(r.detail).includes("idx_reply_jobs_recovery_due")));
 sqlite.close();
});
test("failed or ambiguous queue send retains recoverability and does not reopen terminal jobs",async()=>{
 const {db,sqlite}=makeDb(),now=1800000000;
 sqlite.exec(`INSERT INTO reply_jobs VALUES ('a','c','a','pending',${now-1},NULL,NULL,1,NULL)`);
 assert.deepEqual(await recoverDueReplyJobs(db,{async send(){throw Error("unavailable")}},now,60_000),{claimed:1,enqueued:0,failed:1});
 assert.match(sqlite.prepare("SELECT last_error FROM reply_jobs").get().last_error,/requeue_failed/);
 assert.deepEqual(await recoverDueReplyJobs(db,{async send(){throw Error("should not send")}},now+60,60_000),{claimed:0,enqueued:0,failed:0});
 assert.deepEqual(await recoverDueReplyJobs(db,{async send(){sqlite.exec("UPDATE reply_jobs SET status='delivered'");throw Error("ambiguous")}},now+120,60_000),{claimed:1,enqueued:0,failed:1});
 assert.equal(sqlite.prepare("SELECT status FROM reply_jobs").get().status,"delivered");
 assert.deepEqual(await recoverDueReplyJobs(db,{async send(){throw Error("should not send")}},now+240,60_000),{claimed:0,enqueued:0,failed:0});
 sqlite.close();
});
test("cache housekeeping is independent of queue recovery and only runs every fifteen scheduled minutes",async()=>{
 const {db,sqlite}=makeDb(),now=1800000000;
 sqlite.exec(`INSERT INTO prompt_cache VALUES ('expired',${now-1}),('current',${now+1})`);
 assert.equal(shouldPrunePromptCache(14*60_000),false);
 assert.equal(shouldPrunePromptCache(15*60_000),true);
 await recoverDueReplyJobs(db,{async send(){}},now,14*60_000);
 assert.equal(sqlite.prepare("SELECT COUNT(*) n FROM prompt_cache").get().n,2);
 await recoverDueReplyJobs(db,{async send(){}},now,15*60_000);
 assert.equal(sqlite.prepare("SELECT cache_key FROM prompt_cache").get().cache_key,"current");
 sqlite.close();
});

test("legacy Telegram repair runs every five minutes, not on every scheduled tick",()=>{
 assert.equal(shouldSyncTelegramCapabilities(4*60_000),false);
 assert.equal(shouldSyncTelegramCapabilities(5*60_000),true);
 assert.equal(shouldSyncTelegramCapabilities(6*60_000),false);
 assert.equal(shouldSyncTelegramCapabilities(10*60_000),true);
 const index=readFileSync(new URL("../src/index.ts",import.meta.url),"utf8");
 const runtime=readFileSync(new URL("../src/runtime.ts",import.meta.url),"utf8");
 assert.match(index,/shouldSyncTelegramCapabilities\(_controller\.scheduledTime\)/);
 assert.match(runtime,/INSERT INTO telegram_webhook_capabilities\(assistant_id,customer_id,version,last_synced_at,last_error\)\s+VALUES \(\?,\?,2,\?,NULL\)/);
 assert.match(runtime,/last_used_at IS NULL OR last_used_at<\?/);
});

test("expired prompt cleanup is oldest-first, bounded, and never deletes live cache entries",async()=>{
 const {db,sqlite}=makeDb(),now=1800000000;
 const add=sqlite.prepare("INSERT INTO prompt_cache VALUES (?,?)");
 for(let i=0;i<501;i++)add.run("expired-"+String(i).padStart(3,"0"),now-501+i);
 add.run("boundary",now);add.run("live",now+1);
 const queue={async send(){throw Error("no reply jobs expected")}};
 await recoverDueReplyJobs(db,queue,now,15*60_000);
 assert.equal(sqlite.prepare("SELECT COUNT(*) n FROM prompt_cache").get().n,253);
 assert.equal(sqlite.prepare("SELECT 1 FROM prompt_cache WHERE cache_key='expired-000'").get(),undefined);
 assert.ok(sqlite.prepare("SELECT 1 FROM prompt_cache WHERE cache_key='expired-250'").get());
 await recoverDueReplyJobs(db,queue,now,30*60_000);
 assert.equal(sqlite.prepare("SELECT COUNT(*) n FROM prompt_cache").get().n,3);
 await recoverDueReplyJobs(db,queue,now,45*60_000);
 assert.deepEqual(sqlite.prepare("SELECT cache_key FROM prompt_cache").all().map(r=>r.cache_key),["live"]);
 assert.ok(sqlite.prepare("EXPLAIN QUERY PLAN SELECT cache_key FROM prompt_cache WHERE expires_at<=? ORDER BY expires_at,cache_key LIMIT 250").all(now).some(r=>r.detail.includes("idx_prompt_cache_expiry")));
 sqlite.close();
});


test("recovery publishes due jobs in a single batch when supported",async()=>{
 const {db,sqlite}=makeDb(),now=1800000000;
 const insert=sqlite.prepare("INSERT INTO reply_jobs VALUES (?,'c','a','pending',?,NULL,NULL,1,NULL)");
 for(let i=0;i<105;i++)insert.run('job-'+String(i).padStart(3,'0'),now-1);
 const batches=[];
 const queue={async send(){assert.fail('must not use individual enqueue');},async sendBatch(messages,options){batches.push(messages);assert.equal(options.delaySeconds,0);}};
 assert.deepEqual(await recoverDueReplyJobs(db,queue,now,60_000),{claimed:100,enqueued:100,failed:0});
 assert.equal(batches.length,1);assert.equal(batches[0].length,100);
 assert.equal(new Set(batches[0].map(x=>x.body.jobId)).size,100);
 assert.deepEqual(await recoverDueReplyJobs(db,queue,now,60_000),{claimed:5,enqueued:5,failed:0});
 assert.equal(batches.length,2);assert.equal(batches[1].length,5);
 assert.deepEqual(await recoverDueReplyJobs(db,queue,now,60_000),{claimed:0,enqueued:0,failed:0});
 sqlite.close();
});
test("ambiguous batch enqueue does not send individual duplicates or overwrite delivered jobs",async()=>{
 const {db,sqlite}=makeDb(),now=1800000000;
 sqlite.exec(`INSERT INTO reply_jobs VALUES ('a','c','a','pending',${now-1},NULL,NULL,1,NULL),('b','c','a','pending',${now-1},NULL,NULL,1,NULL)`);
 const queue={async send(){assert.fail('ambiguous batch must not fall back to individual sends');},async sendBatch(){sqlite.exec("UPDATE reply_jobs SET status='delivered' WHERE id='a'");throw Error('uncertain transport');}};
 assert.deepEqual(await recoverDueReplyJobs(db,queue,now,60_000),{claimed:2,enqueued:0,failed:2});
 assert.equal(sqlite.prepare("SELECT status FROM reply_jobs WHERE id='a'").get().status,'delivered');
 assert.equal(sqlite.prepare("SELECT last_error FROM reply_jobs WHERE id='a'").get().last_error,null);
 assert.match(sqlite.prepare("SELECT last_error FROM reply_jobs WHERE id='b'").get().last_error,/requeue_failed/);
 assert.deepEqual(await recoverDueReplyJobs(db,queue,now+60,60_000),{claimed:0,enqueued:0,failed:0});
 sqlite.close();
});
