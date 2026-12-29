import { growthEnabled } from "./policy.ts";
import { growthActionMarkup, normalizeGrowthResourceLink, normalizeGrowthVipOnboarding } from "./telegram.ts";
import { normalizeVipMethod } from "./vip-config.ts";

const json=(data:unknown,status=200)=>Response.json(data,{status,headers:{"cache-control":"no-store"}});
const clean=(x:unknown,max:number)=>typeof x==="string"?x.trim().slice(0,max):"";
export const VIP_TEMPLATE_LABELS=["I want to join VIP","What are Deriv Indices?","Testimonials / Reviews","Yes, I have a Deriv account","No, I do not have"];
export async function applyVipTemplate(request:Request,db:D1Database,session:{customerId:string;userId:string;role:string},row:any){
 if(session.role!=="owner"||session.customerId!==row.customer_id)return json({error:"owner_required"},403);
 if(row.acquisition_mode!=="channel_first"||!["draft","paused"].includes(row.status))return json({error:"campaign_must_be_paused"},409);
 if(!await growthEnabled(db,session.customerId,row.assistant_id))return json({error:"growth_not_enabled"},403);
 const body=await request.json<any>().catch(()=>null);
 if(body?.confirmed!==true)return json({error:"growth_confirmation_required"},400);
 const labels=Array.isArray(body.labels)?body.labels.map((x:unknown)=>clean(x,120)):VIP_TEMPLATE_LABELS;
 const question=clean(body.question,4096),welcome=clean(body.welcome,4096),fallback=welcome||clean(row.fallback_text,4096)||"Welcome!";
 if(labels.length!==5||labels.some((x:string)=>!x||["Get campaign updates","Join Free Channel + updates","Join Free Channel"].includes(x)||x.startsWith("/"))||new Set(labels).size!==5)return json({error:"growth_template_buttons_must_be_unique_nonempty_and_not_reserved"},400);
 if(!question)return json({error:"growth_template_vip_question_required"},400);
 if(!welcome&&!body.welcomeContentId)return json({error:"growth_template_welcome_content_or_text_required"},400);
 const scope=[session.customerId,String(row.assistant_id),String(row.id)],at=Math.floor(Date.now()/1000);
 const existing=await db.prepare("SELECT 1 FROM growth_actions WHERE customer_id=? AND assistant_id=? AND campaign_id=? AND (action_key GLOB 'tplvip_*' OR action_key GLOB 'tplinfo_*' OR action_key GLOB 'tplreviews_*' OR action_key GLOB 'tplyes_*' OR action_key GLOB 'tplno_*') LIMIT 1").bind(...scope).first();
 if(existing)return json({error:"growth_template_already_applied_edit_actions"},409);
 const suffix=crypto.randomUUID().replaceAll("-","");
 const keys=["tplvip_","tplinfo_","tplreviews_","tplyes_","tplno_"].map(k=>k+suffix);
 try{growthActionMarkup("reply",row.verified_bot_username||"ExampleBot",keys.slice(0,3).map((key,i)=>({key,label:labels[i]})))}catch{return json({error:"invalid_growth_template"},400)}
 const statements:D1PreparedStatement[]=[];
 const guard="EXISTS(SELECT 1 FROM growth_campaigns g WHERE g.customer_id=? AND g.assistant_id=? AND g.id=? AND g.status IN ('draft','paused'))";
 const contentId=async (selected:unknown,fallback:unknown,field:string)=>{
  if(typeof selected==="string"&&selected){
   const found=await db.prepare("SELECT id FROM growth_content WHERE customer_id=? AND assistant_id=? AND campaign_id=? AND id=? AND studio_archived_at IS NULL AND (kind='text' OR source_bot_id=?)").bind(...scope,selected,row.verified_bot_id??"").first();
   if(!found)throw Error("growth_template_"+field+"_saved_content_unavailable");return selected;
  }
  const value=clean(fallback,4096);if(!value)throw Error("growth_template_"+field+"_content_text_or_link_required");
  const id=crypto.randomUUID();
  statements.push(db.prepare("INSERT INTO growth_content(id,customer_id,assistant_id,campaign_id,kind,text,created_at) SELECT ?,?,?,?,'text',?,? WHERE "+guard).bind(id,...scope,value,at,...scope));return id;
 };
 const link=(url:unknown,label:unknown,field:string)=>{try{return normalizeGrowthResourceLink(typeof url==="string"?url.trim():url,typeof label==="string"&&label.trim()?label.trim():url?"Open link":"")}catch{throw Error("growth_template_"+field+"_invalid_https_link")}};
 let phase="validation";
 try{
  const infoLink=link(body.infoUrl,body.infoLinkLabel,"educational"),reviewsLink=link(body.reviewsUrl,body.reviewsLinkLabel,"testimonials");
  const welcomeId=await contentId(body.welcomeContentId,welcome,"welcome");
  const resourceAction=async(selected:unknown,text:unknown,resourceLink:ReturnType<typeof normalizeGrowthResourceLink>,field:string)=>{
   if(!selected&&!clean(text,4096)&&resourceLink)return {resourceLink,openResourceDirectly:true};
   return {contentId:await contentId(selected,text,field),resourceLink};
  };
  const info=await resourceAction(body.infoContentId,body.infoText,infoLink,"educational"),reviews=await resourceAction(body.reviewsContentId,body.reviewsText,reviewsLink,"testimonials");
  const methodIds:string[]=[],onboarding:ReturnType<typeof normalizeGrowthVipOnboarding>[]=[];
  for(const [i,kind] of ["retag","partner_signup"].entries()){
   const raw=body.onboarding?.[i]??{};
   const field=i===0?"existing_account":"new_account";
   const resourceLink=link(raw.resourceUrl,raw.resourceLabel,field);
   let opts;try{opts=normalizeGrowthVipOnboarding({validityDays:raw.validityDays,onboardingContentId:raw.onboardingContentId,resourceLink})}catch{throw Error("growth_template_"+field+"_invalid_content_or_validity_days")};
   const chosen=raw.onboardingContentId||clean(raw.text,4096);
   if(chosen)opts.onboardingContentId=await contentId(raw.onboardingContentId,raw.text,field);
   onboarding.push(opts);
   const selected=body.methodIds?.[i];
   if(typeof selected==="string"&&selected){
    if(!await db.prepare("SELECT id FROM growth_vip_methods WHERE customer_id=? AND assistant_id=? AND campaign_id=? AND id=? AND require_photo=1 AND require_reference=0").bind(...scope,selected).first())throw Error("growth_template_"+field+"_screenshot_method_unavailable");
    methodIds.push(selected);continue;
   }
   let m;try{m=normalizeVipMethod({kind,name:body.methodNames?.[i],instructions:clean(body.instructions?.[i],3000)||"When ready, submit a screenshot showing the completed VIP qualification steps.",requirePhoto:true,requireReference:false})}catch{throw Error("growth_template_"+field+"_method_name_required_or_invalid")};
   const id=crypto.randomUUID();methodIds.push(id);
   statements.push(db.prepare("INSERT INTO growth_vip_methods(id,customer_id,assistant_id,campaign_id,kind,name,instructions,require_photo,require_reference,created_at) SELECT ?,?,?,?,?,?,?,?,?,? WHERE "+guard).bind(id,...scope,m.kind,m.name,m.instructions,m.requirePhoto,m.requireReference,at,...scope));
  }
  const configs=[{actionKeys:keys.slice(3),message:question},info,reviews,{methodId:methodIds[0],...onboarding[0]},{methodId:methodIds[1],...onboarding[1]}];
  for(const i of [1,2,3,4,0])statements.push(db.prepare("INSERT INTO growth_actions(id,customer_id,assistant_id,campaign_id,action_key,label,kind,config_json,created_at) SELECT ?,?,?,?,?,?,?,?,? WHERE "+guard).bind(crypto.randomUUID(),...scope,keys[i],labels[i],["menu","content","content","vip","vip"][i],JSON.stringify(configs[i]),at,...scope));
  // The unique action-key namespace and paused guard keep this a scoped configuration operation.
  // Compare the existing welcome revision; failing the final assertion rolls the D1 batch back.
  statements.push(db.prepare("UPDATE growth_campaign_settings SET welcome_content_id=?,welcome_mode='reply',welcome_action_keys_json=?,fallback_text=?,updated_at=? WHERE customer_id=? AND assistant_id=? AND campaign_id=? AND welcome_content_id IS ? AND welcome_action_keys_json=? AND welcome_mode=? AND fallback_text=? AND "+guard).bind(welcomeId,JSON.stringify(keys.slice(0,3)),fallback,at,...scope,row.welcome_content_id??null,row.welcome_action_keys_json,row.welcome_mode,row.fallback_text,...scope));
  statements.push(db.prepare("INSERT INTO audit_events(id,actor_type,actor_id,customer_id,action,target_type,target_id,created_at) VALUES (?,'user',?,?,'growth.template.applied','growth_campaign',CASE WHEN changes()=1 THEN ? ELSE abs(-9223372036854775808) END,?)").bind(crypto.randomUUID(),session.userId,scope[0],scope[2],at));
  phase="write";
  await db.batch(statements);
  return json({ok:true,actionKeys:keys});
 }catch(error){const code=error instanceof Error?error.message:"";if(phase==="validation"&&/^growth_template_[a-z_]+$/.test(code))return json({error:code},400);return json({error:"growth_template_configuration_failed_reload_and_retry"},409)}
}
