import { PDFParse } from 'pdf-parse';

const MAX_BYTES=2_000_000;
const MAX_TEXT=16_000;
async function readInput(){
  let size=0;
  const chunks=[];
  for await(const chunk of process.stdin){
    size+=chunk.length;
    if(size>MAX_BYTES)throw new Error('PDF too large');
    chunks.push(chunk);
  }
  const data=Buffer.concat(chunks);
  if(data.subarray(0,5).toString()!=='%PDF-')throw new Error('Not a PDF');
  return data;
}
try{
  const parser=new PDFParse({data:await readInput(),isEvalSupported:false,disableFontFace:true,useSystemFonts:false,verbosity:0});
  try{
    const info=await parser.getInfo();
    if(!Number.isInteger(info.total)||info.total<1||info.total>20)throw new Error('PDF page limit');
    const extracted=await parser.getText({first:info.total});
    const content=extracted.text.trim();
    if(!content||content.includes('\0')||Buffer.byteLength(content)>MAX_TEXT)throw new Error('PDF text limit');
    process.stdout.write(JSON.stringify({content,pages:info.total}));
  }finally{await parser.destroy();}
}catch{process.exitCode=1;}
