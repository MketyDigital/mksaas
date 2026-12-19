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
 await db.batch(rows.results.map(row=>db.prepare(`INSERT OR IGNORE INTO growth_content
 (id,customer_id,assistant_id,campaign_id,source_chat_id,source_message_id,revision,kind,text,entities_json,telegram_file_id,telegram_file_unique_id,created_at,source_bot_id)
 VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).bind(crypto.randomUUID(),customerId,assistantId,row.id,String(message.chat.id),String(message.message_id),revision,
 content.kind,content.text,JSON.stringify(content.entities),content.fileId,content.uniqueId,timestamp,content.fileId?row.verified_bot_id:null)));
 return true;
}
