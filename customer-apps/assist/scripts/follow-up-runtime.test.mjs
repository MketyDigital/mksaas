import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const [runtime, entrypoint] = await Promise.all([
  readFile(new URL("../src/runtime.ts", import.meta.url), "utf8"),
  readFile(new URL("../src/index.ts", import.meta.url), "utf8"),
]);

test("a relevant customer turn triggers scoped due-only follow-up processing after the reply is delivered", () => {
  assert.ok(/followUpCandidateQueued\s*\?\s*\{/.test(runtime), "relevant inbound turns attach a scoped follow-up job");
  assert.ok(/if \(outcome\.delivered && scope[\s\S]*?processFollowUpCandidates\(env,/.test(runtime), "due-only processing after successful delivery");
  assert.doesNotMatch(runtime, /processImmediately/);
  assert.match(runtime, /status=\x27pending\x27 AND due_at<=\?/);
  assert.match(runtime, /Math\.max\(now \+ 60, input\.resumeAt \?\? 0\)/);
  assert.ok(/processFollowUpCandidates\(env,\s*\{[\s\S]*?customerId:\s*scope\.customerId,[\s\S]*?assistantId:\s*scope\.assistantId,[\s\S]*?conversationId:\s*scope\.conversationId/.test(runtime), "processing is tenant and conversation scoped");
  assert.ok(/async queue\(batch: any, env: Env, ctx: ExecutionContext\)[\s\S]*?processReplyQueue\(batch, env, ctx\)/.test(entrypoint), "queue execution context is passed for background work");
  assert.ok(entrypoint.includes("processFollowUpCandidates(env)"), "scheduled processing remains as recovery");
  assert.ok(runtime.includes("const failedCandidate = String(recentState?.last_candidate_status || \"\") === \"failed\""), "a later customer turn rechecks a previously failed analysis");
  assert.ok(runtime.includes("analysis.confidence < 0.65 && !isClearCustomerDeferral"), "clear deferrals are not blocked by a low confidence score");
});

test("follow-up analysis shows safe failure reasons and retries only transient failures", () => {
  assert.ok(runtime.includes("provider_retry_pending"), "temporary failure is visible while retrying");
  assert.ok(runtime.includes("followUpRetryAt(now, resultRetryAfter"), "retry delay is bounded");
  assert.ok(/malformed structured answer[\s\S]*?const retryableFailure = analysisResult\.ok \|\| resultRetryable/.test(runtime), "invalid model output receives one bounded retry");
  assert.ok(runtime.includes("'insufficient_mkredit','provider_budget_reached','model_unavailable'"), "safe failure reasons are exposed to the portal");
  assert.ok(runtime.includes("classifyFollowUpAnalysisFailure({error, retryable:classified.retryable"), "unexpected failures are stored without raw provider text");
});

 test("active opportunity ignores only exact customer acknowledgements when no analysis is pending or failed", () => {
  const fn = runtime.slice(runtime.indexOf("async function recordFollowUpActivity"), runtime.indexOf("export async function processFollowUpCandidates"));
  const guard = fn.match(/&& (\/\^.*?\/iu)\.test\(input\.text\.trim\(\)\)/)?.[1];
  assert.ok(guard);
  const pattern = new RegExp(guard.slice(1,-3),"iu");
  for (const value of ["Okay","Thanks!","Thank you","👍🏽","Noted."]) assert.equal(pattern.test(value),true,value);
  for (const value of ["Okay, I paid","Thanks, how much?","No","Yes","Stop contacting me","👍 I registered"]) assert.equal(pattern.test(value),false,value);
  assert.match(fn,/activeOpportunityId && !pendingCandidate && !failedCandidate && input.role === "user"/);
});


test("terminal reply replay does not restart scoped follow-up analysis",()=>{
 const start=runtime.indexOf('async function processReplyJob(');
 const end=runtime.indexOf('if (Number(job.due_at',start);
 assert.ok(start>=0&&end>start);
 const terminalPath=runtime.slice(start,end);
 assert.match(terminalPath,/\["delivered","failed","superseded","cancelled"\]/);
 assert.doesNotMatch(terminalPath,/delivered:\s*(?:true|String\(job.status\))/);
 assert.ok(entrypoint.includes("processFollowUpCandidates(env)"));
});
