import { growthEnabled } from "./policy.ts";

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
 if(message?.chat?.type!=="channel"||!message.chat.id||!message.message_id)return false;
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
 // Preserve every historical ID: existing actions and deliveries may reference any revision.
 // Only the newest Telegram update may replace the payload; upload responses cannot overwrite edits.
 return [
 db.prepare(`INSERT OR IGNORE INTO growth_content
 (id,customer_id,assistant_id,campaign_id,source_chat_id,source_message_id,revision,kind,text,entities_json,telegram_file_id,telegram_file_unique_id,created_at,source_bot_id)
 SELECT ?,?,?,?,?,?,?,?,?,?,?,?,?,? WHERE NOT EXISTS(SELECT 1 FROM growth_content WHERE customer_id=? AND assistant_id=? AND campaign_id=? AND source_chat_id=? AND source_message_id=?)`)
 .bind(crypto.randomUUID(),scope.customerId,scope.assistantId,scope.campaignId,chat,messageId,revision,content.kind,content.text,JSON.stringify(content.entities),content.fileId,content.uniqueId,at,sourceBot,scope.customerId,scope.assistantId,scope.campaignId,chat,messageId),
 db.prepare(`UPDATE growth_content SET kind=?,text=?,entities_json=?,telegram_file_id=?,telegram_file_unique_id=?,source_bot_id=?
 WHERE customer_id=? AND assistant_id=? AND campaign_id=? AND source_chat_id=? AND source_message_id=?
 AND ? >= (SELECT MAX(revision) FROM growth_content WHERE customer_id=? AND assistant_id=? AND campaign_id=? AND source_chat_id=? AND source_message_id=?)
 AND ?=1`).bind(content.kind,content.text,JSON.stringify(content.entities),content.fileId,content.uniqueId,sourceBot,scope.customerId,scope.assistantId,scope.campaignId,chat,messageId,revision,scope.customerId,scope.assistantId,scope.campaignId,chat,messageId,edited?1:0),
 db.prepare(`UPDATE growth_content SET revision=? WHERE id=(SELECT id FROM growth_content WHERE customer_id=? AND assistant_id=? AND campaign_id=? AND source_chat_id=? AND source_message_id=? ORDER BY revision DESC LIMIT 1) AND revision<? AND ?=1`)
 .bind(revision,scope.customerId,scope.assistantId,scope.campaignId,chat,messageId,revision,edited?1:0)
 ];
}
const PHOTO_LIMIT=8*1024*1024,VIDEO_LIMIT=20*1024*1024,FORM_LIMIT=VIDEO_LIMIT+64*1024;
type TelegramRead=(token:string,method:string,body?:Record<string,unknown>)=>Promise<{ok:boolean;result?:any;transportUnknown?:boolean;error_code?:number}>;
type TelegramUpload=(token:string,method:string,form:FormData)=>ReturnType<TelegramRead>;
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
