import { growthProofCommand, growthProofLink, personalizeGrowthContent, growthTelegramPayload, normalizeGrowthVipOnboarding, isVipTemplateWelcome } from "./telegram.ts";
import { ACTIVE_CAMPAIGN_SQL } from "./acquisition.ts";
import { growthEnabled } from "./policy.ts";
import { growthTelegramCall } from "./config.ts";
import { approvalKind } from "./vip-config.ts";
import { createHumanApprovalRequest } from "../human-approvals.ts";
const seconds=()=>Math.floor(Date.now()/1000);
const validUser=(v:unknown)=>/^\d{1,20}$/.test(String(v??""));
const MAX_EVIDENCE_BYTES=5*1024*1024;
const invitePattern=/^https:\/\/t\.me\/(?:\+|joinchat\/)[A-Za-z0-9_-]{5,128}$/;
type Scope={customerId:string;assistantId:string;campaignId:string;contactId:string};
type Notice={customerId:string;assistantId:string;approvalId:string;kind:string;question:string;summary:string;expiresAt:number;now:number};
type Deps={getToken:(assistantId:string)=>Promise<string|null>;media:R2Bucket;notify:(input:Notice)=>Promise<void>;call?:typeof growthTelegramCall;now?:()=>number;downloadPhoto?:(token:string,fileId:string)=>Promise<ArrayBuffer>};
const ACTIVE=`JOIN growth_campaigns g ON g.id=app.campaign_id AND g.customer_id=app.customer_id AND g.assistant_id=app.assistant_id AND g.status='active'
 JOIN growth_campaign_settings s ON s.campaign_id=g.id AND s.customer_id=g.customer_id AND s.assistant_id=g.assistant_id AND s.verified_at IS NOT NULL
 JOIN assistant_channels ch ON ch.customer_id=g.customer_id AND ch.assistant_id=g.assistant_id AND ch.channel='telegram' AND ch.status='active' AND ch.external_id=s.verified_bot_id
 JOIN growth_assistant_policies p ON p.customer_id=g.customer_id AND p.assistant_id=g.assistant_id AND p.enabled=1
 JOIN feature_policy fp ON fp.customer_id=g.customer_id AND fp.growth_campaigns_enabled=1 AND fp.telegram_enabled=1
 JOIN customers c ON c.id=g.customer_id AND c.status='active' AND c.automation_paused=0
 JOIN assistants a ON a.id=g.assistant_id AND a.customer_id=g.customer_id AND a.status='active' AND a.automation_paused=0`;
const active=ACTIVE;
const APP_SELECT=`SELECT app.*,m.kind,m.name AS method_name,m.instructions,m.require_photo,m.require_reference,
 ct.first_name,ct.telegram_user_id,ct.private_chat_id,ct.reachability,ct.vip_membership,g.vip_invite_url,g.vip_chat_id
 FROM growth_vip_applications app ${active}
 JOIN growth_vip_methods m ON m.id=app.method_id AND m.customer_id=app.customer_id AND m.assistant_id=app.assistant_id AND m.campaign_id=app.campaign_id
 JOIN growth_contacts ct ON ct.id=app.contact_id AND ct.customer_id=app.customer_id AND ct.assistant_id=app.assistant_id AND ct.campaign_id=app.campaign_id`;
