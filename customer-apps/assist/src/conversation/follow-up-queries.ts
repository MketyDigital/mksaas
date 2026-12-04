// One scoped lookup for eligibility, active opportunity and latest candidate.
// Retain the original rowid tie-break for equal-second activity.
export const FOLLOW_UP_ACTIVITY_SQL = `WITH scope(customer_id,assistant_id,conversation_id) AS (VALUES (?,?,?))
 SELECT o.id AS opportunity_id,o.status AS opportunity_status,
        f.status AS last_candidate_status,f.owner_review_only AS last_candidate_owner_review,
        f.last_error AS last_candidate_error,f.created_at AS last_candidate_at
 FROM scope s
 JOIN feature_policy fp ON fp.customer_id=s.customer_id AND fp.conversation_followups_enabled=1
 JOIN follow_up_policies p ON p.customer_id=s.customer_id AND p.assistant_id=s.assistant_id AND p.enabled=1
 LEFT JOIN conversation_opportunities o ON o.customer_id=s.customer_id AND o.assistant_id=s.assistant_id
   AND o.conversation_id=s.conversation_id AND o.status IN ('active','scheduled','waiting_for_customer_interaction','owner_action_required','paused')
 LEFT JOIN follow_up_candidates f ON f.rowid=(
   SELECT latest.rowid FROM follow_up_candidates latest INDEXED BY idx_follow_up_candidates_latest
   WHERE latest.customer_id=s.customer_id AND latest.assistant_id=s.assistant_id AND latest.conversation_id=s.conversation_id
   ORDER BY latest.created_at DESC,latest.rowid DESC LIMIT 1
 ) LIMIT 1`;

export const STALE_FOLLOW_UP_DELIVERIES_SQL = `SELECT id,customer_id,assistant_id,opportunity_id FROM follow_up_events
 INDEXED BY idx_follow_up_events_processing_lease
 WHERE status='processing' AND claimed_at<? ORDER BY claimed_at ASC LIMIT 10`;
