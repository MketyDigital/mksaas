import assert from "node:assert/strict";
import test from "node:test";
import { readFile } from "node:fs/promises";

const runtime = await readFile(new URL("../src/runtime.ts", import.meta.url), "utf8");
const notifications = runtime.slice(runtime.indexOf("async function notifyFollowUpAction"), runtime.indexOf("function followUpOwnerReasonLabel"));
const callback = runtime.slice(runtime.indexOf("async function processFollowUpTelegramCallback"), runtime.indexOf("async function telegramEditMessageWithMarkup"));

test("follow-up owner DMs use each linked owner's active recovery bot and preference", () => {
  assert.match(notifications, /u\.telegram_recovery_assistant_id AS delivery_assistant_id/);
  assert.match(notifications, /da\.status='active'/);
  assert.match(notifications, /dc\.channel='telegram' AND dc\.status='active'/);
  assert.match(notifications, /p\.kind='follow_up_action'/);
});

test("follow-up group alerts stay private and require an in-scope linked destination", () => {
  assert.match(notifications, /json_each\(d\.assistant_scope_json\)/);
  assert.match(notifications, /This internal group alert contains no customer message or private conversation text/);
  assert.doesNotMatch(notifications.slice(notifications.indexOf("const groupText"), notifications.indexOf("const markup")), /\$\{draft\}/);
  assert.match(notifications, /message_thread_id/);
});

test("Telegram send actions recheck linked owner or group reply permission and never retry unknown delivery", () => {
  assert.match(callback, /u\.telegram_recovery_assistant_id=\?/);
  assert.match(callback, /COALESCE\(p\.can_reply,0\)=1/);
  assert.match(callback, /d\.status='active'/);
  assert.match(callback, /String\(event\.status\)==="owner_action_required"/);
  assert.match(callback, /delivery_outcome_unknown/);
  assert.match(callback, /processDueFollowUps\(env,String\(event\.id\),false\)/);
});

test("owner notifications expose native Send and Telegram Copy only for short safe drafts", () => {
  assert.match(notifications, /callback_data:`fu:\$\{eventId\}`/);
  assert.match(notifications, /codePoints<=256/);
  assert.match(notifications, /copy_text:\{text:draft\}/);
  assert.match(callback, /Array\.from\(draft\)\.length<=256/);
});

test("scheduled follow-ups are cancelled by newer customer or human activity, not an assistant reply", () => {
  const processor = runtime.slice(runtime.indexOf("export async function processDueFollowUps"), runtime.indexOf("async function finishFollowUpEvent"));
  assert.match(processor, /m\.role IN \('user','human'\)[\s\S]*?AS latest_external_activity_id/);
  assert.match(processor, /latest_external_activity_id[\s\S]*?evidence_message_id/);
  assert.doesNotMatch(processor, /AS latest_message_role/);
  assert.match(processor, /last_customer_message_at[\s\S]*?now-86400/);
  assert.match(processor, /rights\.can_reply!==true/);
  assert.doesNotMatch(processor, /isQuietHour/);
});

 test("private notification uses portal draft and callback rejects changed drafts", () => {
  assert.match(notifications,/event \? \(event\.opportunity_draft \|\| ""\)/);
  assert.match(callback,/o\.draft_text AS opportunity_draft/);
  assert.match(callback,/shownDraftMatches/);
  assert.match(callback,/draft_text=CASE WHEN \?=1 THEN \? ELSE draft_text END/);
  assert.match(callback,/AND \(\?=0 OR o\.draft_text=\?\)/);
});

test("failed reanalysis reports exact reason and scoped saved portal draft without creating a send action",()=>{
 assert.match(runtime,/opportunityId:String\(existing\.id\),reason:failureReason,draft:"",allowSend:false/);
 assert.match(notifications,/WHERE id=\? AND customer_id=\? AND assistant_id=\? AND conversation_id=\? AND status='owner_action_required' AND blocked_reason=\?/);
 assert.match(notifications,/savedOpportunity\?\.draft_text/);
 assert.match(notifications,/Previous saved portal draft \(new review failed; verify before replying\)/);
 assert.match(notifications,/Boolean\(eventId\).*input\.allowSend/);
 assert.match(notifications,/draft && !savedOpportunity && codePoints<=256/);
});

test("Telegram only escalates actionable follow-up failures", async () => {
  const { followUpTelegramAlertScope } = await import("../src/conversation/followups.ts");
  for (const reason of ["automatic_sending_disabled","low_confidence_review","default_follow_up_window_expired","business_reply_window_expired","recipient_opted_out","provider_temporarily_unavailable","invalid_model_response","insufficient_mkredit","telegram_rate_limited","telegram_delivery_rejected","telegram_rate_limited_after_retries","human_handoff_open"]) {
    assert.equal(followUpTelegramAlertScope(reason), null, reason);
  }
  assert.equal(followUpTelegramAlertScope("delivery_outcome_unknown"), "event");
  assert.equal(followUpTelegramAlertScope("business_reply_right_missing"), "assistant");
  assert.equal(followUpTelegramAlertScope("assistant_telegram_token_unavailable"), "assistant");
  assert.equal(followUpTelegramAlertScope("telegram_delivery_rejected", true), "event");
  assert.match(notifications, /if\(!alertScope\) return/);
  assert.match(notifications, /INSERT OR IGNORE INTO audit_events/);
  assert.match(notifications, /if\(!Number\(alertClaim\.meta\.changes\|\|0\)\) return/);
});