async function appById(db:D1Database,id:string){return db.prepare(APP_SELECT+" WHERE app.id=? LIMIT 1").bind(id).first<any>()}
async function sendText(deps:Deps,token:string,chatId:string,text:string,markup?:Record<string,unknown>){
 return (deps.call??growthTelegramCall)(token,"sendMessage",{chat_id:chatId,text,...(markup?{reply_markup:markup}:{})});
}
function instructions(row:any){
 const detail=Number(row.require_photo)===1
  ? "Send a screenshot"+(Number(row.require_reference)===1?" with your account ID or transaction reference in the caption.":".")
  : "Send /verify followed by your account ID or transaction reference.";
 return personalizeGrowthContent({kind:"text",text:String(row.instructions).slice(0,3000)},row.first_name??null).text.slice(0,3000).replace(/[\uD800-\uDBFF]$/,'')+"\n\n"+detail+" Do not send passwords, PINs, card details or unnecessary personal information. Use /cancelvip to cancel before review. A human reviewer will verify the evidence.";
}
export async function beginGrowthVipApplication(db:D1Database,scope:Scope,methodId:string,conversationId:string,userId:string,chatId:string,deps:Deps,token:string,actionConfig?:unknown,template=false):Promise<boolean>{
 if(!validUser(userId)||!validUser(chatId)||!await growthEnabled(db,scope.customerId,scope.assistantId))return false;
 const row=await db.prepare(`SELECT m.*,g.vip_invite_url,s.verified_bot_username,ct.vip_membership,ct.id AS contact_id,s.verified_bot_id,s.vip_link_bot_id,s.vip_link_verified_at,
 EXISTS(SELECT 1 FROM growth_vip_entitlements v WHERE v.customer_id=ct.customer_id AND v.assistant_id=ct.assistant_id AND v.campaign_id=ct.campaign_id AND v.contact_id=ct.id AND v.status='granted') AS granted
 FROM growth_vip_methods m JOIN growth_campaigns g ON g.id=m.campaign_id AND g.customer_id=m.customer_id AND g.assistant_id=m.assistant_id AND g.status='active'
 JOIN growth_campaign_settings s ON s.campaign_id=g.id AND s.customer_id=g.customer_id AND s.assistant_id=g.assistant_id AND s.verified_at IS NOT NULL
 JOIN assistant_channels ch ON ch.customer_id=g.customer_id AND ch.assistant_id=g.assistant_id AND ch.channel='telegram' AND ch.status='active' AND ch.external_id=s.verified_bot_id
 JOIN growth_contacts ct ON ct.customer_id=m.customer_id AND ct.assistant_id=m.assistant_id AND ct.campaign_id=m.campaign_id
 JOIN conversations cv ON cv.id=? AND cv.customer_id=ct.customer_id AND cv.assistant_id=ct.assistant_id AND cv.channel='telegram' AND cv.external_conversation_id=ct.private_chat_id AND cv.business_connection_id IS NULL
 WHERE m.customer_id=? AND m.assistant_id=? AND m.campaign_id=? AND m.id=? AND ct.id=? AND ct.telegram_user_id=? AND ct.private_chat_id=? AND ct.reachability='eligible' LIMIT 1`)
 .bind(conversationId,scope.customerId,scope.assistantId,scope.campaignId,methodId,scope.contactId,userId,chatId).first<any>();
 if(!row)return false;
 if(row.vip_membership==="joined"||Number(row.granted)===1){
  if(row.vip_membership==="joined")await sendText(deps,token,chatId,"Your VIP access is already approved and your membership is confirmed.");
  else if(row.vip_link_verified_at!=null&&row.vip_link_bot_id===row.verified_bot_id&&invitePattern.test(String(row.vip_invite_url??"")))await sendText(deps,token,chatId,"Your VIP access is approved. Request to join with this link.",{inline_keyboard:[[{text:"Join VIP",url:row.vip_invite_url}]]});
  else await sendText(deps,token,chatId,"Your VIP access is approved. Contact the team for the invitation.");
  return true;
 }
 const at=(deps.now??seconds)(),kind=approvalKind(row.kind);
 const options=normalizeGrowthVipOnboarding(actionConfig,template?30:7);
 const settings=await db.prepare("SELECT approvals_enabled,allowed_kinds_json FROM human_operations_settings WHERE customer_id=? AND assistant_id=?").bind(scope.customerId,scope.assistantId).first<any>();
 let allowed:string[]=[];try{allowed=JSON.parse(settings?.allowed_kinds_json||"[]")}catch{}
 if(Number(settings?.approvals_enabled)!==1||!allowed.includes(kind)){
  await sendText(deps,token,chatId,"VIP verification is not available right now. Please contact the team.");return true;
 }
 await db.prepare("UPDATE growth_vip_applications SET status='expired',updated_at=? WHERE customer_id=? AND assistant_id=? AND conversation_id=? AND status IN ('awaiting_evidence','capturing','evidence_ready') AND expires_at<=?").bind(at,scope.customerId,scope.assistantId,conversationId,at).run();
 const appId=crypto.randomUUID();
 await db.prepare(`INSERT OR IGNORE INTO growth_vip_applications(id,customer_id,assistant_id,campaign_id,contact_id,method_id,conversation_id,created_at,updated_at,expires_at)
 VALUES (?,?,?,?,?,?,?,?,?,?)`).bind(appId,scope.customerId,scope.assistantId,scope.campaignId,scope.contactId,methodId,conversationId,at,at,at+options.validityDays*86400).run();
 const current=await db.prepare(APP_SELECT+" WHERE app.customer_id=? AND app.assistant_id=? AND app.conversation_id=? AND app.status IN ('awaiting_evidence','capturing','evidence_ready','review') LIMIT 1").bind(scope.customerId,scope.assistantId,conversationId).first<any>();
 if(!current)return false;
 if(current.status==="awaiting_evidence"){
  const sameMethod=current.method_id===methodId;
  if(sameMethod&&options.onboardingContentId){
   const content=await db.prepare("SELECT kind,text,telegram_file_id,entities_json FROM growth_content WHERE customer_id=? AND assistant_id=? AND campaign_id=? AND id=? AND studio_archived_at IS NULL AND (kind='text' OR source_bot_id=?)").bind(scope.customerId,scope.assistantId,scope.campaignId,options.onboardingContentId,row.verified_bot_id).first<any>();
   if(content){
    const payload=growthTelegramPayload(chatId,{kind:content.kind,text:content.text,fileId:content.telegram_file_id??undefined,entities:JSON.parse(content.entities_json||"[]")},undefined,current.first_name??null);
    await (deps.call??growthTelegramCall)(token,payload.method,payload.body);
   }
  }
  const buttons:any[][]=[];
  if(sameMethod&&options.resourceLink)buttons.push([{text:options.resourceLink.label,url:options.resourceLink.url}]);
  if(template&&row.verified_bot_username)buttons.push([{text:"Submit Verification Proof",url:growthProofLink(row.verified_bot_username,scope.campaignId)}]);
  await sendText(deps,token,chatId,instructions(current),buttons.length?{inline_keyboard:buttons}:undefined);
 }
 else await sendText(deps,token,chatId,"Your existing VIP application is being processed. The team will review it.");
 return true;
}

