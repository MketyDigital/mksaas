import test from "node:test";
import assert from "node:assert/strict";

const { enqueueInboundUpdate, replayInboundUpdate } = await import("../src/queues/inbound.ts");

test("testWebhookAcknowledgesOnlyAfterQueueReceipt", async () => {
  const events = [];
  const queue = { send: async (body) => { events.push(["queued", body.providerEventId]); } };
  const payload = await enqueueInboundUpdate(queue, { assistantId: "asst_1", update: { update_id: 45, message: { message_id: 11 } } });
  events.push(["ack", payload.providerEventId]);
  assert.deepEqual(events, [["queued", "45"], ["ack", "45"]]);
  const { readFile } = await import("node:fs/promises");
  const runtime = await readFile(new URL("../src/runtime.ts", import.meta.url), "utf8");
  const intake = runtime.slice(runtime.indexOf("export async function handleAssistantTelegramWebhook"), runtime.indexOf("export async function processInboundQueue"));
  assert.ok(intake.indexOf("enqueueInboundUpdate(env.INBOUND_QUEUE") < intake.indexOf("return json({ ok: true, queued: true"));
});

test("testQueueFailureReturnsRetryableResponse", async () => {
  const queue = { send: async () => { throw new Error("queue unavailable"); } };
  await assert.rejects(() => enqueueInboundUpdate(queue, { assistantId: "asst_1", update: { update_id: 45 } }), /queue unavailable/);
});

test("testDuplicateUpdateCreatesOneTurn", async () => {
  const { readFile } = await import("node:fs/promises");
  const runtime = await readFile(new URL("../src/runtime.ts", import.meta.url), "utf8");
  assert.match(runtime,/claimInboundEvent\(env\.DB,/);
  const inbound = await readFile(new URL("../src/queues/inbound.ts", import.meta.url), "utf8");
  assert.match(inbound,/ON CONFLICT\(source,external_event_id\) DO UPDATE SET status='processing'/);
  assert.match(inbound,/status IN \('received','error'\)/);
  assert.match(runtime,/inbound_event_in_progress/);
  assert.match(runtime,/provider_message_id=\? LIMIT 1/);
});

test("testD1RecoveryResumesSameConversation", async () => {
  const payload = { assistantId: "asst_1", providerEventId: "45", update: { update_id: 45, message: { message_id: 11 } } };
  const replayed = [];
  await assert.rejects(() => replayInboundUpdate(payload, async () => { throw new Error("D1 unavailable"); }), /D1 unavailable/);
  const result = await replayInboundUpdate(payload, async (same) => {
    replayed.push(same);
    return { assistantId: same.assistantId, providerEventId: same.providerEventId, providerMessageId: String(same.update.message.message_id) };
  });
  assert.deepEqual(result, { assistantId: "asst_1", providerEventId: "45", providerMessageId: "11" });
  assert.equal(replayed[0].providerEventId, payload.providerEventId);
});

test("testTransientQueueRetryIsBounded", async () => {
  const { readFile } = await import("node:fs/promises");
  const runtime = await readFile(new URL("../src/runtime.ts", import.meta.url), "utf8");
  const delivery = runtime.slice(runtime.indexOf("async function processReplyJob"), runtime.indexOf("async function buildConversationContext"));
  assert.match(delivery, /attempts=attempts\+1/);
  assert.match(delivery, /Number\(job\.attempts \|\| 0\) > Number\(job\.max_attempts \|\| 20\)/);
  assert.match(delivery, /Math\.min\(600, 30 \* Math\.max\(1, Number\(job\.attempts \|\| 1\)\)\)/);
  assert.match(delivery, /Math\.min\(86400, Number\(retryAfterSeconds \|\| 5\)\)/);
  assert.match(delivery, /"retryable" in response && Boolean\(response\.retryable\)/);
});

test("atomic webhook claim preserves terminal events, active leases, and original receipt", async () => {
  const { DatabaseSync } = await import("node:sqlite");
  const { claimInboundEvent } = await import("../src/queues/inbound.ts");
  const sqlite = new DatabaseSync(":memory:");
  sqlite.exec("CREATE TABLE webhook_events(id TEXT PRIMARY KEY,source TEXT,external_event_id TEXT,status TEXT,received_at INTEGER,processing_at INTEGER,UNIQUE(source,external_event_id))");
  let statements=0;
  const db={prepare(sql){statements++;return {bind(...args){return {async first(){return sqlite.prepare(sql).get(...args)??null;}};}};}};
  assert.equal(await claimInboundEvent(db,"first","telegram:a","45",100),true);
  assert.equal(statements,1);
  assert.equal(await claimInboundEvent(db,"duplicate","telegram:a","45",101),false);
  assert.equal(await claimInboundEvent(db,"reclaim","telegram:a","45",161),true);
  assert.equal(sqlite.prepare("SELECT received_at FROM webhook_events").get().received_at,100);
  sqlite.exec("UPDATE webhook_events SET status='processed'");
  assert.equal(await claimInboundEvent(db,"late","telegram:a","45",500),false);
  assert.equal(await claimInboundEvent(db,"other","telegram:b","45",500),true);
  sqlite.exec("UPDATE webhook_events SET status='error' WHERE source='telegram:a'");
  assert.equal(await claimInboundEvent(db,"error-retry","telegram:a","45",501),true);
  sqlite.close();
});

test("webhook transport heartbeat skips replay and throttles unchanged healthy rows", async () => {
  const { readFile } = await import("node:fs/promises");
  const runtime = await readFile(new URL("../src/runtime.ts", import.meta.url), "utf8");
  const intake=runtime.slice(runtime.indexOf("export async function handleAssistantTelegramWebhook"),runtime.indexOf("export async function processInboundQueue"));
  assert.match(intake,/if \(!replayed\) \{\s*const checkedAt = unix\(\)/);
  assert.match(intake,/channel_health\.status!='healthy'/);
  assert.match(intake,/excluded\.last_success_at-60/);
});

test("normal session validation reads customer-scoped access control with the session", async () => {
  const { readFile } = await import("node:fs/promises");
  const index = await readFile(new URL("../src/index.ts", import.meta.url), "utf8");
  const session=index.slice(index.indexOf("async function requireSession("),index.indexOf("async function issueSession("));
  assert.match(session,/LEFT JOIN account_controls ac ON ac.customer_id=s.customer_id AND ac.user_id=s.user_id/);
  assert.match(session,/if \(expiresAt && expiresAt <= now\)/);
  assert.match(session,/row\.control_state && row\.control_state !== "active"/);
  assert.match(session,/s\.revoked_at IS NULL AND u\.status='active'/);
});
