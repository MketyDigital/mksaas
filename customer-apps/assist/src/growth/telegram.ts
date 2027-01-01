/** Deterministic Telegram growth primitives. No network, AI, billing or storage effects. */
export type GrowthMode = "reply" | "callback" | "deep_link";
export type GrowthAction = { key: string; label: string; url?: string; directResourceUrl?: string };
export type GrowthAudience = "all" | "non_vip" | "vip";
export type GrowthReachability = "unknown" | "temporary" | "eligible" | "blocked";

const ACTION_KEY = /^[A-Za-z0-9_-]{1,48}$/;
const BOT_USERNAME = /^[A-Za-z0-9_]{5,32}$/;

function validAction(action: GrowthAction) {
  if (!ACTION_KEY.test(action.key) || !action.label.trim() || action.label.length > 120) {
    throw new Error("invalid_growth_action");
  }
  if(action.url)normalizeGrowthAdminUrl(action.url);
  if(action.directResourceUrl)normalizeGrowthResourceLink(action.directResourceUrl,action.label);
}

export function growthStartLink(botUsername: string, actionKey: string): string {
  if (!BOT_USERNAME.test(botUsername) || !ACTION_KEY.test(actionKey)) throw new Error("invalid_growth_link");
  return `https://t.me/${botUsername}?start=g_${actionKey}`;
}

export function growthActionMarkup(mode: GrowthMode, botUsername: string, actions: GrowthAction[]) {
  if (actions.length < 1 || actions.length > 8) throw new Error("invalid_growth_action_count");
  const labels = new Set<string>();
  const keys = new Set<string>();
  for (const action of actions) {
    validAction(action);
    if (labels.has(action.label) || keys.has(action.key)) throw new Error("duplicate_growth_action");
    labels.add(action.label);
    keys.add(action.key);
  }
  // A Telegram reply keyboard can only send text. A configured direct URL
  // opts this menu into inline buttons without changing other campaign settings.
  if(mode==="reply"&&actions.some(a=>a.directResourceUrl))mode="callback";
  if (mode === "reply") {
    return { keyboard: actions.map(({label}) => [{text:label}]), resize_keyboard:true, one_time_keyboard:false };
  }
  if (mode === "callback") {
    return { inline_keyboard: actions.map(({key,label,url,directResourceUrl}) => [directResourceUrl?{text:label,url:normalizeGrowthResourceLink(directResourceUrl,label)!.url}:url?{text:label,url:normalizeGrowthAdminUrl(url)}:{text:label,callback_data:`gr:${key}`}]) };
  }
  if (mode === "deep_link") {
    return { inline_keyboard: actions.map(({key,label,url,directResourceUrl}) => [{text:label,url:directResourceUrl?normalizeGrowthResourceLink(directResourceUrl,label)!.url:url?normalizeGrowthAdminUrl(url):growthStartLink(botUsername,key)}]) };
  }
  throw new Error("invalid_growth_mode");
}

export function growthStartAction(text: string): string | null {
  const match = /^\/start g_([A-Za-z0-9_-]{1,48})$/.exec(text.trim());
  return match?.[1] ?? null;
}

export function growthCallbackAction(data: string): string | null {
  return /^gr:([A-Za-z0-9_-]{1,48})$/.exec(data)?.[1] ?? null;
}

/** URL-only button: never implies bot start. Business link only prefills a draft. */
export function normalizeGrowthAdminUrl(value: string): string {
  const url = new URL(value);
  if (url.protocol !== "https:" || url.hostname !== "t.me" || url.port || url.username || url.password || url.hash ||
      url.search || !/^\/(?:[A-Za-z][A-Za-z0-9_]{4,31}|m\/[A-Za-z0-9_-]{1,128})$/.test(url.pathname)) {
    throw new Error("invalid_growth_admin_url");
  }
  return url.toString();
}

/** Temporary chat access is never evidence of durable permission. */
export function welcomeWindowOpen(requestedAt: number, now: number, approvalProcessed: boolean): boolean {
  return Number.isSafeInteger(requestedAt) && Number.isSafeInteger(now) &&
    requestedAt >= 0 && now >= requestedAt && now - requestedAt < 300 && !approvalProcessed;
}

