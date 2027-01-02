import {createServer} from 'node:http';
const apiKey=String(process.env.NOWPAYMENTS_API_KEY||'').trim();
createServer((req,res)=>{res.writeHead(req.url==='/health'?200:404,{'content-type':'application/json'});res.end('{}')}).listen(3000,'0.0.0.0');
async function check(endpoint,authenticated=false){
 try{
  if(authenticated&&!apiKey)return {endpoint,status:0,ok:false,reason:'secret_missing'};
  const r=await fetch('https://api.nowpayments.io/v1/'+endpoint,{headers:{accept:'application/json',...(authenticated?{'x-api-key':apiKey}:{})},redirect:'manual',signal:AbortSignal.timeout(15000)});
  const d=await r.json().catch(()=>null);
  return {endpoint,status:r.status,ok:r.ok&&!!d&&(endpoint!=='currencies'||Array.isArray(d.currencies)&&d.currencies.length>0),currencyCount:endpoint==='currencies'&&Array.isArray(d?.currencies)?d.currencies.length:undefined};
 }catch{return {endpoint,status:0,ok:false,reason:'transport_error'}}
}
const results=await Promise.all([check('status'),check('currencies',true)]);
console.log('MKETY_NOWPAYMENTS_OCI_PROBE='+JSON.stringify({results,ready:results.every(x=>x.ok)}));
