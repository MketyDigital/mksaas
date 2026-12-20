import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import { timingSafeEqual } from 'node:crypto';
import { fileURLToPath } from 'node:url';

const secret=process.env.MKETY_WORKSPACE_PDF_EXTRACTOR_SECRET;
if(!secret||secret.length<32)throw new Error('PDF extractor secret required');
const expected=Buffer.from('Bearer '+secret);
let active=false;
const json=(res,status,body)=>{if(!res.destroyed){res.writeHead(status,{'content-type':'application/json','cache-control':'no-store','x-content-type-options':'nosniff'});res.end(JSON.stringify(body));}};
const unavailable=(res,status=422)=>json(res,status,{error:'PDF extraction unavailable'});
const parse=(bytes,signal)=>new Promise((resolve,reject)=>{
  const child=spawn(process.execPath,['--max-old-space-size=128',fileURLToPath(new URL('./extract.mjs',import.meta.url))],
    {stdio:['pipe','pipe','ignore'],env:{PATH:'/usr/bin:/bin',NODE_ENV:'production'},signal});
  let size=0;
  const chunks=[];
  const timeout=setTimeout(()=>child.kill('SIGKILL'),8000);
  child.stdout.on('data',chunk=>{
    size+=chunk.length;
    if(size>64_000){child.kill('SIGKILL');return;}
    chunks.push(chunk);
  });
  child.stdin.on('error',()=>{});
  child.on('error',reject);
  child.on('close',code=>{
    clearTimeout(timeout);
    if(code!==0||size>64_000){reject(new Error('Parser failed'));return;}
    try{resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));}catch(error){reject(error);}
  });
  child.stdin.end(bytes);
});
const server=createServer(async(req,res)=>{
  if(req.method==='GET'&&req.url==='/health'){json(res,200,{status:'ready'});return;}
  const supplied=Buffer.from(req.headers.authorization??'');
  if(req.method!=='POST'||req.url!=='/extract'||supplied.length!==expected.length||!timingSafeEqual(supplied,expected)){
    unavailable(res,404);return;
  }
  if(req.headers['content-type']!=='application/pdf'||active){unavailable(res,active?429:422);return;}
  active=true;
  const controller=new AbortController();
  const abort=()=>controller.abort();
  req.once('aborted',abort);res.once('close',abort);
  const timer=setTimeout(()=>{controller.abort();req.destroy();},12000);
  try{
    const chunks=[];let size=0;
    for await(const chunk of req){
      size+=chunk.length;
      if(size>2_000_000){req.destroy();throw new Error('PDF limit');}
      chunks.push(chunk);
    }
    if(controller.signal.aborted||!size)throw new Error('Cancelled');
    const result=await parse(Buffer.concat(chunks),controller.signal);
    json(res,200,result);
  }catch{unavailable(res);}
  finally{clearTimeout(timer);active=false;req.removeListener('aborted',abort);res.removeListener('close',abort);}
});
server.requestTimeout=15000;server.headersTimeout=5000;server.maxHeadersCount=30;
server.listen(8080,'0.0.0.0');
