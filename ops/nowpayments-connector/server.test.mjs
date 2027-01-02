import test from 'node:test';
import assert from 'node:assert/strict';
import {createHmac,randomUUID} from 'node:crypto';
import {createConnector,validateConfig} from './server.mjs';
const auth='a'.repeat(64),other='b'.repeat(64);
const policy={authKey:auth,providerKey:'fixture-key',orderPrefixes:['ASSIST-MKA-'],callbackOrigins:['https://assist.example.test'],returnOrigins:['https://assist.example.test']};
const config={apps:{assist:policy,platform:{...policy,authKey:other,providerKey:'fixture-platform',orderPrefixes:['MKETY-'],callbackOrigins:['https://platform.example.test'],returnOrigins:['https://platform.example.test']}}};
const payload={price_amount:60,price_currency:'usd',order_id:'ASSIST-MKA-test',order_description:'Funding',ipn_callback_url:'https://assist.example.test/webhook',success_url:'https://assist.example.test/return',cancel_url:'https://assist.example.test/return'};
async function fixture(t,fetchImpl){
 const server=createConnector(config,{fetchImpl});await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));t.after(()=>new Promise(resolve=>server.close(resolve)));const url='http://127.0.0.1:'+server.address().port;
 function call(body,{app='assist',key=auth,time=Date.now(),signature}={}){
 const raw=JSON.stringify(body),stamp=String(time),sig=signature??createHmac('sha256',Buffer.from(key,'hex')).update(app+'.'+stamp+'.'+raw).digest('hex');
 return fetch(url+'/v1/nowpayments',{method:'POST',headers:{'content-type':'application/json','x-mkety-app':app,'x-mkety-timestamp':stamp,'x-mkety-signature':sig},body:raw});
 }
 return {url,call};
}
test('fails closed on missing config, reused caller credentials or overlapping prefixes',()=>{
 assert.throws(()=>validateConfig({}));assert.throws(()=>validateConfig({apps:{assist:policy,platform:{...policy,authKey:other,orderPrefixes:['ASSIST-']}}}));assert.throws(()=>validateConfig({apps:{assist:policy,platform:{...policy,orderPrefixes:['MKETY-']}}}));
});
test('auth, replay, stale timestamp, arbitrary operations and cross-product invoices are rejected',async t=>{
 let calls=0;const {call}=await fixture(t,async()=>{calls++;return Response.json({currencies:['usdtton']})});
 const body={nonce:randomUUID(),operation:'currencies'};
 assert.equal((await call(body,{signature:'0'.repeat(64)})).status,401);
 assert.equal((await call(body,{time:Date.now()-60000})).status,401);
 assert.equal((await call(body)).status,200);assert.equal((await call(body)).status,409);
 assert.equal((await call({nonce:randomUUID(),operation:'https://example.test'})).status,400);
 assert.equal((await call({nonce:randomUUID(),operation:'invoice',payload:{...payload,order_id:'MKETY-test'}})).status,400);
 assert.equal((await call({nonce:randomUUID(),operation:'invoice',payload:{...payload,ipn_callback_url:'https://elsewhere.test/hook'}})).status,400);
 assert.equal(calls,1);
});
test('exact invoice payload and provider defaults preserved, no retry on ambiguity',async t=>{
 const calls=[];const {call}=await fixture(t,async(url,init)=>{calls.push({url,init});throw Error('network')});
 const r=await call({nonce:randomUUID(),operation:'invoice',payload});assert.equal(r.status,502);assert.equal((await r.json()).error,'invoice_outcome_unknown');
 assert.equal(calls.length,1);assert.equal(calls[0].url,'https://api.nowpayments.io/v1/invoice');assert.deepEqual(JSON.parse(calls[0].init.body),payload);assert.equal(calls[0].init.redirect,'error');
});
test('successful payment lookup requires exact application order and payment id',async t=>{
 let response={order_id:'MKETY-test',payment_id:'123',payment_status:'finished'};
 const {call}=await fixture(t,async()=>Response.json(response));
 const request=()=>({nonce:randomUUID(),operation:'payment',paymentId:'123',orderReference:'ASSIST-MKA-test'});
 assert.equal((await call(request())).status,409);
 response={...response,order_id:'ASSIST-MKA-test'};const r=await call(request());assert.equal(r.status,200);assert.deepEqual(await r.json(),response);
});
