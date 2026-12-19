export type VipReviewEvidence={applicationId:string;method:string;firstName:string;telegramId:string;reference:string;photoKey:string|null};
export async function loadVipReviewEvidence(db:D1Database,scope:{customerId:string;assistantId:string;approvalId:string},at:number):Promise<VipReviewEvidence|null>{
 const row=await db.prepare(`SELECT app.id,app.evidence_text,app.evidence_r2_key,m.name AS method_name,ct.first_name,ct.telegram_user_id
 FROM growth_vip_applications app
 JOIN human_approval_requests h ON h.id=app.approval_id AND h.customer_id=app.customer_id AND h.assistant_id=app.assistant_id
 JOIN growth_vip_methods m ON m.id=app.method_id AND m.customer_id=app.customer_id AND m.assistant_id=app.assistant_id AND m.campaign_id=app.campaign_id
 JOIN growth_contacts ct ON ct.id=app.contact_id AND ct.customer_id=app.customer_id AND ct.assistant_id=app.assistant_id AND ct.campaign_id=app.campaign_id
 WHERE app.customer_id=? AND app.assistant_id=? AND app.approval_id=? AND app.status='review' AND h.status='pending' AND h.expires_at>?
 AND app.evidence_purge_requested_at IS NULL AND app.evidence_purged_at IS NULL LIMIT 1`).bind(scope.customerId,scope.assistantId,scope.approvalId,at).first<any>();
 if(!row)return null;
 const expected="growth-evidence/"+scope.customerId+"/"+scope.assistantId+"/"+row.id+".jpg";
 return {applicationId:String(row.id),method:String(row.method_name||"VIP verification").slice(0,120),firstName:String(row.first_name||"Customer").slice(0,120),telegramId:String(row.telegram_user_id||"").slice(0,32),reference:String(row.evidence_text||"").slice(0,500),photoKey:row.evidence_r2_key===expected?expected:null};
}
export function vipReviewDetails(e:VipReviewEvidence,photoSent:boolean){
 return ["VIP eligibility review","Method: "+e.method,"Applicant: "+e.firstName+" · Telegram ID "+e.telegramId,"Application: "+e.applicationId,"Reference: "+(e.reference||"Not provided"),e.photoKey?(photoSent?"Screenshot: attached in the preceding protected message.":"Screenshot: unavailable here; review it in Assist."):"No screenshot available here.","Independently verify the authoritative broker or payment record before approving. A screenshot alone is not proof."].join("\n");
}
export function isPrivateReviewGroup(result:any,chatId:string){
 return result?.ok===true&&String(result.result?.id)===chatId&&["group","supergroup"].includes(result.result?.type)&&!result.result?.username&&!(result.result?.active_usernames||[]).length;
}
export async function sendVipEvidencePhoto(media:R2Bucket,token:string,chatId:string,e:VipReviewEvidence,threadId:string|null=null,fetcher=fetch):Promise<boolean>{
 if(!e.photoKey)return false;
 try{
  const object=await media.get(e.photoKey);
  if(!object||object.size<=0||object.size>5*1024*1024)return false;
  const bytes=await object.arrayBuffer(),header=new Uint8Array(bytes,0,Math.min(3,bytes.byteLength));
  if(header.length!==3||header[0]!==255||header[1]!==216||header[2]!==255)return false;
  const form=new FormData();form.set("chat_id",chatId);form.set("photo",new Blob([bytes],{type:"image/jpeg"}),"verification.jpg");form.set("caption","VIP verification evidence · "+e.applicationId);form.set("protect_content","true");
  if(threadId)form.set("message_thread_id",threadId);
  const response=await fetcher("https://api.telegram.org/bot"+token+"/sendPhoto",{method:"POST",body:form,signal:AbortSignal.timeout(15000)});
  const result=await response.json<any>();return response.ok&&result?.ok===true;
 }catch{return false}
}
export function followUpReviewText(input:{assistantName:string;conversationId:string;reasonLabel:string;deliveryStatus:string;draft:string;unknown:boolean},detailed:boolean){
 return ["MKETY ASSIST · FOLLOW-UP NEEDS OWNER ACTION","Assistant: "+input.assistantName,"Conversation reference: "+input.conversationId,input.deliveryStatus,"Why: "+input.reasonLabel,detailed?(input.unknown?"Delivery may have reached Telegram. Check the conversation before sending anything again.":input.draft?"\nPrepared message:\n"+input.draft:"No safe draft is available. Review the conversation in Assist."):"This internal group alert contains no customer message or private conversation text. Review the conversation in Assist."].join("\n");
}