/** Screenshot only, limited bytes, trusted Telegram origin; no image inference or user-supplied URL. */
export async function downloadGrowthEvidencePhoto(token:string,fileId:string):Promise<ArrayBuffer>{
 const info=await growthTelegramCall(token,"getFile",{file_id:fileId}),path=String(info.result?.file_path??"");
 if(!info.ok||!path||!/^photos\/[A-Za-z0-9_-]+\.jpg$/i.test(path)||Number(info.result?.file_size||0)>MAX_EVIDENCE_BYTES)throw Error("invalid_evidence_photo");
 const response=await fetch(`https://api.telegram.org/file/bot${token}/${path}`,{signal:AbortSignal.timeout(8000),redirect:"error"});
 if(!response.ok||Number(response.headers.get("content-length")||0)>MAX_EVIDENCE_BYTES||!response.body)throw Error("evidence_photo_unavailable");
 const reader=response.body.getReader(),chunks:Uint8Array[]=[];let total=0;
 try{while(true){const part=await reader.read();if(part.done)break;total+=part.value.byteLength;if(total>MAX_EVIDENCE_BYTES)throw Error("evidence_photo_too_large");chunks.push(part.value)}}finally{await reader.cancel().catch(()=>undefined)}
 const bytes=new Uint8Array(total);let offset=0;for(const chunk of chunks){bytes.set(chunk,offset);offset+=chunk.byteLength}
 if(total<3||bytes[0]!==255||bytes[1]!==216||bytes[2]!==255)throw Error("invalid_evidence_photo");
 return bytes.buffer;
}
export function parseVipEvidence(message:any,method:{require_photo:number;require_reference:number}){
 const text=typeof message?.text==="string"?message.text.trim():"";
 const photo=Array.isArray(message?.photo)?message.photo.at(-1):null;
 if(!photo?.file_id&&!/^\/verify(?:\s|$)/i.test(text))return null;
 const reference=(photo?.file_id?String(message.caption??""):text.replace(/^\/verify\s*/i,"")).trim();
 if(reference.length>500||Number(method.require_photo)===1&&!photo?.file_id||Number(method.require_reference)===1&&!reference||
   photo?.file_id&&(typeof photo.file_id!=="string"||Number(photo.file_size||0)>MAX_EVIDENCE_BYTES))return {valid:false as const};
 return {valid:true as const,reference,photoId:photo?.file_id?String(photo.file_id):null};
}