export function growthReachabilityAfter(current: GrowthReachability, event: "join_request" | "callback" | "private_message" | "blocked" | "unblocked"): GrowthReachability {
  if (event === "blocked") return "blocked";
  if (event === "unblocked") return "unknown"; // require confirmed private messaging access again
  if (event === "private_message") return "eligible";
  if (event === "join_request" && current === "unknown") return "temporary";
  return current;
}

export function growthDeliveryEligible(input: {
  campaignActive: boolean;
  paused: boolean;
  consent: "unknown" | "granted" | "withdrawn";
  upstreamQualified?: boolean;
  reachability: GrowthReachability;
  privateChatId: string | null;
  vipMembership: "unknown" | "requested" | "joined" | "left" | "not_member";
  verification: "none" | "pending" | "granted" | "rejected";
  audience: GrowthAudience;
}): boolean {
  if (!input.campaignActive || input.paused || (input.consent === "withdrawn" || (input.consent !== "granted" && !input.upstreamQualified)) ||
      input.reachability !== "eligible" || !input.privateChatId) return false;
  // Verification and entitlements are not membership. A pending or approved applicant
  // who has not joined VIP is still in the non-VIP audience.
  if (input.audience === "vip") return input.vipMembership === "joined";
  if (input.audience === "non_vip") return ["not_member","left","requested"].includes(input.vipMembership);
  return input.audience === "all";
}

export type GrowthContent = { kind:"text"|"photo"|"video"; text:string; fileId?:string; entities?:unknown[] };

/** Builds a payload for the selected bot; no getFile, R2 or inference. */
/** Recipient-local plain text substitution. Telegram entity offsets are UTF-16. */
export function personalizeGrowthContent(content:GrowthContent,firstName:unknown):GrowthContent{
 const matches=[...content.text.matchAll(/\{\{first_name\}\}/g)];
 if(!matches.length)return content;
 const max=content.kind==="text"?4096:1024,tokenLength=14;
 const raw=typeof firstName==="string"?firstName.replace(/[\x00-\x1f\x7f]/g," ").replace(/\s+/g," ").trim():"";
 const budget=Math.max(1,Math.floor((max-content.text.length+matches.length*tokenLength)/matches.length));
 let name=(raw||"there").slice(0,Math.min(120,budget)).replace(/[\uD800-\uDBFF]$/,"")||"there";
 const spans=matches.map(m=>({start:m.index!,end:m.index!+m[0].length}));
 const delta=name.length-tokenLength;
 const boundary=(n:number)=>{let shift=0;for(const s of spans){if(n>s.start&&n<s.end)return null;if(n>=s.end)shift+=delta;}return n+shift};
 const entities=content.entities?.flatMap((value:any)=>{if(!value||!Number.isSafeInteger(value.offset)||!Number.isSafeInteger(value.length)||value.offset<0||value.length<1||value.offset+value.length>content.text.length)return [];const start=boundary(value.offset),end=boundary(value.offset+value.length);return start===null||end===null||end<=start?[]:[{...value,offset:start,length:end-start}]});
 return {...content,text:content.text.replace(/\{\{first_name\}\}/g,()=>name),...(entities?{entities}:{})};
}
export function growthTelegramPayload(chatId: string, content: GrowthContent, markup?: Record<string, unknown>,firstName?:unknown) {
  if(firstName!==undefined)content=personalizeGrowthContent(content,firstName);
  if (!/^-?\d{1,20}$/.test(chatId)) throw new Error("invalid_growth_chat");
  const base = {chat_id:chatId,...(markup ? {reply_markup:markup} : {})};
  if (content.kind === "text") {
    if (!content.text.trim() || content.text.length > 4096) throw new Error("invalid_growth_text");
    return {method:"sendMessage",body:{...base,text:content.text,...(content.entities ? {entities:content.entities} : {})}};
  }
  if (content.kind !== "photo" && content.kind !== "video") throw new Error("invalid_growth_content_kind");
  if (!content.fileId || content.text.length > 1024) throw new Error("invalid_growth_media");
  return {method:content.kind === "photo" ? "sendPhoto" : "sendVideo",body:{...base,
    [content.kind]:content.fileId,caption:content.text,...(content.entities ? {caption_entities:content.entities} : {})}};
}

