import { growthEnabled } from "./policy.ts";

const STUDIO_PROBE_PREFIX="[Mkety Assist Studio check "; 
const STUDIO_PROBE_TEXT=/^\[Mkety Assist Studio check [1-9][0-9]*\]$/;
const STUDIO_DAY=86400, STUDIO_HOUR=3600;

export function extractGrowthStudioContent(message:any){
 const text=typeof message?.text==="string"?message.text:typeof message?.caption==="string"?message.caption:"";
 const entities=Array.isArray(message?.text!==undefined?message.entities:message?.caption_entities)?(message.text!==undefined?message.entities:message.caption_entities):[];
 const photo=Array.isArray(message?.photo)?message.photo.at(-1):null;
 const video=message?.video;
 const media=video?.file_id?video:photo?.file_id?photo:null;
 if(media)return {kind:video?.file_id?"video":"photo",text,entities,fileId:String(media.file_id),uniqueId:media.file_unique_id?String(media.file_unique_id):null};
 if(text.trim())return {kind:"text",text,entities,fileId:null,uniqueId:null};
 return null;
}

/** Only authenticated, verified, opted-in private studio channels are accepted. */
export async function ingestGrowthStudioPost(db:D1Database,customerId:string,assistantId:string,update:any):Promise<boolean>{
 const message=update.channel_post??update.edited_channel_post;
 if(message?.chat?.type!=="channel"||!message.chat.id||!message.message_id||STUDIO_PROBE_TEXT.test(message.text??""))return false;
 const revision=Number(update.update_id);
 if(!Number.isSafeInteger(revision)||revision<=0)return false;
 if(!await growthEnabled(db,customerId,assistantId))return false;
 const content=extractGrowthStudioContent(message);
 if(!content)return false;
 const rows=await db.prepare(`SELECT g.id,s.verified_bot_id FROM growth_campaigns g
 JOIN growth_campaign_settings s ON s.campaign_id=g.id AND s.customer_id=g.customer_id AND s.assistant_id=g.assistant_id
 JOIN assistant_channels ch ON ch.customer_id=g.customer_id AND ch.assistant_id=g.assistant_id AND ch.channel='telegram' AND ch.status='active'
 WHERE g.customer_id=? AND g.assistant_id=? AND g.studio_chat_id=? AND g.status IN ('draft','paused','active')
 AND s.verified_bot_id=ch.external_id AND s.verified_at IS NOT NULL LIMIT 20`).bind(customerId,assistantId,String(message.chat.id)).all<any>();
 if(!rows.results?.length)return false;
 const timestamp=Math.floor(Date.now()/1000);
 await db.batch(rows.results.flatMap(row=>studioContentInsert(db,{customerId,assistantId,campaignId:row.id,botId:row.verified_bot_id},message,content,revision,timestamp,!!update.edited_channel_post)));
 return true;
}

