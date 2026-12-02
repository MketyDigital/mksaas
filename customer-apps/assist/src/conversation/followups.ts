const OPPORTUNITY_SIGNAL = /\b(price|pricing|cost|quote|quotation|interested|sign\s?up|register|enrol|enroll|buy|purchase|subscribe|book|order|pay|payment|tomorrow|next week|next month|in\s+\d+\s+(?:hours?|days?|weeks?)|think about|consider|send|follow up|follow-up|get back|contact me|call me|need more information)\b/i;
const EXPLICIT_FUTURE_TIME = /\b(tomorrow|next\s+(?:day|week|month|monday|tuesday|wednesday|thursday|friday|saturday|sunday)|in\s+\d+\s+(?:hours?|days?|weeks?)|after\s+(?:\d+\s+days?|the\s+\d{1,2}(?:st|nd|rd|th)?))\b/i;
const FOLLOW_UP_OPTOUT = /\b(stop\s+(?:sending|messaging|contacting|following\s+up)|don't\s+(?:contact|message|follow\s+up)|do\s+not\s+(?:contact|message|follow\s+up)|unsubscribe|remove\s+me\s+from\s+(?:your\s+)?follow[- ]?ups)\b/i;

export type FollowUpAnalysis = {
  shouldFollowUp: boolean;
  category: string;
  explanation: string;
  confidence: number;
  draft: string;
  delayHours: number;
  explicitTiming: boolean;
};

/** A cheap event prefilter. The model still decides whether the whole conversation warrants follow-up. */
export function mayContainFollowUpSignal(text: string) {
  return OPPORTUNITY_SIGNAL.test(String(text || "").slice(0, 4000));
}

export function hasExplicitFollowUpTiming(text: string) {
  return EXPLICIT_FUTURE_TIME.test(String(text || "").slice(0,4000));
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
    if (shouldFollowUp && (confidence < 0.65 || !draft)) return null;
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
