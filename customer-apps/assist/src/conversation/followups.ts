const OPPORTUNITY_SIGNAL = /\b(price|pricing|cost|quote|quotation|interested|sign\s?up|register|enrol|enroll|buy|purchase|subscribe|book|order|pay|payment|tomorrow|next week|next month|in\s+\d+\s+(?:hours?|days?|weeks?)|think about|consider|decide later|check with|let you know|still deciding|weigh my options|need some time|need more time|need time to decide|let me think|think it over|sleep on it|talk it over|talk with|discuss with|discuss it with|come back to you|get back with you|reach out|respond later|confirm|not yet|joined|i'm in|enrolled|signed up|subscribed|registered|completed|finished|paid|payment (?:is )?complete|transaction (?:was )?successful|received(?: it| my order)?|sorted(?: it)?|all set|all done|no longer need|send|follow up|follow-up|get back|contact me|call me|need more information)\b/i;
const EXPLICIT_FUTURE_TIME = /\b(tomorrow|later\s+today|this\s+(?:morning|afternoon|evening)|next\s+(?:day|week|month|monday|tuesday|wednesday|thursday|friday|saturday|sunday)|in\s+\d+\s+(?:hours?|days?|weeks?)|after\s+(?:\d+\s+days?|the\s+\d{1,2}(?:st|nd|rd|th)?)|(?:before|by|on|until)\s+(?:the\s+)?(?:monday|tuesday|wednesday|thursday|friday|saturday|sunday|\d{1,2}(?:st|nd|rd|th)?(?:\s+of\s+[a-z]+)?))\b/i;
const CLEAR_DEFERRAL = /\b(?:i|we)\s*(?:will|'ll)\s+(?:get\s+back\s+to\s+you|be\s+in\s+touch|reach\s+out|contact\s+you|respond|let\s+you\s+know|come\s+back\s+to\s+you|confirm)\b|\b(?:let\s+me|give\s+me)\s+(?:(?:have|take)\s+)?(?:some|more|a\s+little|a\s+bit\s+of)\s+time\b|\bneed\s+to\s+(?:think\s+(?:about\s+it|it\s+over)|check\s+with|discuss\s+(?:it\s+)?with|talk\s+(?:it\s+)?over)\b/i;
const FOLLOW_UP_OPTOUT = /\b(?:stop|cease|end)\s+(?:sending\s+(?:me\s+)?(?:messages?|follow[- ]?ups?)|messaging\s+me|contacting\s+me|following\s+up(?:\s+with\s+me)?|all\s+messages?)\b|\b(?:unsubscribe|opt\s+out)\b|\bremove\s+me\s+from\s+(?:your\s+)?follow[- ]?ups\b|\b(?:don't|do\s+not|do\s+not\s+want\s+to)\s+(?:contact|message|follow[- ]?up)(?:\s+me)?(?:\s+(?:again|anymore|in\s+the\s+future|about\s+this|at\s+all))?\b(?!(?:\s+me)?\s+(?:until|before|after|next|tomorrow|on)\b)|\b(?:don't|do\s+not)\s+want\s+to\s+be\s+contacted\b|\bdo\s+not\s+wish\s+to\s+be\s+contacted\b|\bno\s+more\s+(?:messages|calls|follow[- ]?ups)\b|\bleave\s+me\s+alone\b/i;

export type FollowUpAnalysis = {
  shouldFollowUp: boolean;
  category: string;
  explanation: string;
  confidence: number;
  draft: string;
  delayHours: number;
  explicitTiming: boolean;
};

export function classifyFollowUpAnalysisFailure(input: {
  error?: unknown;
  retryable?: boolean;
  responseInvalid?: boolean;
}) {
  const error = String(input.error || "").trim().toLowerCase();
  if (error === "available_credits") return "insufficient_mkredit";
  if (error === "monthly_provider_budget") return "provider_budget_reached";
  if (error === "model_route_unavailable" || error === "published_prompt_unavailable") return "model_unavailable";
  if (error === "commercial_policy_unavailable") return "account_policy_unavailable";
  if (error === "account_billing_past_due") return "billing_attention_required";
  if (error === "provider_attempt_reconciliation_required") return "provider_result_pending";
  if (input.retryable) return "provider_temporarily_unavailable";
  if (input.responseInvalid) return "invalid_model_response";
  return "analysis_unavailable";
}

export function followUpRetryAt(now: number, retryAfterSeconds: unknown, attempts: number) {
  if (attempts >= 2) return null;
  const requested = Number(retryAfterSeconds);
  const delay = Number.isFinite(requested) ? Math.max(15, Math.min(120, Math.trunc(requested))) : 30;
  return now + delay;
}

/** A cheap event prefilter. The model still decides whether the whole conversation warrants follow-up. */
export function mayContainFollowUpSignal(text: string) {
  return OPPORTUNITY_SIGNAL.test(String(text || "").slice(0, 4000));
}

export function hasExplicitFollowUpTiming(text: string) {
  return EXPLICIT_FUTURE_TIME.test(String(text || "").slice(0,4000));
}

export function isClearCustomerDeferral(text: string) {
  return CLEAR_DEFERRAL.test(String(text || "").slice(0,4000));
}

export function isFollowUpOptOut(text: string) {
  return FOLLOW_UP_OPTOUT.test(String(text||"").slice(0,2000));
}

export function parseFollowUpAnalysis(value: string): FollowUpAnalysis | null {
  const source = String(value || "").trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "");
  const start = source.indexOf("{");
  const end = source.lastIndexOf("}");
  if (start < 0 || end <= start) return null;
  try {
    const result = JSON.parse(source.slice(start, end + 1));
    if (!result || typeof result !== "object") return null;
    const shouldFollowUp = result.should_follow_up === true;
    const explicitTiming = result.explicit_timing === true;
    const confidence = Number(result.confidence);
    const delayHours = Number(result.delay_hours);
    const category = String(result.category || "conversation_follow_up").trim().slice(0, 64);
    const explanation = String(result.explanation || "").trim().slice(0, 500);
    const draft = String(result.draft || "").trim().slice(0, 1200);
    if (!Number.isFinite(confidence) || !Number.isFinite(delayHours) || !explanation) return null;
    if (shouldFollowUp && !draft) return null;
    return {
      shouldFollowUp,
      category: /^[a-z0-9_-]+$/i.test(category) ? category : "conversation_follow_up",
      explanation,
      confidence: Math.max(0, Math.min(1, confidence)),
      draft,
      // Without an explicit customer commitment, the follow-up must stay inside 24 hours.
      delayHours: explicitTiming ? Math.max(1, Math.min(720, delayHours)) : Math.max(1, Math.min(23, delayHours)),
      explicitTiming,
    };
  } catch {
    return null;
  }
}

export function followUpDueAt(input: {
  messageAt: number;
  now: number;
  delayHours: number;
  explicitTiming: boolean;
  defaultDelayMinutes: number;
}) {
  const defaultDelay = Math.max(60, Math.min(1439, Math.trunc(input.defaultDelayMinutes || 1080)));
  const requestedDelay = Number.isFinite(input.delayHours) ? Math.trunc(input.delayHours * 60) : defaultDelay;
  const boundedDelay = input.explicitTiming
    ? Math.max(60, Math.min(43200, requestedDelay))
    : Math.max(60, Math.min(1439, requestedDelay));
  return Math.max(input.now + 60, input.messageAt + boundedDelay * 60);
}

export function missesDefaultFollowUpWindow(messageAt: number, now: number, dueAt: number, explicitTiming: boolean) {
  if (explicitTiming) return false;
  const deadline = messageAt + 86400;
  return now >= deadline || dueAt > deadline;
}


export function parseTelegramRetryAfter(response: any): number | null {
  const retryAfter = Number(response?.parameters?.retry_after);
  return Number.isFinite(retryAfter) && retryAfter > 0 ? Math.min(86400, Math.trunc(retryAfter)) : null;
}

/** Telegram is an escalation channel, not a copy of the portal follow-up queue. */
export function followUpTelegramAlertScope(reason: string, manualAttempt = false): "assistant" | "event" | null {
  if (reason === "delivery_outcome_unknown") return "event";
  if (["business_connection_disabled", "business_reply_right_missing", "assistant_telegram_token_unavailable"].includes(reason)) return "assistant";
  if (manualAttempt && ["telegram_delivery_rejected", "telegram_rate_limited_after_retries", "conversation_destination_missing"].includes(reason)) return "event";
  return null;
}