type StudioScope={customerId:string;assistantId:string;campaignId:string;botId:string};
type StudioContent=NonNullable<ReturnType<typeof extractGrowthStudioContent>>;
function studioContentInsert(db:D1Database,scope:StudioScope,message:any,content:StudioContent,revision:number,at:number,edited=false){
 const chat=String(message.chat.id),messageId=String(message.message_id),sourceBot=content.fileId?scope.botId:null;
 const identity=[scope.customerId,scope.assistantId,scope.campaignId,chat,messageId];
 const rawTime=Number(message.edit_date??message.date??0),sourceTime=Number.isSafeInteger(rawTime)&&rawTime>0?rawTime:0;
 const payload=[content.kind,content.text,JSON.stringify(content.entities),content.fileId,content.uniqueId,sourceBot];
 return [
 db.prepare(`INSERT OR IGNORE INTO growth_content
 (id,customer_id,assistant_id,campaign_id,source_chat_id,source_message_id,revision,kind,text,entities_json,telegram_file_id,telegram_file_unique_id,source_bot_id,created_at,studio_source_time,studio_source_update_id,studio_next_check_at)
 SELECT ?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,? WHERE NOT EXISTS(SELECT 1 FROM growth_content WHERE customer_id=? AND assistant_id=? AND campaign_id=? AND source_chat_id=? AND source_message_id=?)`)
 .bind(crypto.randomUUID(),...identity,revision,...payload,at,sourceTime,revision,at+STUDIO_DAY,...identity),
 ...(edited?[db.prepare(`UPDATE growth_content SET kind=?,text=?,entities_json=?,telegram_file_id=?,telegram_file_unique_id=?,source_bot_id=?,
 studio_source_time=?,studio_source_update_id=?,studio_missing_count=0,studio_archived_at=NULL,studio_next_check_at=CASE WHEN studio_probe_message_id IS NOT NULL THEN studio_next_check_at ELSE ? END
 WHERE customer_id=? AND assistant_id=? AND campaign_id=? AND source_chat_id=? AND source_message_id=?
 AND (studio_source_time<? OR (studio_source_time=? AND studio_source_update_id<?))`)
 .bind(...payload,sourceTime,revision,at+STUDIO_DAY,...identity,sourceTime,sourceTime,revision)]:[])
 ];
}
const PHOTO_LIMIT=8*1024*1024,VIDEO_LIMIT=20*1024*1024,FORM_LIMIT=VIDEO_LIMIT+64*1024;
type TelegramRead=(token:string,method:string,body?:Record<string,unknown>)=>Promise<{ok:boolean;result?:any;transportUnknown?:boolean;error_code?:number;description?:string;parameters?:{retry_after?:number}}>;
type TelegramUpload=(token:string,method:string,form:FormData)=>ReturnType<TelegramRead>;

/** Best effort: Bot API cannot fetch arbitrary channel posts. A silent marker reply
 * is created only in its verified private Studio and immediately removed. Never
 * copy content to another chat or retry an ambiguous send. No AI, KV or R2 access.
 */
