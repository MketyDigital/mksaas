import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
const script=fileURLToPath(new URL('./extract.mjs',import.meta.url));
const objects=[
 '<< /Type /Catalog /Pages 2 0 R >>',
 '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
 '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>',
 '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
];
const stream='BT /F1 12 Tf 72 720 Td (Workspace PDF fixture) Tj ET';
objects.push('<< /Length '+Buffer.byteLength(stream)+' >>\nstream\n'+stream+'\nendstream');
let pdf='%PDF-1.4\n';const offsets=[0];
for(let i=0;i<objects.length;i++){offsets.push(Buffer.byteLength(pdf));pdf+=(i+1)+' 0 obj\n'+objects[i]+'\nendobj\n';}
const xref=Buffer.byteLength(pdf);
pdf+='xref\n0 '+offsets.length+'\n0000000000 65535 f \n'+offsets.slice(1).map(offset=>String(offset).padStart(10,'0')+' 00000 n \n').join('')+
 'trailer\n<< /Size '+offsets.length+' /Root 1 0 R >>\nstartxref\n'+xref+'\n%%EOF\n';
const run=(input)=>spawnSync(process.execPath,['--max-old-space-size=128',script],{input,encoding:'utf8',timeout:10000,maxBuffer:64000});
const result=run(Buffer.from(pdf));assert.equal(result.status,0,result.stderr);
assert.match(JSON.parse(result.stdout).content,/Workspace PDF fixture/);
assert.equal(JSON.parse(result.stdout).pages,1);
assert.notEqual(run(Buffer.from('not a pdf')).status,0);
assert.notEqual(run(Buffer.alloc(2000001)).status,0);
console.log('Bounded PDF parser fixtures passed');
