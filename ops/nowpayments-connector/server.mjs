import {createHmac,timingSafeEqual} from 'node:crypto';
import {createServer} from 'node:http';
import {readFileSync} from 'node:fs';
import {pathToFileURL} from 'node:url';
const BASE='https://api.nowpayments.io/v1/';
const MAX_BODY=16384,MAX_RESPONSE=1048576,WINDOW=30000,MAX_NONCES=10000;
const id=/^[a-z][a-z0-9_-]{1,39}$/;
const reference=/^[A-Za-z0-9_-]{1,160}$/;
const noncePattern=/^[a-f0-9-]{36}$/i;
const plain=x=>x!==null&&typeof x==='object'&&!Array.isArray(x);
const safeUrl=x=>{try{const u=new URL(x);return u.protocol==='https:'&&!u.username&&!u.password&&!u.hash?u:null}catch{return null}};
const originList=v=>Array.isArray(v)&&v.length>0&&v.every(x=>safeUrl(x)?.origin===x);
const validReference=(x,p)=>typeof x==='string'&&reference.test(x)&&p.orderPrefixes.some(prefix=>x.startsWith(prefix));
const allowedUrl=(x,origins)=>{const u=typeof x==='string'&&x.length<=2048?safeUrl(x):null;return !!u&&origins.includes(u.origin)};
export function validateConfig(config){
 if(!plain(config)||!plain(config.apps)||Object.keys(config.apps).length===0)throw Error('invalid connector configuration');
 const apps=new Map(),authKeys=new Set();
 for(const [name,p] of Object.entries(config.apps)){
  if(!id.test(name)||!plain(p)||typeof p.authKey!=='string'||!/^[a-f0-9]{64}$/i.test(p.authKey)||authKeys.has(p.authKey.toLowerCase())||typeof p.providerKey!=='string'||!p.providerKey.trim()||!Array.isArray(p.orderPrefixes)||!p.orderPrefixes.length||!p.orderPrefixes.every(x=>typeof x==='string'&&/^[A-Za-z0-9_-]{5,80}$/.test(x))||!originList(p.callbackOrigins)||!originList(p.returnOrigins))throw Error('invalid application configuration');
  authKeys.add(p.authKey.toLowerCase());apps.set(name,{...p,authKey:p.authKey.toLowerCase(),providerKey:p.providerKey.trim()});
 }
 const policies=[...apps.values()];for(let i=0;i<policies.length;i++)for(let j=i+1;j<policies.length;j++)if(policies[i].orderPrefixes.some(a=>policies[j].orderPrefixes.some(b=>a.startsWith(b)||b.startsWith(a))))throw Error('overlapping application order prefixes');
 return apps;
}
function validInvoice(p,policy){
 if(!plain(p)||Object.keys(p).some(k=>!['price_amount','price_currency','pay_currency','is_fixed_rate','is_fee_paid_by_user','order_id','order_description','ipn_callback_url','success_url','cancel_url'].includes(k)))return false;
 if(typeof p.price_amount!=='number'||!Number.isFinite(p.price_amount)||p.price_amount<=0||p.price_amount>1000000||p.price_currency!=='usd'||!validReference(p.order_id,policy)||typeof p.order_description!=='string'||p.order_description.length>500)return false;
 if(!allowedUrl(p.ipn_callback_url,policy.callbackOrigins)||!allowedUrl(p.success_url,policy.returnOrigins)||!allowedUrl(p.cancel_url,policy.returnOrigins))return false;
 return (p.pay_currency===undefined||typeof p.pay_currency==='string'&&/^[a-z0-9]{2,32}$/i.test(p.pay_currency))&&['is_fixed_rate','is_fee_paid_by_user'].every(k=>p[k]===undefined||typeof p[k]==='boolean');
}
function send(res,status,data){
 const raw=JSON.stringify(data);res.writeHead(status,{'content-type':'application/json','cache-control':'no-store','x-content-type-options':'nosniff','content-length':Buffer.byteLength(raw)});res.end(raw);
}
async function readLimited(stream,max){
 let bytes=0;const chunks=[];
 for await(const part of stream){const b=Buffer.from(part);bytes+=b.length;if(bytes>max)throw Error('too_large');chunks.push(b)}
 return Buffer.concat(chunks);
}
export function createConnector(config,{fetchImpl=fetch,clock=Date.now}={}){
 const apps=validateConfig(config),nonces=new Map(),rate=new Map(),busy=new Map();
 return createServer({requestTimeout:20000,headersTimeout:5000,maxHeaderSize:8192},async(req,res)=>{
  if(req.method==='GET'&&req.url==='/health')return send(res,200,{ok:true,service:'mkety-nowpayments-connector'});
  if(req.method!=='POST'||req.url!=='/v1/nowpayments')return send(res,404,{error:'not_found'});
  const app=String(req.headers['x-mkety-app']||''),policy=apps.get(app),stamp=String(req.headers['x-mkety-timestamp']||''),sig=String(req.headers['x-mkety-signature']||'');
  if(!policy||!/^\d{13}$/.test(stamp)||Math.abs(clock()-Number(stamp))>WINDOW||!/^[a-f0-9]{64}$/i.test(sig))return send(res,401,{error:'unauthorized'});
  if(!/^application\/json(?:;|$)/i.test(String(req.headers['content-type']||''))||Number(req.headers['content-length']||0)>MAX_BODY)return send(res,400,{error:'invalid_request'});
  let raw,input;
  try{raw=await readLimited(req,MAX_BODY);const expected=createHmac('sha256',Buffer.from(policy.authKey,'hex')).update(app+'.'+stamp+'.').update(raw).digest();if(!timingSafeEqual(expected,Buffer.from(sig,'hex')))return send(res,401,{error:'unauthorized'});input=JSON.parse(raw.toString('utf8'))}catch{return send(res,400,{error:'invalid_request'})}
  if(!plain(input)||!noncePattern.test(String(input.nonce||'')))return send(res,400,{error:'invalid_request'});
  const now=clock(),nonce=app+':'+input.nonce;
  if(Math.abs(now-Number(stamp))>WINDOW)return send(res,401,{error:'unauthorized'});
  for(const [k,expiry] of nonces)if(expiry<=now)nonces.delete(k);
  if(nonces.has(nonce))return send(res,409,{error:'replay'});
  if(nonces.size>=MAX_NONCES)return send(res,503,{error:'capacity'});
  nonces.set(nonce,Number(stamp)+WINDOW+1);
  let bucket=rate.get(app);if(!bucket||bucket.until<=now){bucket={until:now+60000,count:0};rate.set(app,bucket)}
  if(++bucket.count>120||(busy.get(app)||0)>=8)return send(res,429,{error:'capacity'});
  let path,method='GET',body,expectedReference;
  switch(input.operation){
   case 'status':path='status';break;
   case 'currencies':path='currencies';break;
   case 'invoice':if(!validInvoice(input.payload,policy))return send(res,400,{error:'invalid_invoice'});path='invoice';method='POST';body=JSON.stringify(input.payload);break;
   case 'payment':if(typeof input.paymentId!=='string'||!/^\d{1,24}$/.test(input.paymentId)||!validReference(input.orderReference,policy))return send(res,400,{error:'invalid_payment'});path='payment/'+input.paymentId;expectedReference=input.orderReference;break;
   default:return send(res,400,{error:'unsupported_operation'});
  }
  busy.set(app,(busy.get(app)||0)+1);
  try{
   const r=await fetchImpl(BASE+path,{method,headers:{accept:'application/json','x-api-key':policy.providerKey,'user-agent':'Mkety-Payments-Connector/1.0',...(body?{'content-type':'application/json'}:{})},...(body?{body}:{}),redirect:'error',signal:AbortSignal.timeout(15000)});
   if(!r.ok)return send(res,r.status>=400&&r.status<=599?r.status:502,{error:'provider_request_failed'});
   const data=JSON.parse((await readLimited(r.body,MAX_RESPONSE)).toString('utf8'));
   if(!plain(data))return send(res,502,{error:'invalid_provider_response'});
   if(expectedReference&&(String(data.order_id||'')!==expectedReference||String(data.payment_id||'')!==input.paymentId))return send(res,409,{error:'payment_reference_mismatch'});
   return send(res,r.status,data);
  }catch{return send(res,502,{error:method==='POST'?'invoice_outcome_unknown':'provider_unavailable'})}
  finally{busy.set(app,Math.max(0,(busy.get(app)||1)-1))}
 });
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
 const config=JSON.parse(readFileSync(process.env.CONNECTOR_CONFIG_FILE||'/run/secrets/nowpayments-connector.json','utf8'));
 createConnector(config).listen(3000,'0.0.0.0',()=>console.log('mkety-nowpayments-connector ready'));
}