async function linkReview(db:D1Database,app:any,approvalId:string,at:number){
 await db.batch([
  db.prepare(`INSERT OR IGNORE INTO growth_vip_entitlements(id,customer_id,assistant_id,campaign_id,contact_id,approval_id,method,status,created_at,updated_at,application_id)
   SELECT ?,app.customer_id,app.assistant_id,app.campaign_id,app.contact_id,?,?,'pending',?,?,app.id FROM growth_vip_applications app WHERE app.id=? AND app.status='evidence_ready'`)
   .bind(crypto.randomUUID(),approvalId,app.kind,at,at,app.id),
  db.prepare(`UPDATE growth_vip_applications SET status='review',approval_id=?,review_retry_at=NULL,updated_at=?
   WHERE id=? AND status='evidence_ready' AND EXISTS(SELECT 1 FROM growth_vip_entitlements v WHERE v.application_id= growth_vip_applications.id AND v.approval_id=? AND v.customer_id=growth_vip_applications.customer_id AND v.assistant_id=growth_vip_applications.assistant_id)`)
   .bind(approvalId,at,app.id,approvalId),
  // An authorized reviewer may have decided immediately after request creation, before linking.
  db.prepare(`UPDATE growth_vip_entitlements SET status=(SELECT CASE h.status WHEN 'approved' THEN 'granted' WHEN 'expired' THEN 'expired' ELSE 'rejected' END FROM human_approval_requests h WHERE h.id=growth_vip_entitlements.approval_id),
   updated_at=? WHERE application_id=? AND approval_id=? AND status='pending' AND EXISTS(
   SELECT 1 FROM human_approval_requests h JOIN human_approval_audit au ON au.approval_id=h.id AND au.customer_id=h.customer_id AND au.assistant_id=h.assistant_id AND au.action=h.status
   WHERE h.id=growth_vip_entitlements.approval_id AND h.customer_id=growth_vip_entitlements.customer_id AND h.assistant_id=growth_vip_entitlements.assistant_id
   AND h.status IN ('approved','rejected','answered','expired','cancelled') AND (h.status<>'approved' OR (au.actor_user_id=h.decided_by_user_id AND h.decided_at<h.expires_at)))`)
   .bind(at,app.id,approvalId)
 ]);
}
async function createReview(db:D1Database,id:string,deps:Deps){
 const clock=deps.now??seconds,at=clock(),app=await appById(db,id);
 if(!app||app.status!=="evidence_ready"||!app.evidence_message_id||app.expires_at<=at||Number(app.review_retry_at??Infinity)>at)return false;
 const attempt=await db.prepare("UPDATE growth_vip_applications SET review_attempts=review_attempts+1,review_retry_at=? WHERE id=? AND status='evidence_ready' AND review_retry_at<=? AND review_attempts<5 RETURNING review_attempts").bind(at+90,id,at).first<any>();
 if(!attempt)return false;
 try{
  const kind=approvalKind(app.kind),question="Verify VIP eligibility: "+String(app.method_name).slice(0,120),
   summary="Review the submitted evidence in Growth & Campaigns. Confirm the authoritative broker/payment record before approving; screenshots alone are not proof.";
  const result=await createHumanApprovalRequest(db,{customerId:app.customer_id,assistantId:app.assistant_id,conversationId:app.conversation_id,requestedBy:"growth:"+app.id,kind,question,summary,evidenceMessageIds:[app.evidence_message_id],idempotencyKey:"growth:"+app.id,now:at,expiresAt:app.expires_at});
  if(!result)throw Error("human_approvals_disabled");
  await linkReview(db,app,result.id,clock());
  return true;
 }catch{
  await db.prepare("UPDATE growth_vip_applications SET review_retry_at=?,updated_at=? WHERE id=? AND status='evidence_ready'").bind(Number(attempt.review_attempts)>=5?null:clock()+60,clock(),id).run();
  return false;
 }
}
async function notifyReview(db:D1Database,id:string,deps:Deps){
 const at=(deps.now??seconds)(),app=await appById(db,id);
 if(!app||app.status!=="review"||!app.approval_id||app.notice_status!=="pending")return;
 const claim=await db.prepare("UPDATE growth_vip_applications SET notice_status='processing',notice_claimed_at=? WHERE id=? AND status='review' AND notice_status='pending' RETURNING id").bind(at,id).first();
 if(!claim)return;
 let status="attempted";
 try{await deps.notify({customerId:app.customer_id,assistantId:app.assistant_id,approvalId:app.approval_id,kind:approvalKind(app.kind),question:"Verify VIP eligibility: "+String(app.method_name).slice(0,120),summary:"Evidence is available in Growth & Campaigns. Confirm the authoritative external record before approving.",expiresAt:app.expires_at,now:at})}catch{status="unknown"}
 await db.prepare("UPDATE growth_vip_applications SET notice_status=? WHERE id=? AND notice_status='processing' AND notice_claimed_at=?").bind(status,id,at).run();
}

