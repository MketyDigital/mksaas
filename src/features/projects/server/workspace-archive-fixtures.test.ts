/** @jest-environment node */
import { deflateRawSync } from 'node:zlib';

import { extractWorkspaceDocument } from './workspace-document';
import { readWorkspaceZip } from './workspace-zip';

function crc(bytes:Buffer){
  let value=0xffffffff;
  for(const byte of bytes){value^=byte;for(let i=0;i<8;i++)value=(value>>>1)^((value&1)?0xedb88320:0);}
  return (value^0xffffffff)>>>0;
}
function zip(files:Record<string,string>,compressed=false){
  const records:Buffer[]=[],central:Buffer[]=[];
  let offset=0;
  for(const [name,content] of Object.entries(files)){
    const key=Buffer.from(name),bytes=Buffer.from(content),packed=compressed?deflateRawSync(bytes):bytes;
    const local=Buffer.alloc(30),entry=Buffer.alloc(46);
    local.writeUInt32LE(0x04034b50);local.writeUInt16LE(20,4);local.writeUInt16LE(compressed?8:0,8);
    local.writeUInt32LE(crc(bytes),14);local.writeUInt32LE(packed.length,18);local.writeUInt32LE(bytes.length,22);local.writeUInt16LE(key.length,26);
    entry.writeUInt32LE(0x02014b50);entry.writeUInt16LE(20,4);entry.writeUInt16LE(20,6);entry.writeUInt16LE(compressed?8:0,10);
    entry.writeUInt32LE(crc(bytes),16);entry.writeUInt32LE(packed.length,20);entry.writeUInt32LE(bytes.length,24);entry.writeUInt16LE(key.length,28);entry.writeUInt32LE(offset,42);
    records.push(local,key,packed);central.push(entry,key);offset+=local.length+key.length+packed.length;
  }
  const end=Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50);end.writeUInt16LE(Object.keys(files).length,8);end.writeUInt16LE(Object.keys(files).length,10);
  end.writeUInt32LE(central.reduce((n,b)=>n+b.length,0),12);end.writeUInt32LE(offset,16);
  return Uint8Array.from(Buffer.concat([...records,...central,end])).buffer;
}
const signal=new AbortController().signal;
it('reads supported Word and spreadsheet fixtures without executing formulas',async()=>{
  await expect(extractWorkspaceDocument('fixture.docx',zip({'word/document.xml':'<w:document><w:p><w:r><w:t>Hello &amp; world</w:t></w:r></w:p></w:document>'},true),signal))
    .resolves.toEqual({name:'fixture.docx',content:'Hello & world'});
  const sheet=await extractWorkspaceDocument('fixture.xlsx',zip({'xl/workbook.xml':'<workbook/>','xl/sharedStrings.xml':'<sst><si><t>Label</t></si></sst>',
    'xl/worksheets/sheet1.xml':'<worksheet><row><c r="A1" t="s"><v>0</v></c><c r="B1"><f>1+2</f><v>3</v></c></row></worksheet>'}),signal);
  expect(JSON.parse(sheet.content)).toEqual([{sheet:'xl/worksheets/sheet1.xml',rows:[[{cell:'A1',value:'Label'},{cell:'B1',value:'3',formula:'=1+2'}]]}]);
  await expect(extractWorkspaceDocument('fixture.zip',zip({'src/main.ts':'export const a=1;'}),signal)).resolves.toMatchObject({content:'src/main.ts\nexport const a=1;'});
});
it('rejects traversal, macro packages, corrupt bytes and excessive expansion',async()=>{
  await expect(readWorkspaceZip(zip({'../secret.txt':'no'}),signal)).rejects.toThrow();
  await expect(extractWorkspaceDocument('fixture.docx',zip({'word/document.xml':'<w:p><w:t>x</w:t></w:p>','word/vbaProject.bin':'x'}),signal)).rejects.toThrow();
  const bad=zip({'a.txt':'x'});new Uint8Array(bad)[35]=0;
  await expect(readWorkspaceZip(bad,signal)).rejects.toThrow();
  await expect(readWorkspaceZip(zip({'a.txt':'x'.repeat(600000)},true),signal)).rejects.toThrow();
});
