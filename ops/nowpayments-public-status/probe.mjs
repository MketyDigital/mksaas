import {createServer} from 'node:http';
createServer((req,res)=>{res.writeHead(req.url==='/health'?200:404,{'content-type':'application/json'});res.end('{}')}).listen(3000,'0.0.0.0');
let evidence={status:0,json:false,ready:false};
try {
 const response=await fetch('https://api.nowpayments.io/v1/status',{headers:{accept:'application/json'},redirect:'manual',signal:AbortSignal.timeout(15000)});
 const data=await response.json().catch(()=>null);
 evidence={status:response.status,json:!!data,ready:response.ok&&!!data};
} catch {}
console.log('MKETY_NP_PUBLIC_STATUS='+JSON.stringify(evidence));
