import { readPrivateObject } from '@/shared/infrastructure/read-private-object';

const decoder = new TextDecoder('utf-8', { fatal: true });
const MAX_EXPANDED = 2_000_000;
const MAX_ENTRY = 512_000;
const MAX_ENTRIES = 100;

function crc32(bytes: Uint8Array) {
  let crc = 0xffffffff;
  for (const byte of bytes) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

/** Intentionally narrow ZIP reader: central directory, no ZIP64, encryption,
 * data descriptors, special files, nested extraction or filesystem writes.
 * Both declared and observed expansion are bounded before parsing. */
export async function readWorkspaceZip(buffer: ArrayBuffer, signal: AbortSignal) {
  const view = new DataView(buffer);
  const bytes = new Uint8Array(buffer);
  const fail = () => { throw new Error('Unsupported or unsafe ZIP archive.'); };
  const u16 = (i: number) => view.getUint16(i, true);
  const u32 = (i: number) => view.getUint32(i, true);
  const text = (i: number, n: number) => decoder.decode(bytes.subarray(i, i + n));
  if (bytes.length < 22 || bytes.length > 2_000_000) fail();
  const end = bytes.length - 22;
  if (u32(end) !== 0x06054b50 || u16(end + 4) || u16(end + 6) || u16(end + 20) ||
      u16(end + 8) !== u16(end + 10)) fail();
  const count = u16(end + 10), start = u32(end + 16), length = u32(end + 12);
  if (!count || count > MAX_ENTRIES || start + length !== end) fail();
  const entries = new Map<string, Uint8Array>();
  const ranges: Array<[number, number]> = [];
  let cursor = start, total = 0;
  for (let i = 0; i < count; i++) {
    signal.throwIfAborted();
    if (cursor + 46 > end || u32(cursor) !== 0x02014b50) fail();
    const flags = u16(cursor + 8), method = u16(cursor + 10), crc = u32(cursor + 16);
    const packed = u32(cursor + 20), size = u32(cursor + 24);
    const nameLen = u16(cursor + 28), extra = u16(cursor + 30), comment = u16(cursor + 32);
    const attributes = u32(cursor + 38), local = u32(cursor + 42);
    const next = cursor + 46 + nameLen + extra + comment;
    if (next > end || !nameLen || nameLen > 240 || u16(cursor + 34) || (flags & ~0x800) ||
        ![0, 8].includes(method) || size > MAX_ENTRY || total + size > MAX_EXPANDED ||
        ((attributes >>> 16) & 0xf000) === 0xa000 || (size > 0 && !packed) ||
        (packed > 0 && size > packed * 100)) fail();
    const name = text(cursor + 46, nameLen);
    if (name.includes('\\') || name.includes(':') || /[\x00-\x1f]/.test(name) || name.startsWith('/') ||
        name.replace(/\/$/, '').split('/').some((part) => !part || part === '.' || part === '..') || entries.has(name)) fail();
    if (local + 30 > start || u32(local) !== 0x04034b50 || u16(local + 6) !== flags || u16(local + 8) !== method ||
        u32(local + 14) !== crc || u32(local + 18) !== packed || u32(local + 22) !== size || u16(local + 26) !== nameLen) fail();
    const dataStart = local + 30 + nameLen + u16(local + 28), dataEnd = dataStart + packed;
    if (dataEnd > start || text(local + 30, nameLen) !== name || ranges.some(([a, b]) => local < b && dataEnd > a)) fail();
    ranges.push([local, dataEnd]);
    let result: Uint8Array;
    if (method === 0) {
      if (packed !== size) fail();
      result = bytes.slice(dataStart, dataEnd);
    } else {
      const stream = new Blob([bytes.slice(dataStart, dataEnd)]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
      result = new Uint8Array(await readPrivateObject(stream, undefined, Math.max(1, size), signal));
    }
    if (result.byteLength !== size || crc32(result) !== crc || (name.endsWith('/') && size !== 0)) fail();
    entries.set(name, result);
    total += size;
    cursor = next;
  }
  if (cursor !== end) fail();
  return entries;
}