/** Only campaigns whose configured welcome uses the VIP template namespace suppress legacy navigation. */
export function isVipTemplateWelcome(row:{welcome_action_keys_json?:unknown}):boolean {
 try {const keys=JSON.parse(String(row.welcome_action_keys_json??"[]"));return Array.isArray(keys)&&keys.length===3&&typeof keys[0]==="string"&&/^tplvip_[a-f0-9]{32}$/.test(keys[0])&&keys[1]==="tplinfo_"+keys[0].slice(7)&&keys[2]==="tplreviews_"+keys[0].slice(7)}catch{return false}
}

/** Customer-configured external destination; only rendered after an action is received.
 * Do not fetch the URL server-side or reuse the admin/contact URL validator.
 */
export function normalizeGrowthResourceLink(url:unknown,label:unknown):{url:string;label:string}|undefined{
 if((url==null||url==="")&&(label==null||label===""))return undefined;
 if(typeof url!=="string"||url.length>2048||typeof label!=="string"||!label.trim()||label.trim().length>120||/[\x00-\x20\x7f]/.test(url))throw Error("invalid_growth_resource_link");
 const parsed=new URL(url);
 if(parsed.protocol!=="https:"||!parsed.hostname||parsed.username||parsed.password)throw Error("invalid_growth_resource_link");
 return {url:parsed.toString(),label:label.trim()};
}

/** Per-action VIP onboarding options. Legacy non-template methods retain their existing lifetime. */
export function normalizeGrowthVipOnboarding(input:any,defaultDays=30){
 const raw=input?.validityDays;
 const validityDays=raw==null||raw===""?defaultDays:Number(raw);
 if(!Number.isSafeInteger(validityDays)||validityDays<1||validityDays>3650)throw Error("invalid_growth_vip_validity");
 const contentId=input?.onboardingContentId;
 if(contentId!=null&&contentId!==""&&(typeof contentId!=="string"||contentId.length>160))throw Error("invalid_growth_vip_content");
 const resourceLink=normalizeGrowthResourceLink(input?.resourceUrl??input?.resourceLink?.url,input?.resourceLabel??input?.resourceLink?.label);
 return {validityDays,...(contentId?{onboardingContentId:contentId}:{}),...(resourceLink?{resourceLink}:{})};
}
export function growthProofCommand(text:string):boolean{
 return /^\/proof(?:@[A-Za-z0-9_]{5,32})?$/i.test(text)||/^\/start gp_[A-Za-z0-9_-]{1,48}$/.test(text);
}
export function growthProofLink(botUsername:string,campaignId:string){
 if(!BOT_USERNAME.test(botUsername)||!ACTION_KEY.test(campaignId))throw Error("invalid_growth_proof_link");
 return "https://t.me/"+botUsername+"?start=gp_"+campaignId;
}

/** Use a wrapper only for the exact existing resource and a syntactically safe issued URL.
 * It is saved by the authenticated analytics API, not a user message or an arbitrary query parameter. */
export function growthResourceButtonUrl(action:{config_json?:unknown},original:string):string{
 try{const tracked=JSON.parse(String(action.config_json||'{}')).analyticsTrackedResource;if(tracked?.original!==original||typeof tracked.url!=='string')return original;
  const u=new URL(tracked.url);if(u.protocol==='https:'&&u.hostname==='mkety-assist.mkety.app'&&!u.username&&!u.password&&!u.port&&!u.search&&!u.hash&&/^\/r\/[a-f0-9]{32}$/.test(u.pathname))return u.toString();
 }catch{}return original;
}

/** Only explicitly opted-in content actions expose their stored resource as a URL button. */
export function growthDirectResourceUrl(action:{kind?:unknown;config_json?:unknown}):string|undefined{
 if(action.kind!=="content")return undefined;
 const cfg=JSON.parse(String(action.config_json||"{}"));
 if(cfg.openResourceDirectly!==true)return undefined;
 const link=normalizeGrowthResourceLink(cfg.resourceLink?.url,cfg.resourceLink?.label);
 if(!link)throw Error("invalid_growth_resource_link");
 return growthResourceButtonUrl(action,link.url);
}
