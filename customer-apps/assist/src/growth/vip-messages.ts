import { personalizeGrowthContent } from "./telegram.ts";

// Copy is separate from the verification state machine. No configurable URLs,
// commands, eligibility, evidence requirements or decisions are executed here.
export const VIP_MESSAGE_FIELDS=[
 ["instructions","Full verification instructions",4096],
 ["proofButton","Submit proof button label",120],
 ["alreadyMember","Already a VIP member",4096],
 ["approvedLink","Already approved — invitation available",4096],
 ["approvedNoLink","Already approved — invitation unavailable",4096],
 ["unavailable","Verification unavailable",4096],
 ["processing","Existing application under review",4096],
 ["receiving","Screenshot being received",4096],
 ["proofReceived","Proof already received / reviewing",4096],
 ["cancelled","Application cancelled",4096],
 ["cannotCancel","Cannot cancel after processing starts",4096],
 ["evidenceReceived","Evidence already received",4096],
 ["invalidEvidence","Invalid evidence (before instructions)",500],
 ["saveFailed","Evidence could not be saved",4096],
 ["submitted","Evidence submitted for human review",4096],
 ["reviewPreparing","Evidence saved; preparing review",4096],
 ["invitation","Approved application invitation",4096],
 ["inviteButton","Join VIP button label",120]
] as const;
export type VipMessageKey=typeof VIP_MESSAGE_FIELDS[number][0];
export function defaultVipMessages(row:any):Record<VipMessageKey,string>{
 const detail=Number(row.require_photo)===1
  ?"Send a screenshot"+(Number(row.require_reference)===1?" with your account ID or transaction reference in the caption.":".")
  :"Send /verify followed by your account ID or transaction reference.";
 return {
  instructions:String(row.instructions??"").slice(0,3000).replace(/[\uD800-\uDBFF]$/,"")+"\n\n"+detail+" Do not send passwords, PINs, card details or unnecessary personal information. Use /cancelvip to cancel before review. A human reviewer will verify the evidence.",
  proofButton:"Submit Verification Proof",
  alreadyMember:"Your VIP access is already approved and your membership is confirmed.",
  approvedLink:"Your VIP access is approved. Request to join with this link.",
  approvedNoLink:"Your VIP access is approved. Contact the team for the invitation.",
  unavailable:"VIP verification is not available right now. Please contact the team.",
  processing:"Your existing VIP application is being processed. The team will review it.",
  receiving:"Your screenshot is being received. Please wait for confirmation.",
  proofReceived:"Your proof has already been received. The team is reviewing it.",
  cancelled:"VIP application cancelled.",
  cannotCancel:"Your application is already being processed. Contact the team to cancel.",
  evidenceReceived:"Your verification evidence has already been received.",
  invalidEvidence:"Please follow the verification instructions.",
  saveFailed:"The evidence could not be saved. Please resend a clear screenshot under 5 MB.",
  submitted:"Your evidence has been submitted for human verification. We’ll notify you after the team confirms your eligibility.",
  reviewPreparing:"Your evidence has been saved. Review is being prepared.",
  invitation:"Your VIP application has been approved. Request to join the VIP channel using the protected invitation below.",
  inviteButton:"Join VIP"
 };
}
export function normalizeVipMessages(input:unknown):Partial<Record<VipMessageKey,string>>{
 if(!input||typeof input!=="object"||Array.isArray(input))throw Error("invalid_growth_vip_messages");
 const out:Partial<Record<VipMessageKey,string>>={};
 for(const [key,value] of Object.entries(input)){
  const field=VIP_MESSAGE_FIELDS.find(f=>f[0]===key);
  if(!field||typeof value!=="string"||!value.trim()||value.trim().length>field[2])throw Error("invalid_growth_vip_messages");
  out[field[0]]=value.trim();
 }
 return out;
}
export function vipMessageOverrides(row:any){
 try{return normalizeVipMessages(JSON.parse(row.customer_messages_json||"{}"))}catch{return {}}
}
export function vipMessage(row:any,key:VipMessageKey):string{
 const override=vipMessageOverrides(row)[key];
 // Preserve the legacy limit and personalization of method instructions for
 // installations that have not saved any customer-facing copy override.
 if(key==="instructions"&&override===undefined){
  const raw=String(row.instructions??"");
  const intro=personalizeGrowthContent({kind:"text",text:raw.slice(0,3000)},row.first_name??null).text.slice(0,3000).replace(/[\uD800-\uDBFF]$/,"");
  const defaults=defaultVipMessages(row).instructions;
  const footer=defaults.slice(raw.slice(0,3000).replace(/[\uD800-\uDBFF]$/,"").length);
  return intro+footer;
 }
 const value=override??defaultVipMessages(row)[key];
 const max=VIP_MESSAGE_FIELDS.find(f=>f[0]===key)![2];
 if(key==="proofButton"||key==="inviteButton")return value;
 return personalizeGrowthContent({kind:"text",text:value},row.first_name??null).text.slice(0,max).replace(/[\uD800-\uDBFF]$/,"");
}