type StudioReconcileDeps={getToken:(id:string)=>Promise<string|null>;read:TelegramRead;now?:()=>number};
const definiteMissing=(r:Awaited<ReturnType<TelegramRead>>)=>!r.ok&&!r.transportUnknown&&r.error_code===400&&/^(?:Bad Request: )?(?:message to be replied not found|reply message not found)$/i.test(r.description??"");
const alreadyDeleted=(r:Awaited<ReturnType<TelegramRead>>)=>!r.ok&&!r.transportUnknown&&r.error_code===400&&/^(?:Bad Request: )?message to delete not found$/i.test(r.description??"");
export async function reconcileGrowthStudio(db:D1Database,deps:StudioReconcileDeps):Promise<void>{
 const at=(deps.now??(()=>Math.floor(Date.now()/1000)))(),limit=4;
 const due=await db.prepare(`SELECT co.id,co.customer_id,co.assistant_id,co.campaign_id,co.source_chat_id,co.source_message_id,
 co.studio_source_time,co.studio_source_update_id,co.studio_missing_count,co.studio_checked_bot_id,co.studio_probe_message_id,s.verified_bot_id
 FROM growth_content co
 JOIN growth_campaigns g ON g.customer_id=co.customer_id AND g.assistant_id=co.assistant_id AND g.id=co.campaign_id AND g.studio_chat_id=co.source_chat_id AND g.status IN ('draft','paused','active')
 JOIN growth_campaign_settings s ON s.customer_id=g.customer_id AND s.assistant_id=g.assistant_id AND s.campaign_id=g.id AND s.verified_at IS NOT NULL
 JOIN assistants a ON a.id=g.assistant_id AND a.customer_id=g.customer_id AND a.status='active'
 JOIN customers c ON c.id=g.customer_id AND c.status='active'
 JOIN feature_policy fp ON fp.customer_id=g.customer_id AND fp.growth_campaigns_enabled=1 AND fp.telegram_enabled=1
 JOIN growth_assistant_policies p ON p.customer_id=g.customer_id AND p.assistant_id=g.assistant_id AND p.enabled=1
 JOIN assistant_channels ch ON ch.customer_id=g.customer_id AND ch.assistant_id=g.assistant_id AND ch.channel='telegram' AND ch.status='active' AND ch.external_id=s.verified_bot_id
 WHERE co.source_chat_id IS NOT NULL AND co.source_message_id IS NOT NULL AND co.studio_archived_at IS NULL AND co.studio_is_current=1 AND co.studio_next_check_at<=?
 AND (co.kind='text' OR co.source_bot_id=s.verified_bot_id)
 AND NOT EXISTS(SELECT 1 FROM growth_campaigns other WHERE other.general_chat_id=co.source_chat_id OR other.vip_chat_id=co.source_chat_id)
 ORDER BY co.studio_next_check_at ASC,co.created_at DESC LIMIT ?`).bind(at,limit).all<any>();
 const approved=new Map<string,string|null>();
 for(const row of due.results??[]){
  const chat=String(row.source_chat_id),messageId=Number(row.source_message_id);
  if(!/^-100[0-9]{1,16}$/.test(chat)||!Number.isSafeInteger(messageId)||messageId<=0)continue;
  const identity=[row.customer_id,row.assistant_id,row.campaign_id,chat,String(row.source_message_id)];
  const scopeSql="customer_id=? AND assistant_id=? AND campaign_id=? AND source_chat_id=? AND source_message_id=?";
  const versionSql="studio_source_time=? AND studio_source_update_id=?";
  const version=[row.studio_source_time,row.studio_source_update_id];
  // Claim before any network action, including after a crashed run. One attempt per due item.
  const claimed=await db.prepare(`UPDATE growth_content SET studio_next_check_at=? WHERE id=? AND ${scopeSql} AND studio_is_current=1 AND studio_archived_at IS NULL AND studio_next_check_at<=? AND ${versionSql} RETURNING id`).bind(at+STUDIO_DAY,row.id,...identity,at,...version).first();
  if(!claimed)continue;
  const cacheKey=JSON.stringify([row.customer_id,row.assistant_id,row.verified_bot_id,chat]);
  let token=approved.get(cacheKey);
  if(token===undefined){
   token=await deps.getToken(row.assistant_id);
   if(token){
    const me=await deps.read(token,"getMe"),target=await deps.read(token,"getChat",{chat_id:chat}),member=await deps.read(token,"getChatMember",{chat_id:chat,user_id:row.verified_bot_id});
    // A linked discussion can publish copies outside Studio; do not probe it.
    if(!me.ok||String(me.result?.id)!==String(row.verified_bot_id)||!target.ok||String(target.result?.id)!==chat||target.result?.type!=="channel"||target.result?.username||target.result?.active_usernames?.length||target.result?.linked_chat_id||!member.ok||!(member.result?.status==="creator"||member.result?.status==="administrator"&&member.result?.can_post_messages===true&&member.result?.can_delete_messages===true))token=null;
   }
   approved.set(cacheKey,token);
  }
  if(!token)continue;
  // Revalidate configuration just before the network operation, after asynchronous preflight.
  const current=await db.prepare(`SELECT 1 FROM growth_campaigns g JOIN growth_campaign_settings s ON s.customer_id=g.customer_id AND s.assistant_id=g.assistant_id AND s.campaign_id=g.id
   JOIN assistant_channels ch ON ch.customer_id=g.customer_id AND ch.assistant_id=g.assistant_id AND ch.channel='telegram' AND ch.status='active' AND ch.external_id=s.verified_bot_id
   JOIN growth_assistant_policies p ON p.customer_id=g.customer_id AND p.assistant_id=g.assistant_id AND p.enabled=1
   JOIN feature_policy fp ON fp.customer_id=g.customer_id AND fp.growth_campaigns_enabled=1 AND fp.telegram_enabled=1
   JOIN customers c ON c.id=g.customer_id AND c.status='active' JOIN assistants a ON a.customer_id=g.customer_id AND a.id=g.assistant_id AND a.status='active'
   WHERE g.customer_id=? AND g.assistant_id=? AND g.id=? AND g.studio_chat_id=? AND s.verified_bot_id=? AND s.verified_at IS NOT NULL AND g.status IN ('draft','paused','active')
   AND NOT EXISTS(SELECT 1 FROM growth_campaigns other WHERE other.general_chat_id=g.studio_chat_id OR other.vip_chat_id=g.studio_chat_id)`).bind(row.customer_id,row.assistant_id,row.campaign_id,chat,row.verified_bot_id).first();
  if(!current)continue;
  // Retry cleanup, never send a new marker while a known marker remains.
  if(row.studio_probe_message_id){
   const removed=await deps.read(token,"deleteMessage",{chat_id:chat,message_id:row.studio_probe_message_id});
   if(removed.ok||alreadyDeleted(removed))await db.prepare(`UPDATE growth_content SET studio_probe_message_id=NULL,studio_next_check_at=? WHERE id=? AND ${scopeSql} AND studio_probe_message_id=?`).bind(at+STUDIO_HOUR,row.id,...identity,row.studio_probe_message_id).run();
   else break;
   continue;
  }
  const marker=STUDIO_PROBE_PREFIX+messageId+"]";
  const probe=await deps.read(token,"sendMessage",{chat_id:chat,text:marker,disable_notification:true,reply_parameters:{message_id:messageId,allow_sending_without_reply:false}});
  if(probe.ok){
   const sent=probe.result,probeId=Number(sent?.message_id);
   if(String(sent?.chat?.id)!==chat||sent?.chat?.type!=="channel"||sent?.text!==marker||!Number.isSafeInteger(probeId)||probeId<=0||probeId===messageId)break;
   // Persist the exact temporary ID before cleanup; the source post is never deleted.
   await db.prepare(`UPDATE growth_content SET studio_probe_message_id=? WHERE id=? AND ${scopeSql}`).bind(probeId,row.id,...identity).run();
   const removed=await deps.read(token,"deleteMessage",{chat_id:chat,message_id:probeId});
   if(!removed.ok&&!alreadyDeleted(removed))break;
   await db.prepare(`UPDATE growth_content SET studio_probe_message_id=NULL WHERE id=? AND ${scopeSql} AND studio_probe_message_id=?`).bind(row.id,...identity,probeId).run();
   const original=sent.reply_to_message;
   if(String(original?.chat?.id)!==chat||Number(original?.message_id)!==messageId){
    // If this channel does not support replies, stop issuing additional markers this tick.
    await db.prepare(`UPDATE growth_content SET studio_next_check_at=? WHERE id=? AND ${scopeSql} AND ${versionSql}`).bind(at+7*STUDIO_DAY,row.id,...identity,...version).run();
    break;
   }
   const payload=extractGrowthStudioContent(original),sourceTime=Number(original.edit_date??original.date??0);
   if(payload&&Number.isSafeInteger(sourceTime)&&sourceTime>0&&sourceTime>=Number(row.studio_source_time)){
    await db.prepare(`UPDATE growth_content SET kind=?,text=?,entities_json=?,telegram_file_id=?,telegram_file_unique_id=?,source_bot_id=?,studio_source_time=?,studio_checked_at=?,studio_checked_bot_id=?,studio_next_check_at=?,studio_missing_count=0
    WHERE ${scopeSql} AND ${versionSql}`).bind(payload.kind,payload.text,JSON.stringify(payload.entities),payload.fileId,payload.uniqueId,payload.fileId?String(row.verified_bot_id):null,sourceTime,at,String(row.verified_bot_id),at+7*STUDIO_DAY,...identity,...version).run();
   }else await db.prepare(`UPDATE growth_content SET studio_checked_at=?,studio_checked_bot_id=?,studio_next_check_at=?,studio_missing_count=0 WHERE ${scopeSql} AND ${versionSql}`).bind(at,String(row.verified_bot_id),at+7*STUDIO_DAY,...identity,...version).run();
   continue;
  }
  if(probe.transportUnknown||probe.error_code===429)break;
  if(!definiteMissing(probe))continue;
  // Require proof that reply probes work in this same scope. A changed bot,
  // protected/unsupported channel, or generic API failure cannot archive content.
  const anchor=await db.prepare(`SELECT 1 FROM growth_content WHERE customer_id=? AND assistant_id=? AND campaign_id=? AND source_chat_id=? AND source_message_id<>? AND studio_is_current=1 AND studio_archived_at IS NULL AND studio_checked_at>=? AND studio_checked_bot_id=? LIMIT 1`).bind(...identity,at-14*STUDIO_DAY,String(row.verified_bot_id)).first();
  if(!anchor)continue;
  const misses=String(row.studio_checked_bot_id??'')===String(row.verified_bot_id)?Number(row.studio_missing_count)+1:1;
  await db.prepare(`UPDATE growth_content SET studio_missing_count=?,studio_checked_at=NULL,studio_checked_bot_id=?,studio_next_check_at=?,studio_archived_at=CASE WHEN ?>=2 THEN ? ELSE NULL END
   WHERE ${scopeSql} AND ${versionSql}`).bind(misses,String(row.verified_bot_id),at+6*STUDIO_HOUR,misses,at,...identity,...version).run();
 }
}

