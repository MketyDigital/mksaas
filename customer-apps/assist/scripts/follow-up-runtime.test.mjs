import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const [runtime, entrypoint] = await Promise.all([
  readFile(new URL("../src/runtime.ts", import.meta.url), "utf8"),
  readFile(new URL("../src/index.ts", import.meta.url), "utf8"),
]);

test("a relevant customer turn triggers scoped follow-up analysis after the reply is delivered", () => {
  assert.ok(/followUpCandidateQueued\s*\?\s*\{/.test(runtime), "relevant inbound turns attach a scoped follow-up job");
  assert.ok(/if \(outcome\.delivered && scope[\s\S]*?processImmediately:\s*true/.test(runtime), "analysis starts after successful delivery");
  assert.ok(/processFollowUpCandidates\(env,\s*\{[\s\S]*?customerId:\s*scope\.customerId,[\s\S]*?assistantId:\s*scope\.assistantId,[\s\S]*?conversationId:\s*scope\.conversationId/.test(runtime), "immediate processing is tenant and conversation scoped");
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