export async function handleGrowthVipEvidence(db:D1Database,customerId:string,assistantId:string,message:any,updateId:string,deps:Deps,token:string):Promise<boolean>{
 if(message?.chat?.type!=="private"||message?.business_connection_id||message?.from?.is_bot||!validUser(message?.from?.id)||!validUser(message.chat.id))return false;
 const text=String(message.text??"").trim(),photo=Array.isArray(message.photo)&&message.photo.length>0;
 const proof=growthProofCommand(text),proofCampaign=/^\/start gp_([A-Za-z0-9_-]{1,48})$/.exec(text)?.[1]??null;
 if(!photo&&!proof&&!/^\/(?:verify|cancelvip)(?:\s|$)/i.test(text))return false;
 const chatId=String(message.chat.id),userId=String(message.from.id),clock=deps.now??seconds,at=clock();
 const app=await db.prepare(APP_SELECT+" WHERE app.customer_id=? AND app.assistant_id=? AND ct.telegram_user_id=? AND ct.private_chat_id=? AND ct.reachability='eligible' AND app.status IN ('awaiting_evidence','capturing','evidence_ready','review') AND app.expires_at>? AND (? IS NULL OR app.campaign_id=?) LIMIT 1").bind(customerId,assistantId,userId,chatId,at,proofCampaign,proofCampaign).first<any>();
 if(!app){
  if(!proof)return false;
  const rows=await db.prepare(ACTIVE_CAMPAIGN_SQL+" AND g.customer_id=? AND g.assistant_id=? AND (? IS NULL OR g.id=?) AND EXISTS(SELECT 1 FROM growth_contacts ct WHERE ct.customer_id=g.customer_id AND ct.assistant_id=g.assistant_id AND ct.campaign_id=g.id AND ct.telegram_user_id=? AND ct.private_chat_id=? AND ct.reachability='eligible') LIMIT 2").bind(customerId,assistantId,proofCampaign,proofCampaign,userId,chatId).all<any>();
  if(rows.results?.length!==1||!isVipTemplateWelcome(rows.results[0]))return false;
  await sendText(deps,token,chatId,"There is no open VIP application. Select I want to join VIP to begin or renew your application.");return true;
 }
 if(proof){
  await sendText(deps,token,chatId,app.status==="awaiting_evidence"?instructions(app):app.status==="capturing"?"Your screenshot is being received. Please wait for confirmation.":"Your proof has already been received. The team is reviewing it.");return true;
 }
 if(/^\/cancelvip$/i.test(text)){
  const result=await db.prepare("UPDATE growth_vip_applications SET status='cancelled',updated_at=? WHERE id=? AND status='awaiting_evidence'").bind(at,app.id).run();
  await sendText(deps,token,chatId,Number(result.meta.changes||0)?"VIP application cancelled.":"Your application is already being processed. Contact the team to cancel.");return true;
 }
 if(app.status==="review"||app.status==="evidence_ready"){
  await sendText(deps,token,chatId,"Your verification evidence has already been received.");return true;
 }
 const evidence=parseVipEvidence(message,app);
 if(!evidence)return false;
 if(!evidence.valid){await sendText(deps,token,chatId,"Please follow the verification instructions. "+instructions(app));return true}
 const capture=await db.prepare(`UPDATE growth_vip_applications SET status='capturing',evidence_update_id=?,capture_started_at=?,updated_at=?
 WHERE id=? AND (status='awaiting_evidence' OR (status='capturing' AND capture_started_at<=?)) RETURNING id`).bind(updateId,at,at,app.id,at-60).first();
 if(!capture)return true;
 let key:string|null=null;
 try{
  if(evidence.photoId){
   const bytes=await (deps.downloadPhoto??downloadGrowthEvidencePhoto)(token,evidence.photoId);
   if(bytes.byteLength>MAX_EVIDENCE_BYTES)throw Error("evidence_too_large");
   key="growth-evidence/"+customerId+"/"+assistantId+"/"+app.id+".jpg";
   await deps.media.put(key,bytes,{httpMetadata:{contentType:"image/jpeg"}});
  }
 }catch{
  await db.prepare("UPDATE growth_vip_applications SET status='awaiting_evidence',capture_started_at=NULL,updated_at=? WHERE id=? AND status='capturing' AND evidence_update_id=?").bind(clock(),app.id,updateId).run();
  await sendText(deps,token,chatId,"The evidence could not be saved. Please resend a clear screenshot under 5 MB.");return true;
 }
 const evidenceId="growth_evidence_"+app.id,done=clock();
 await db.batch([
  db.prepare(`INSERT OR IGNORE INTO messages(id,customer_id,assistant_id,conversation_id,role,content,created_at)
   SELECT ?,customer_id,assistant_id,conversation_id,'user','VIP verification evidence submitted. Authorized reviewers can view it in Growth & Campaigns.',? FROM growth_vip_applications WHERE id=? AND status='capturing' AND evidence_update_id=?`).bind(evidenceId,done,app.id,updateId),
  db.prepare("UPDATE growth_vip_applications SET status='evidence_ready',evidence_text=?,evidence_r2_key=?,evidence_message_id=?,capture_started_at=NULL,review_retry_at=?,updated_at=? WHERE id=? AND status='capturing' AND evidence_update_id=?").bind(evidence.reference||null,key,evidenceId,done,done,app.id,updateId)
 ]);
 const linked=await createReview(db,app.id,deps);
 if(linked)await notifyReview(db,app.id,deps);
 await sendText(deps,token,chatId,linked?"Your evidence has been submitted for human verification. We’ll notify you after the team confirms your eligibility.":"Your evidence has been saved. Review is being prepared.");
 return true;
}
export async function processGrowthVipReviews(db:D1Database,deps:Deps){
 const at=(deps.now??seconds)();
 await db.prepare("UPDATE growth_vip_applications SET status='expired',updated_at=? WHERE id IN (SELECT id FROM growth_vip_applications WHERE status IN ('awaiting_evidence','capturing','evidence_ready','review') AND expires_at<=? ORDER BY expires_at,id LIMIT 20)").bind(at,at).run();
 await db.prepare("UPDATE growth_vip_entitlements SET status='expired',updated_at=? WHERE status='pending' AND application_id IN (SELECT id FROM growth_vip_applications WHERE status='expired' AND updated_at>=?)").bind(at,at-120).run();
 const due=await db.prepare(`SELECT app.id FROM growth_vip_applications app ${active} WHERE app.status='evidence_ready' AND app.review_retry_at IS NOT NULL AND app.review_retry_at<=? AND app.expires_at>? ORDER BY app.review_retry_at,app.id LIMIT 5`).bind(at,at).all<any>();
 for(const row of due.results??[])await createReview(db,row.id,deps).catch(()=>false);
 const notices=await db.prepare(`SELECT app.id FROM growth_vip_applications app ${active} WHERE app.status='review' AND app.notice_status='pending' ORDER BY app.updated_at,app.id LIMIT 5`).all<any>();
 for(const row of notices.results??[])await notifyReview(db,row.id,deps).catch(()=>undefined);
}
