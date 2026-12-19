// Read-only live acceptance preflight. Never changes a webhook, joins a chat or sends a message.
import { pathToFileURL } from "node:url";
const requiredUpdates=["message","callback_query","chat_join_request","chat_member","my_chat_member","channel_post","edited_channel_post"];
function safeConfig(env){
 if(env.GROWTH_DISPOSABLE_CONFIRMED!=="yes")throw Error("explicit_disposable_environment_confirmation_required");
 const token=String(env.GROWTH_TEST_BOT_TOKEN||"").trim(),bot=String(env.GROWTH_TEST_BOT_ID||"");
 if(!/^[0-9]+:[A-Za-z0-9_-]+$/.test(token)||!/^[0-9]+$/.test(bot)||token.split(":")[0]!==bot)throw Error("test_bot_identity_required");
 const ids=[env.GROWTH_TEST_GENERAL_CHAT,env.GROWTH_TEST_VIP_CHAT,env.GROWTH_TEST_STUDIO_CHAT].map(x=>String(x||""));
 if(ids.some(x=>!/^-[0-9]+$/.test(x))||new Set(ids).size!==3)throw Error("three_distinct_disposable_chat_ids_required");
 let url;try{url=new URL(String(env.GROWTH_TEST_WEBHOOK_URL||""))}catch{throw Error("test_webhook_url_required")}
 const host=url.hostname.toLowerCase(),prod=["mkety-assist.mkety.app","assist-origin.mkety.app","assist.mkety.com","assist-ops.mkety.com"];
 if(url.protocol!=="https:"||url.username||url.password||url.port||url.search||url.hash||!/^\/api\/telegram\/[A-Za-z0-9_-]+$/.test(url.pathname)||prod.includes(host)||host==="assist.mkety.app"||host.endsWith(".assist.mkety.app"))throw Error("dedicated_nonproduction_https_webhook_required");
 return {token,bot,ids,url:url.href,requireWebhook:env.GROWTH_REQUIRE_WEBHOOK==="1"};
}
async function telegramRead(token,method,body){
 try{
  const r=await fetch("https://api.telegram.org/bot"+token+"/"+method,{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify(body),signal:AbortSignal.timeout(8000)});
  const data=await r.json();if(!r.ok||!data?.ok)throw Error("telegram_read_failed");
  return data.result;
 }catch{throw Error("telegram_read_failed")}
}
export async function preflightGrowthTelegram(env,read=telegramRead){
 const c=safeConfig(env),checks=[];
 const bot=await read(c.token,"getMe",{});
 if(bot?.is_bot!==true||String(bot.id)!==c.bot)throw Error("test_bot_identity_mismatch");
 checks.push({name:"dedicated_bot_identity",ok:true});
 // Never inspect channels or continue if a bot already serves an unexpected webhook.
 const hook=await read(c.token,"getWebhookInfo",{});
 if(hook?.url&&hook.url!==c.url)throw Error("bot_has_unexpected_webhook_stop");
 if(c.requireWebhook&&hook?.url!==c.url)throw Error("test_webhook_not_registered");
 checks.push({name:"isolated_webhook",ok:true,registered:hook?.url===c.url});
 if(c.requireWebhook){
  const updates=Array.isArray(hook.allowed_updates)?hook.allowed_updates:[];
  const missing=requiredUpdates.filter(x=>!updates.includes(x));
  checks.push({name:"growth_webhook_updates",ok:missing.length===0,missing});
 }
 for(const [i,name] of ["general","vip","studio"].entries()){
  const chat=await read(c.token,"getChat",{chat_id:c.ids[i]});
  const member=await read(c.token,"getChatMember",{chat_id:c.ids[i],user_id:c.bot});
  const privateChat=!chat?.username&&!(chat?.active_usernames||[]).length&&(chat?.type==="channel"||chat?.type==="supergroup")&&String(chat?.id)===c.ids[i];
  const administrator=member?.status==="administrator"||member?.status==="creator";
  const invite=i===2||member?.status==="creator"||member?.can_invite_users===true;
  checks.push({name:name+"_private_admin_permissions",ok:!!(privateChat&&administrator&&invite)});
 }
 return {ok:checks.every(x=>x.ok),checks,mode:"read_only",liveJoinAndSendTested:false};
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
 try{const result=await preflightGrowthTelegram(process.env);console.log(JSON.stringify(result,null,2));if(!result.ok)process.exitCode=1}
 catch(e){console.error(JSON.stringify({ok:false,error:e instanceof Error&&/^[a-z0-9_]+$/.test(e.message)?e.message:"preflight_failed"}));process.exitCode=1}
}
