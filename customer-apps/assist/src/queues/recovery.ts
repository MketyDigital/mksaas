// Durable fallback for queue delivery. Do not continuously duplicate the
// primary queue's own delivery/retry path. The recovery claim is atomic in
// D1, so overlapping scheduled invocations cannot claim the same job.
type ReplyQueue = {
  send(body:unknown, options?:{delaySeconds?:number}):Promise<void>;
  sendBatch?(messages:Array<{body:unknown}>,options?:{delaySeconds?:number}):Promise<unknown>;
};
type RecoveryRow = {id:string;customer_id:string;assistant_id:string;due_at:number};
export const REPLY_RECOVERY_DUE = "CASE WHEN last_enqueued_at IS NULL THEN due_at ELSE MAX(due_at,last_enqueued_at)+120 END";
export function shouldPrunePromptCache(scheduledAtMs:number):boolean {
  return Number.isFinite(scheduledAtMs)&&Math.floor(scheduledAtMs/60_000)%15===0;
}
export async function recoverDueReplyJobs(db:D1Database,queue:ReplyQueue,now:number,scheduledAtMs:number) {
  // Keep the existing five-minute processing recovery boundary. A bounded
  // reset plus claim runs transactionally, with no broker/provider actions.
  const [,claimed]=await db.batch<RecoveryRow>([
    db.prepare(`UPDATE reply_jobs SET status='retry',locked_at=NULL,due_at=?,last_enqueued_at=NULL,updated_at=?
      WHERE id IN (SELECT id FROM reply_jobs WHERE status='processing' AND locked_at IS NOT NULL AND locked_at<?
        ORDER BY locked_at,id LIMIT 100)`).bind(now,now,now-300),
    db.prepare(`UPDATE reply_jobs SET last_enqueued_at=?
      WHERE id IN (SELECT id FROM reply_jobs WHERE status IN ('pending','retry') AND (${REPLY_RECOVERY_DUE})<=?
        ORDER BY (${REPLY_RECOVERY_DUE}),id LIMIT 100)
      RETURNING id,customer_id,assistant_id,due_at`).bind(now,now),
  ]);
  let enqueued=0,failed=0;
  const rows=claimed.results??[];
  const markFailed=(row:RecoveryRow,reason:string)=>db.prepare(`UPDATE reply_jobs SET last_error=?,updated_at=? WHERE id=? AND customer_id=? AND assistant_id=?
    AND status IN ('pending','retry') AND last_enqueued_at=? AND due_at=?`)
    .bind(reason,now,row.id,row.customer_id,row.assistant_id,now,row.due_at);
  // The claim is bounded to 100 small, internally generated job IDs.
  // A batch reduces binding calls, not the per-message queue operation bill.
  if(rows.length&&queue.sendBatch){
    try{
      await queue.sendBatch(rows.map(row=>({body:{jobId:row.id}})),{delaySeconds:0});
      enqueued=rows.length;
    }catch{
      failed=rows.length;
      // Do not immediately retry an ambiguous batch individually. The
      // durable claim retains the normal grace window for every job.
      await db.batch(rows.map(row=>markFailed(row,"requeue_failed:batch_outcome_unknown")));
    }
  }else{
    for(const row of rows){
      try{
        await queue.send({jobId:row.id},{delaySeconds:0});
        enqueued++;
      }catch{
        failed++;
        await markFailed(row,"requeue_failed:send_outcome_unknown").run();
      }
    }
  }
  // Expired prompt cache entries are already rejected at read time. Their
  // physical deletion is housekeeping, not part of delivery correctness.
  if(shouldPrunePromptCache(scheduledAtMs)){
    // A large expired backlog must not monopolize the scheduler or cause
    // an unbounded write burst. Expiry is enforced by the read path.
    await db.prepare(`DELETE FROM prompt_cache WHERE cache_key IN (
      SELECT cache_key FROM prompt_cache WHERE expires_at<=?
      ORDER BY expires_at,cache_key LIMIT 250
    ) AND expires_at<=?`).bind(now,now).run();
  }
  return {claimed:(claimed.results??[]).length,enqueued,failed};
}

/** Legacy webhook capability repair is maintenance, not inbound delivery. */
export function shouldSyncTelegramCapabilities(scheduledAtMs:number):boolean {
  return Number.isFinite(scheduledAtMs)&&Math.floor(scheduledAtMs/60_000)%5===0;
}
