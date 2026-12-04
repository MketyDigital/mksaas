import { settlementJournalStub, type SettlementJournal, type JournalIdentity, type AttemptInspection } from "./settlement-journal.ts";

type InspectionRow = {
  attempt_id:string; customer_id:string; assistant_id?:string; workload_type?:"api_key"; workload_id?:string;
  status:string; updated_at:number; inspection_not_before:number;
  provider:string; model:string; input_units:number|null; output_units:number|null; reasoning_units:number|null;
  provider_cost_micros:number|null; rate_snapshot_json:string; requested_reasoning_mode:string; applied_reasoning_mode:string;
};
const statuses=new Set(["started","unknown_outcome","result_recorded","settled","not_submitted"]);
const dueExpression="MAX(updated_at+60,inspection_not_before)";
const unresolved="status IN ('started','unknown_outcome','result_recorded')";
export function nextAttemptInspection(status:string|null, now:number):number {
  // New/in-progress attempts retain minute recovery. A held unknown outcome
  // needs operator/provider evidence, not another identical RPC each minute.
  // Missing journal entries are not deleted or refunded; retry in 5 minutes.
  return now+(status==="started"?60:status==="unknown_outcome"?900:300);
}
const selectColumns="attempt_id,customer_id,status,updated_at,inspection_not_before,provider,model,input_units,output_units,reasoning_units,provider_cost_micros,rate_snapshot_json,requested_reasoning_mode,applied_reasoning_mode";

function scope(row:InspectionRow):JournalIdentity {
  return row.workload_type==="api_key"?{customerId:row.customer_id,workloadType:"api_key",workloadId:row.workload_id}
    :{customerId:row.customer_id,assistantId:row.assistant_id};
}

// Conditional projection updates preserve a concurrent operator or request
// transition. On unchanged or missing observations only the separate schedule
// changes: the financial/audit updated_at, reservation and usage are untouched.
function projectionUpdate(db:D1Database,row:InspectionRow,attempt:AttemptInspection|null,now:number):D1PreparedStatement {
  const api=row.workload_type==="api_key";
  const table=api?"workload_inference_attempt_index":"inference_attempt_index";
  const guard=api?"attempt_id=? AND customer_id=? AND workload_type='api_key' AND workload_id=?":"attempt_id=? AND customer_id=? AND assistant_id=?";
  const identity=[row.attempt_id,row.customer_id,api?row.workload_id:row.assistant_id,row.status,row.updated_at,row.inspection_not_before,
    row.provider,row.model,row.input_units,row.output_units,row.reasoning_units,row.provider_cost_micros,row.rate_snapshot_json,row.requested_reasoning_mode,row.applied_reasoning_mode];
  const where=`${guard} AND status=? AND updated_at=? AND inspection_not_before=? AND provider IS ? AND model IS ? AND input_units IS ? AND output_units IS ? AND reasoning_units IS ? AND provider_cost_micros IS ? AND rate_snapshot_json IS ? AND requested_reasoning_mode IS ? AND applied_reasoning_mode IS ?`;
  const due=nextAttemptInspection(attempt?.status??null,now);
  if(!attempt||!statuses.has(attempt.status))return db.prepare(`UPDATE ${table} SET inspection_not_before=? WHERE ${where}`).bind(due,...identity);
  const m=attempt.result?.metadata;
  // Result metadata identifies the actual routed provider; never replace a
  // projected actual provider/model with the initial route on unchanged state.
  const provider=String(m?.provider||row.provider||attempt.provider);
  const model=String(m?.providerModel||row.model||attempt.model);
  const input=attempt.result?.inputUnits??row.input_units,output=attempt.result?.outputUnits??row.output_units;
  const reasoning=attempt.result?.reasoningUnits??row.reasoning_units,cost=attempt.result?.providerCostMicros??row.provider_cost_micros;
  let rate=row.rate_snapshot_json;
  if(m?.targetRateJson){try{const parsed=JSON.parse(String(m.targetRateJson));if(parsed&&typeof parsed==="object"&&!Array.isArray(parsed))rate=JSON.stringify(parsed);}catch{}}
  const requested=String(m?.requestedReasoningMode||row.requested_reasoning_mode);
  const applied=String(m?.appliedReasoningMode||row.applied_reasoning_mode);
  const changed=attempt.status!==row.status||provider!==row.provider||model!==row.model||input!==row.input_units||output!==row.output_units
    ||reasoning!==row.reasoning_units||cost!==row.provider_cost_micros||rate!==row.rate_snapshot_json||requested!==row.requested_reasoning_mode||applied!==row.applied_reasoning_mode;
  if(!changed)return db.prepare(`UPDATE ${table} SET inspection_not_before=? WHERE ${where}`).bind(due,...identity);
  const resolved=attempt.status==="settled"||attempt.status==="not_submitted";
  return db.prepare(`UPDATE ${table} SET status=?,provider=?,model=?,input_units=?,output_units=?,reasoning_units=?,provider_cost_micros=?,rate_snapshot_json=?,
    requested_reasoning_mode=?,applied_reasoning_mode=?,resolved_at=CASE WHEN ? THEN COALESCE(resolved_at,?) ELSE resolved_at END,
    updated_at=?,inspection_not_before=? WHERE ${where}`)
    .bind(attempt.status,provider,model,input,output,reasoning,cost,rate,requested,applied,resolved?1:0,now,now,due,...identity);
}

export async function inspectDueAttemptProjections(db:D1Database,namespace:DurableObjectNamespace<SettlementJournal>,now=Math.floor(Date.now()/1000)) {
  // Global maintenance uses the partial due indexes, never scans settled history.
  const [a,w]=await db.batch<InspectionRow>([
    db.prepare(`SELECT ${selectColumns},assistant_id FROM inference_attempt_index WHERE ${unresolved} AND ${dueExpression}<=? ORDER BY ${dueExpression},attempt_id LIMIT 50`).bind(now),
    db.prepare(`SELECT ${selectColumns},workload_type,workload_id FROM workload_inference_attempt_index WHERE ${unresolved} AND ${dueExpression}<=? ORDER BY ${dueExpression},attempt_id LIMIT 50`).bind(now),
  ]);
  const groups=new Map<string,InspectionRow[]>();
  for(const row of [...(a.results??[]),...(w.results??[])]){
    const identity=scope(row);
    const key=JSON.stringify([identity.customerId,identity.assistantId?"assistant":"api_key",identity.assistantId??identity.workloadId]);
    const group=groups.get(key)??[];group.push(row);groups.set(key,group);
  }
  let inspected=0,rpcs=0;
  for(const group of groups.values()){
    for(let i=0;i<group.length;i+=50){
      const rows=group.slice(i,i+50),identity=scope(rows[0]);
      let attempts:Array<AttemptInspection|null>;
      try{
        rpcs++;
        const journal=settlementJournalStub(namespace,identity.customerId,String(identity.assistantId??identity.workloadId),identity.assistantId?"assistant":"api_key");
        attempts=await journal.inspectAttempts({...identity,attemptIds:rows.map(r=>r.attempt_id)});
        if(!Array.isArray(attempts)||attempts.length!==rows.length)throw Error("invalid_inspection_response");
      }catch{
        // Failed scope is backed off durably and still recoverable; do not
        // downgrade, settle, release or infer billing truth from a failure.
        attempts=rows.map(()=>null);
        console.warn("Assist settlement inspection deferred");
      }
      await db.batch(rows.map((row,index)=>projectionUpdate(db,row,attempts[index],now)));
      inspected+=rows.length;
    }
  }
  return {inspected,rpcs};
}
