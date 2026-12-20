import Papa from 'papaparse';

import { readWorkspaceZip } from './workspace-zip';

export const MAX_WORKSPACE_DOCUMENT_BYTES = 2_000_000;
const decoder = new TextDecoder('utf-8', { fatal: true });
const encode = new TextEncoder();
const textExtensions = /\.(txt|md|json|xml|yaml|yml|html|css|js|ts|tsx|py|sql|csv)$/i;
function decode(bytes: Uint8Array) {
  const result = decoder.decode(bytes);
  if (result.includes('\0')) throw new Error('Binary text is unsupported.');
  return result;
}
function bounded(value: string) {
  if (!value.trim() || encode.encode(value).byteLength > 16_000) throw new Error('Extracted text exceeds chat context or is empty.');
  return value;
}
function xmlText(value: string) {
  if (/<!DOCTYPE|<!ENTITY|<\?xml-stylesheet/i.test(value)) throw new Error('Unsafe XML.');
  return value;
}
function entity(value: string) {
  return value.replace(/&(amp|lt|gt|quot|apos);/g, (_, key: string) =>
    ({ amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" })[key] ?? '');
}
function runs(xml: string, tag: string) {
  const expression = new RegExp('<' + tag + '(?:\\s[^>]*)?>([^<]*)</' + tag + '>', 'g');
  return Array.from(xml.matchAll(expression), (match) => entity(match[1]!));
}
function csv(value: string) {
  const parsed = Papa.parse<string[]>(value, { skipEmptyLines: true, preview: 201 });
  if (parsed.errors.length || parsed.data.length > 200 || parsed.data.some((row) => row.length > 50)) throw new Error('Unsupported CSV or table exceeds limits.');
  return JSON.stringify(parsed.data);
}
export async function extractWorkspaceDocument(name: string, bytes: ArrayBuffer, signal: AbortSignal) {
  if (!name || name.length > 160 || /[\\/\x00-\x1f]/.test(name) || !bytes.byteLength || bytes.byteLength > MAX_WORKSPACE_DOCUMENT_BYTES) throw new Error('Document unavailable.');
  signal.throwIfAborted();
  let content: string;
  if (/\.csv$/i.test(name)) content = csv(decode(new Uint8Array(bytes)));
  else if (textExtensions.test(name)) content = decode(new Uint8Array(bytes));
  else if (/\.(docx|xlsx|zip)$/i.test(name)) {
    const entries = await readWorkspaceZip(bytes, signal);
    if (/\.docx$/i.test(name)) {
      const document = entries.get('word/document.xml');
      if (!document || [...entries.keys()].some((key) => /vbaProject|embeddings\//i.test(key))) throw new Error('Unsupported Word package.');
      const xml = xmlText(decode(document));
      content = Array.from(xml.matchAll(/<w:p(?:\s[^>]*)?>[\s\S]*?<\/w:p>/g), (part) => runs(part[0], 'w:t').join('')).join('\n');
    } else if (/\.xlsx$/i.test(name)) {
      if (!entries.has('xl/workbook.xml') || [...entries.keys()].some((key) => /vbaProject|externalLinks|embeddings\//i.test(key))) throw new Error('Unsupported spreadsheet package.');
      const strings = entries.get('xl/sharedStrings.xml');
      const shared = strings ? Array.from(xmlText(decode(strings)).matchAll(/<si(?:\s[^>]*)?>[\s\S]*?<\/si>/g), (part) => runs(part[0], 't').join('')) : [];
      const sheets = [...entries].filter(([key]) => /^xl\/worksheets\/sheet\d+\.xml$/.test(key));
      if (!sheets.length || sheets.length > 10) throw new Error('Unsupported sheet count.');
      const tables = sheets.map(([key, data]) => {
        const xml = xmlText(decode(data));
        const rows = Array.from(xml.matchAll(/<row(?:\s[^>]*)?>[\s\S]*?<\/row>/g), (part) => {
          const cells = Array.from(part[0].matchAll(/<c(\s[^>]*|)>[\s\S]*?<\/c>/g), (cell) => {
            const reference = /\br="([A-Z]+\d+)"/.exec(cell[1]!)?.[1];
            const type = /\bt="([^"]+)"/.exec(cell[1]!)?.[1];
            const value = runs(cell[0], 'v')[0] ?? '';
            const formula = runs(cell[0], 'f')[0];
            return { cell: reference ?? '?', value: type === 's' && /^\d+$/.test(value) ? shared[Number(value)] ?? '' : type === 'inlineStr' ? runs(cell[0], 't').join('') : value, ...(formula ? { formula: '='+formula } : {}) };
          });
          if (cells.length > 50) throw new Error('Sheet column limit.');
          return cells;
        });
        if (rows.length > 200) throw new Error('Sheet row limit.');
        return { sheet: key, rows };
      });
      content = JSON.stringify(tables);
    } else {
      const selected = [...entries].filter(([key]) => textExtensions.test(key));
      if (!selected.length || selected.length > 20) throw new Error('Unsupported ZIP contents.');
      content = selected.map(([key, data]) => key + '\n' + decode(data)).join('\n\n');
    }
  } else throw new Error('Unsupported document format.');
  signal.throwIfAborted();
  return { name, content: bounded(content) };
}
