import { z } from 'zod';

import { readPrivateObject } from '@/shared/infrastructure/read-private-object';
import { assertPublicHttpsUrl } from '@/shared/security/outbound-url';

/** Only the first-party isolated parser; no third-party document service or
 * inline parser fallback in the application/Worker process. */
export async function extractWorkspacePdf(name:string,bytes:ArrayBuffer,signal:AbortSignal,fetcher:typeof fetch=fetch){
  const endpoint=process.env.MKETY_WORKSPACE_PDF_EXTRACTOR_URL;
  const secret=process.env.MKETY_WORKSPACE_PDF_EXTRACTOR_SECRET;
  if(process.env.MKETY_WORKSPACE_PDF_ENABLED!=='true'||!endpoint||!secret||secret.length<32||
    !/^[^\\/\x00-\x1f]{1,160}\.pdf$/i.test(name)||bytes.byteLength<5||bytes.byteLength>2_000_000||
    new TextDecoder().decode(bytes.slice(0,5))!=='%PDF-')throw new Error('PDF extraction unavailable.');
  const url=assertPublicHttpsUrl(endpoint,{allowedSuffixes:['.azurecontainerapps.io']});
  if(url.pathname!=='/extract'||url.search||url.hash)throw new Error('PDF extractor endpoint unavailable.');
  const response=await fetcher(url,{method:'POST',redirect:'error',credentials:'omit',signal,
    headers:{Authorization:'Bearer '+secret,'Content-Type':'application/pdf'},body:bytes});
  if(!response.ok||!response.body||response.headers.get('content-type')?.split(';')[0]!=='application/json')throw new Error('PDF extraction unavailable.');
  const result=z.strictObject({content:z.string().min(1).max(16000),pages:z.number().int().min(1).max(20)})
    .parse(JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(await readPrivateObject(response.body,undefined,64000,signal))));
  if(!result.content.trim()||result.content.includes('\0')||new TextEncoder().encode(result.content).byteLength>16000)throw new Error('PDF text limit.');
  return {name,content:result.content};
}
