import type { SandboxLimits } from './contracts';

const MAX_FILES = 40;
const MAX_TOTAL_BYTES = 1_000_000;
const MAX_FILE_BYTES = 256_000;

function reject(): never {
  throw new Error('Workspace source archive is invalid.');
}

function crc32(bytes: Uint8Array<ArrayBuffer>): number {
  let crc = 0xffffffff;
  for (const byte of bytes) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function validPath(path: string): boolean {
  return (
    path.length <= 180 &&
    /^[A-Za-z0-9_-][A-Za-z0-9._/-]*$/.test(path) &&
    path.split('/').every(
      (part) =>
        /^[A-Za-z0-9_-][A-Za-z0-9._-]*$/.test(part) &&
        !part.endsWith('.') &&
        !/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part),
    ) &&
    /\.(html|css|js|json|txt|md|svg|ts|tsx|jsx)$/i.test(path)
  );
}

/** Decode only the canonical, stored ZIP32 emitted by the builder. */
export function parseWorkspaceSourceArchive(bytes: Uint8Array<ArrayBuffer>, limits: SandboxLimits): ReadonlyArray<{ path: string; content: string }> {
  if (
    bytes.byteLength < 22 ||
    bytes.byteLength > limits.maxSourceBytes ||
    limits.maxExtractedBytes < 1
  ) {
    reject();
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const end = bytes.byteLength - 22;
  if (
    view.getUint32(end, true) !== 0x06054b50 ||
    view.getUint16(end + 4, true) !== 0 ||
    view.getUint16(end + 6, true) !== 0 ||
    view.getUint16(end + 20, true) !== 0
  ) {
    reject();
  }
  const diskCount = view.getUint16(end + 8, true);
  const entryCount = view.getUint16(end + 10, true);
  const centralSize = view.getUint32(end + 12, true);
  const centralOffset = view.getUint32(end + 16, true);
  const centralEnd = centralOffset + centralSize;
  if (
    entryCount < 1 ||
    entryCount > MAX_FILES ||
    diskCount !== entryCount ||
    centralEnd !== end
  ) {
    reject();
  }

  let cursor = centralOffset;
  let localEnd = 0;
  let totalBytes = 0;
  let previousPath = '';
  const identities = new Set<string>();
  const paths: string[] = [];
  const files: Array<{ path: string; content: string }> = [];
  let hasEntryDocument = false;

  for (let index = 0; index < entryCount; index++) {
    if (cursor + 46 > centralEnd || view.getUint32(cursor, true) !== 0x02014b50) reject();
    const madeBy = view.getUint16(cursor + 4, true);
    const needed = view.getUint16(cursor + 6, true);
    const flags = view.getUint16(cursor + 8, true);
    const method = view.getUint16(cursor + 10, true);
    const time = view.getUint16(cursor + 12, true);
    const date = view.getUint16(cursor + 14, true);
    const checksum = view.getUint32(cursor + 16, true);
    const compressedSize = view.getUint32(cursor + 20, true);
    const uncompressedSize = view.getUint32(cursor + 24, true);
    const nameLength = view.getUint16(cursor + 28, true);
    const extraLength = view.getUint16(cursor + 30, true);
    const commentLength = view.getUint16(cursor + 32, true);
    const disk = view.getUint16(cursor + 34, true);
    const internalAttributes = view.getUint16(cursor + 36, true);
    const externalAttributes = view.getUint32(cursor + 38, true);
    const localOffset = view.getUint32(cursor + 42, true);
    const entryEnd = cursor + 46 + nameLength + extraLength + commentLength;
    if (
      madeBy !== 20 ||
      needed !== 20 ||
      flags !== 0x800 ||
      method !== 0 ||
      time !== 0 ||
      date !== 33 ||
      compressedSize !== uncompressedSize ||
      extraLength !== 0 ||
      commentLength !== 0 ||
      disk !== 0 ||
      internalAttributes !== 0 ||
      externalAttributes !== 0 ||
      entryEnd > centralEnd
    ) {
      reject();
    }
    const nameBytes = bytes.subarray(cursor + 46, cursor + 46 + nameLength);
    const path = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(nameBytes);
    if (!validPath(path) || (previousPath && path <= previousPath)) reject();
    const identity = path.toLowerCase();
    if (identities.has(identity)) reject();
    identities.add(identity);
    const segments = path.split('/');
    for (let part = 1; part < segments.length; part++) {
      if (identities.has(segments.slice(0, part).join('/').toLowerCase())) reject();
    }

    if (compressedSize > MAX_FILE_BYTES) reject();
    totalBytes += uncompressedSize;
    if (totalBytes > MAX_TOTAL_BYTES || totalBytes > limits.maxExtractedBytes) reject();
    const local = localOffset;
    if (
      local !== localEnd ||
      local + 30 > centralOffset ||
      view.getUint32(local, true) !== 0x04034b50 ||
      view.getUint16(local + 4, true) !== needed ||
      view.getUint16(local + 6, true) !== flags ||
      view.getUint16(local + 8, true) !== method ||
      view.getUint16(local + 10, true) !== time ||
      view.getUint16(local + 12, true) !== date ||
      view.getUint32(local + 14, true) !== checksum ||
      view.getUint32(local + 18, true) !== compressedSize ||
      view.getUint32(local + 22, true) !== uncompressedSize ||
      view.getUint16(local + 26, true) !== nameLength ||
      view.getUint16(local + 28, true) !== 0
    ) {
      reject();
    }
    const localName = bytes.subarray(local + 30, local + 30 + nameLength);
    if (localName.byteLength !== nameBytes.byteLength || localName.some((byte, offset) => byte !== nameBytes[offset])) {
      reject();
    }
    const dataStart = local + 30 + nameLength;
    const dataEnd = dataStart + compressedSize;
    if (dataEnd > centralOffset) reject();
    const data = bytes.subarray(dataStart, dataEnd);
    if (crc32(data) !== checksum) reject();
    const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(data);
    if (text.includes('\0')) reject();
    if (path === 'index.html' && text.trim()) hasEntryDocument = true;
    paths.push(path);
    files.push({ path, content: text });
    previousPath = path;
    localEnd = dataEnd;
    cursor = entryEnd;
  }

  if (cursor !== centralEnd || localEnd !== centralOffset || !hasEntryDocument) reject();
  for (const path of paths) {
    const parts = path.split('/');
    for (let index = 1; index < parts.length; index++) {
      if (identities.has(parts.slice(0, index).join('/').toLowerCase())) reject();
    }
  }
  return files;
}

export function assertWorkspaceSourceArchive(bytes: Uint8Array<ArrayBuffer>, limits: SandboxLimits): void {
  parseWorkspaceSourceArchive(bytes, limits);
}
