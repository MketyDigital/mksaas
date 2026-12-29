import { type BuilderRevision, createBuilderRevision } from './builder-revision';

const encoder = new TextEncoder();

/** Revalidate untrusted persisted or transported manifests before exporting. */
export async function verifyBuilderRevision(revision: BuilderRevision, expected: string): Promise<BuilderRevision> {
  if (!revision || revision.version !== 1 || !/^[a-f0-9]{64}$/.test(expected) ||
      revision.sha256 !== expected) throw new Error('Invalid builder revision integrity.');
  const canonical = await createBuilderRevision(revision.files);
  if (canonical.sha256 !== expected) throw new Error('Invalid builder revision integrity.');
  return canonical;
}

function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (const byte of bytes) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

/** Canonical ZIP32 (stored entries, fixed DOS epoch, UTF-8, no extras).
 * Only verified source files are exported; no filesystem or publish authority. */
export async function exportBuilderZip(revision: BuilderRevision, expected: string): Promise<Uint8Array<ArrayBuffer>> {
  const verified = await verifyBuilderRevision(revision, expected);
  const entries = verified.files.map(({ path, content }) => {
    const name = encoder.encode(path);
    const data = encoder.encode(content);
    return { name, data, crc: crc32(data) };
  });
  const localSize = entries.reduce((n, e) => n + 30 + e.name.length + e.data.length, 0);
  const centralSize = entries.reduce((n, e) => n + 46 + e.name.length, 0);
  const bytes = new Uint8Array(localSize + centralSize + 22);
  const view = new DataView(bytes.buffer);
  const u16 = (i: number, v: number) => view.setUint16(i, v, true);
  const u32 = (i: number, v: number) => view.setUint32(i, v, true);
  let local = 0, central = localSize;
  for (const { name, data, crc } of entries) {
    u32(local, 0x04034b50);
    u16(local + 4, 20);
    u16(local + 6, 0x800);
    u16(local + 12, 33);
    u32(local + 14, crc);
    u32(local + 18, data.length);
    u32(local + 22, data.length);
    u16(local + 26, name.length);
    bytes.set(name, local + 30);
    bytes.set(data, local + 30 + name.length);

    u32(central, 0x02014b50);
    u16(central + 4, 20);
    u16(central + 6, 20);
    u16(central + 8, 0x800);
    u16(central + 14, 33);
    u32(central + 16, crc);
    u32(central + 20, data.length);
    u32(central + 24, data.length);
    u16(central + 28, name.length);
    u32(central + 42, local);
    bytes.set(name, central + 46);
    local += 30 + name.length + data.length;
    central += 46 + name.length;
  }
  u32(central, 0x06054b50);
  u16(central + 8, entries.length);
  u16(central + 10, entries.length);
  u32(central + 12, centralSize);
  u32(central + 16, localSize);
  return bytes;
}
