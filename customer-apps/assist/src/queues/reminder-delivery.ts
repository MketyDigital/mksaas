// A reminder may be sent only after a durable conditional claim. Once a
// transport call has started, an unknown outcome must never be blindly resent.
export const REMINDER_CLAIM_SQL = `UPDATE reminders SET status='sending',delivery_claimed_at=?
 WHERE id=? AND customer_id=? AND assistant_id=? AND status='scheduled'
 AND due_at=? AND attempts=? AND due_at<=?
 AND EXISTS (SELECT 1 FROM conversations c
   WHERE c.id=reminders.conversation_id AND c.customer_id=reminders.customer_id
     AND c.assistant_id=reminders.assistant_id AND c.reminders_opt_out=0
     AND c.external_conversation_id=? AND c.business_connection_id IS ?)
 AND NOT EXISTS (SELECT 1 FROM reminder_policies p
   WHERE p.assistant_id=reminders.assistant_id AND p.customer_id=reminders.customer_id AND p.enabled=0)
 RETURNING id`;

export const REMINDER_RECOVER_SQL = `UPDATE reminders SET status='failed',last_error='delivery_outcome_unknown',delivery_claimed_at=NULL
 WHERE status='sending' AND id IN (SELECT id FROM reminders
   WHERE status='sending' AND delivery_claimed_at<=? ORDER BY delivery_claimed_at,id LIMIT 100)`;

export const REMINDER_DELIVERED_SQL = `UPDATE reminders SET status='delivered',delivered_at=?,last_error=NULL,delivery_claimed_at=NULL
 WHERE id=? AND customer_id=? AND assistant_id=? AND status='sending' AND delivery_claimed_at=?`;

export const REMINDER_UNKNOWN_SQL = `UPDATE reminders SET status='failed',last_error='delivery_outcome_unknown',delivery_claimed_at=NULL
 WHERE id=? AND customer_id=? AND assistant_id=? AND status='sending' AND delivery_claimed_at=?`;

export const REMINDER_REJECTED_SQL = `UPDATE reminders SET attempts=?,last_error=?,status=?,due_at=?,delivery_claimed_at=NULL
 WHERE id=? AND customer_id=? AND assistant_id=? AND status='sending' AND delivery_claimed_at=?`;

export const REMINDER_PREFLIGHT_FAILED_SQL = `UPDATE reminders SET attempts=?,last_error=?,status=?,due_at=?
 WHERE id=? AND customer_id=? AND assistant_id=? AND status='scheduled' AND due_at=? AND attempts=?`;

export function isDefiniteReminderRejection(result:unknown,chunkCount:number):boolean {
  if(chunkCount!==1||!result||typeof result!=='object')return false;
  const {ok,error_code}=result as {ok?:unknown,error_code?:unknown};
  return ok===false&&typeof error_code==='number'&&Number.isInteger(error_code)
    &&error_code>=400&&error_code<500&&error_code!==408;
}
