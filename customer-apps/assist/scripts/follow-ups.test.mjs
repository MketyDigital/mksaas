import assert from "node:assert/strict";
import test from "node:test";

import {
  classifyFollowUpAnalysisFailure,
  followUpDueAt,
  followUpRetryAt,
  hasExplicitFollowUpTiming,
  isClearCustomerDeferral,
  isFollowUpOptOut,
  missesDefaultFollowUpWindow,
  mayContainFollowUpSignal,
  parseFollowUpAnalysis,
  parseTelegramRetryAfter,
} from "../src/conversation/followups.ts";

test("the prefilter catches plausible intent and opt-out without deciding opportunity itself", () => {
  assert.equal(mayContainFollowUpSignal("Could you send me the course price?"), true);
  assert.equal(mayContainFollowUpSignal("Thanks for the quick reply."), false);
  assert.equal(isFollowUpOptOut("Please don't contact me about this again."), true);
  assert.equal(isFollowUpOptOut("Can you explain how I can stop a subscription?"), false);
  assert.equal(isFollowUpOptOut("Don't contact me before Friday about the quote."), false);
  assert.equal(isFollowUpOptOut("Please stop contacting me about the quote."), true);
  assert.equal(isFollowUpOptOut("I do not wish to be contacted again."), true);
  assert.equal(isFollowUpOptOut("No more messages, please."), true);
  assert.equal(isFollowUpOptOut("Wait until I reach out to you."), false);
});

test("natural customer deferrals are eligible for contextual review", () => {
  for (const text of ["I will get back to you", "I will get back to you shortly", "I'll let you know", "I need to check with my partner", "I'm still deciding", "I need some time", "Let me think it over", "I want to talk it over", "Come back to me next week", "I joined successfully", "I have subscribed", "I paid already", "Everything is sorted", "I need more time", "Let me think", "I need to sleep on it", "I need to talk with my wife", "I will confirm tomorrow", "I'm in", "I completed signup", "The transaction was successful", "I received my order", "Everything is all set"]) {
    assert.equal(mayContainFollowUpSignal(text), true, text);
  }
  assert.equal(mayContainFollowUpSignal("Have a good evening."), false);
});

test("clear natural deferrals bypass only the confidence review gate", () => {
  assert.equal(isClearCustomerDeferral("I will get back to you shortly"), true);
  assert.equal(isClearCustomerDeferral("I'll let you know after I speak with my partner"), true);
  assert.equal(isClearCustomerDeferral("Let me have a little time to think"), true);
  assert.equal(isClearCustomerDeferral("I have subscribed successfully"), false);
  assert.equal(isClearCustomerDeferral("Please stop contacting me"), false);
});

test("explicit later timing is required to exceed the 24-hour default cap", () => {
  const later = parseFollowUpAnalysis(JSON.stringify({
    should_follow_up: true, category: "purchase_interest", explanation: "The customer asked to be contacted next week.",
    confidence: 0.9, draft: "As requested, I’m following up about the quote.", delay_hours: 168, explicit_timing: true,
  }));
  assert.equal(later?.delayHours, 168);
  assert.equal(hasExplicitFollowUpTiming("Please remind me next week."), true);
  assert.equal(hasExplicitFollowUpTiming("Please follow up by Friday."), true);
  assert.equal(hasExplicitFollowUpTiming("Check in later today."), true);

  const notExplicit = parseFollowUpAnalysis(JSON.stringify({
    should_follow_up: true, category: "purchase_interest", explanation: "The customer asked for a quote.",
    confidence: 0.9, draft: "Would you like to talk through the quote?", delay_hours: 168, explicit_timing: false,
  }));
  assert.equal(notExplicit?.delayHours, 23);
  assert.equal(followUpDueAt({ messageAt: 1_000, now: 1_000, delayHours: 168, explicitTiming: false, defaultDelayMinutes: 1080 }), 1_000 + 1439 * 60);
});

test("quiet hours do not shift the configured 18-hour follow-up time", () => {
  const messageAt = 1_000;
  assert.equal(followUpDueAt({ messageAt, now: messageAt, delayHours: 18, explicitTiming: false, defaultDelayMinutes: 1080 }), messageAt + 18 * 3600);
});

test("quiet-hour or scheduler delays never send a default follow-up after 24 hours", () => {
  const messageAt = 1_000;
  assert.equal(missesDefaultFollowUpWindow(messageAt, messageAt, messageAt + 18 * 3600, false), false);
  assert.equal(missesDefaultFollowUpWindow(messageAt, messageAt, messageAt + 25 * 3600, false), true);
  assert.equal(missesDefaultFollowUpWindow(messageAt, messageAt + 86400, messageAt + 86400, false), true);
  assert.equal(missesDefaultFollowUpWindow(messageAt, messageAt + 86400, messageAt + 30 * 86400, true), false);
});

test("low-confidence drafts remain reviewable while invalid output and unsafe retries are rejected", () => {
  assert.equal(parseFollowUpAnalysis("not json"), null);
  assert.equal(parseFollowUpAnalysis(JSON.stringify({
    should_follow_up: true, confidence: 0.9, draft: "", explanation: "Open request", delay_hours: 3,
  })), null);
  const lowConfidence = parseFollowUpAnalysis(JSON.stringify({
    should_follow_up: true, confidence: 0.2, draft: "Hello", explanation: "maybe", delay_hours: 3,
  }));
  assert.equal(lowConfidence?.confidence, 0.2);
  assert.equal(classifyFollowUpAnalysisFailure({error:"available_credits"}), "insufficient_mkredit");
  assert.equal(classifyFollowUpAnalysisFailure({error:"monthly_provider_budget"}), "provider_budget_reached");
  assert.equal(classifyFollowUpAnalysisFailure({retryable:true}), "provider_temporarily_unavailable");
  assert.equal(classifyFollowUpAnalysisFailure({responseInvalid:true}), "invalid_model_response");
  assert.equal(followUpRetryAt(100, 60, 1), 160);
  assert.equal(followUpRetryAt(100, 999, 1), 220);
  assert.equal(followUpRetryAt(100, 60, 2), null);
  assert.equal(parseTelegramRetryAfter({ parameters: { retry_after: 12 } }), 12);
  assert.equal(parseTelegramRetryAfter({ parameters: { retry_after: 999_999 } }), 86_400);
  assert.equal(parseTelegramRetryAfter({}), null);
});