const json=(data:unknown,status=200)=>Response.json(data,{status,headers:{"cache-control":"no-store"}});
export async function readStudioUpload(request:Request){
 const ct=request.headers.get("content-type")||"";
 if(!ct.toLowerCase().startsWith("multipart/form-data;")||!request.body)throw Error("growth_upload_form_required");
 const length=request.headers.get("content-length");
 if(length&&(!/^[0-9]+$/.test(length)||Number(length)>FORM_LIMIT))throw Error("growth_upload_too_large");
 let bytes=0;
 const bounded=request.body.pipeThrough(new TransformStream<Uint8Array,Uint8Array>({transform(chunk,controller){bytes+=chunk.byteLength;if(bytes>FORM_LIMIT)throw Error("growth_upload_too_large");controller.enqueue(chunk)}}));
 const form=await new Response(bounded,{headers:{"content-type":ct}}).formData();
 const fields=form.getAll("caption"),files=form.getAll("file");
 if(fields.length>1||files.length>1||fields.some(x=>typeof x!=="string")||files.some(x=>typeof x==="string"))throw Error("growth_upload_invalid");
 const text=String(fields[0]??"");
 const file=files[0] as File|undefined;
 if(!file||file.size===0){if(!text.trim()||text.length>4096)throw Error("growth_upload_invalid_text");return {kind:"text",text,file:undefined}}
 const kind=["image/jpeg","image/png","image/webp"].includes(file.type)?"photo":file.type==="video/mp4"?"video":null;
 if(!kind||text.length>1024)throw Error("growth_upload_invalid_media");
 if(file.size>(kind==="photo"?PHOTO_LIMIT:VIDEO_LIMIT))throw Error("growth_upload_too_large");
 return {kind,text,file};
}
async function postStudioUpload(token:string,method:string,form:FormData){
 try{
  const response=await fetch("https://api.telegram.org/bot"+token+"/"+method,{method:"POST",body:form,signal:AbortSignal.timeout(35_000)});
  const result=await response.json<any>();return typeof result?.ok==="boolean"?result:{ok:false,transportUnknown:true};
 }catch{return {ok:false,transportUnknown:true}}
}
/** Upload bytes only once to a verified private studio. Never write promotional bytes to R2/D1. */
export async function handleGrowthStudioUpload(request:Request,db:D1Database,session:{customerId:string;userId:string;role:string},row:any,deps:{getToken:(id:string)=>Promise<string|null>;read:TelegramRead;upload?:TelegramUpload}):Promise<Response>{
 if(request.method!=="POST")return json({error:"method_not_allowed"},405);
 if(!["owner","admin"].includes(session.role)||row.customer_id!==session.customerId)return json({error:"forbidden"},403);
 if(!row.studio_chat_id||!row.verified_bot_id||!row.verified_at||!["draft","paused","active"].includes(row.status))return json({error:"growth_verified_studio_required"},409);
 const scope={customerId:session.customerId,assistantId:String(row.assistant_id),campaignId:String(row.id),botId:String(row.verified_bot_id)};
 const chat=String(row.studio_chat_id);
 const current=async()=>await growthEnabled(db,scope.customerId,scope.assistantId)&&Boolean(await db.prepare(`SELECT 1 FROM growth_campaigns g JOIN growth_campaign_settings s ON s.customer_id=g.customer_id AND s.assistant_id=g.assistant_id AND s.campaign_id=g.id JOIN assistant_channels ch ON ch.customer_id=g.customer_id AND ch.assistant_id=g.assistant_id AND ch.channel='telegram' AND ch.status='active' AND ch.external_id=s.verified_bot_id WHERE g.customer_id=? AND g.assistant_id=? AND g.id=? AND g.studio_chat_id=? AND s.verified_bot_id=? AND s.verified_at IS NOT NULL AND g.status IN ('draft','paused','active')`).bind(scope.customerId,scope.assistantId,scope.campaignId,chat,scope.botId).first());
 if(!await current())return json({error:"growth_not_enabled_or_studio_changed"},403);
 let input;try{input=await readStudioUpload(request)}catch(e){return json({error:e instanceof Error&&e.message.startsWith("growth_upload_")?e.message:"growth_upload_invalid"},400)}
 const token=await deps.getToken(scope.assistantId);if(!token)return json({error:"growth_bot_unavailable"},409);
 const me=await deps.read(token,"getMe"),target=await deps.read(token,"getChat",{chat_id:chat}),member=await deps.read(token,"getChatMember",{chat_id:chat,user_id:scope.botId});
 if(!me.ok||String(me.result?.id)!==scope.botId||!target.ok||String(target.result?.id)!==chat||target.result?.type!=="channel"||target.result?.username||target.result?.active_usernames?.length||!member.ok||!(member.result?.status==="creator"||member.result?.status==="administrator"&&member.result?.can_post_messages===true))return json({error:"growth_studio_post_permission_required"},409);
 const form=new FormData();form.set("chat_id",chat);
 if(input.kind==="text")form.set("text",input.text);else{form.set(input.kind,input.file!,input.file!.name);form.set("caption",input.text)}
 if(!await current())return json({error:"growth_not_enabled_or_studio_changed"},409);
 const sent=await (deps.upload??postStudioUpload)(token,input.kind==="text"?"sendMessage":input.kind==="photo"?"sendPhoto":"sendVideo",form);
 if(!sent.ok)return json({error:sent.transportUnknown?"growth_upload_outcome_unknown_check_studio":"growth_studio_upload_failed"},502);
 const message=sent.result,content=extractGrowthStudioContent(message);
 if(!content||String(message?.chat?.id)!==chat||!Number.isSafeInteger(message?.message_id)||message.chat.type!=="channel")return json({error:"growth_upload_accepted_check_studio"},502);
 if(!await current())return json({error:"growth_upload_accepted_studio_changed"},409);
 const at=Math.floor(Date.now()/1000);
 await db.batch([...studioContentInsert(db,scope,message,content,1,at),
 db.prepare("INSERT INTO audit_events(id,actor_type,actor_id,customer_id,action,target_type,target_id,created_at) VALUES (?,'user',?,?,'growth.studio.uploaded','growth_campaign',?,?)").bind(crypto.randomUUID(),session.userId,scope.customerId,scope.campaignId,at)]);
 return json({ok:true},201);
}
