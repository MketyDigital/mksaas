// Pure builder revision contract; no authority to persist, execute or publish.
const encoder = new TextEncoder();
const MAX_FILES = 40;
const MAX_BYTES = 1_000_000;
const MAX_FILE_BYTES = 256_000;

export type BuilderFile = Readonly<{ path: string; content: string }>;
export type BuilderRevision = Readonly<{ version: 1; files: readonly BuilderFile[]; sha256: string }>;
export type BuilderPatch = Readonly<{ path: string; before: string | null; after: string | null }>;

function validPath(path: string) {
  return path.length <= 180 && /^[A-Za-z0-9_-][A-Za-z0-9._/-]*$/.test(path) &&
    path.split('/').every((part) => /^[A-Za-z0-9_-][A-Za-z0-9._-]*$/.test(part) && !part.endsWith('.') &&
      !/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part)) &&
    /\.(html|css|js|json|txt|md|svg|ts|tsx|jsx)$/i.test(path);
}

export async function builderDigest(content: string): Promise<string> {
  const bytes = await crypto.subtle.digest('SHA-256', encoder.encode(content));
  return Array.from(new Uint8Array(bytes), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

export async function createBuilderRevision(input: readonly BuilderFile[]): Promise<BuilderRevision> {
  if (!Array.isArray(input) || input.length < 1 || input.length > MAX_FILES) throw new Error('Invalid file count.');
  let size = 0;
  const names = new Set<string>();
  const files = input.map((file) => {
    if (!file || typeof file.path !== 'string' || typeof file.content !== 'string' || !validPath(file.path) ||
        file.content.includes('\0')) throw new Error('Invalid builder file.');
    const key = file.path.toLowerCase();
    if (names.has(key)) throw new Error('Duplicate builder path.');
    names.add(key);
    const bytes = encoder.encode(file.content).length;
    size += bytes;
    if (bytes > MAX_FILE_BYTES || size > MAX_BYTES) throw new Error('Builder size exceeded.');
    return Object.freeze({ path: file.path, content: file.content });
  }).sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
  if (!files.some((file) => file.path === 'index.html' && file.content.trim())) throw new Error('Entry document required.');
  for (const name of names) {
    const parts = name.split('/');
    for (let i = 1; i < parts.length; i++) {
      if (names.has(parts.slice(0, i).join('/'))) throw new Error('Conflicting builder path.');
    }
  }
  const manifest = JSON.stringify({ version: 1, files });
  return Object.freeze({ version: 1, files: Object.freeze(files), sha256: await builderDigest(manifest) });
}

/** Compare-and-replace exact file contents; never fuzzy apply or partially commit. */
export async function applyBuilderPatch(base: BuilderRevision, expected: string, changes: readonly BuilderPatch[]) {
  const verified = await createBuilderRevision(base.files);
  if (base.version !== 1 || base.sha256 !== expected || verified.sha256 !== expected) throw new Error('Stale builder revision.');
  if (!Array.isArray(changes) || changes.length < 1 || changes.length > MAX_FILES) throw new Error('Invalid patch count.');
  const files = new Map(verified.files.map(({ path, content }) => [path, content]));
  const seen = new Set<string>();
  for (const change of changes) {
    if (!change || typeof change.path !== 'string' || !validPath(change.path) ||
        (change.before !== null && typeof change.before !== 'string') ||
        (change.after !== null && typeof change.after !== 'string') ||
        change.before === change.after || seen.has(change.path.toLowerCase())) throw new Error('Invalid builder patch.');
    seen.add(change.path.toLowerCase());
    if ((files.get(change.path) ?? null) !== change.before) throw new Error('Builder patch conflict.');
    if (change.after === null) files.delete(change.path);
    else files.set(change.path, change.after);
  }
  return createBuilderRevision(Array.from(files, ([path, content]) => ({ path, content })));
}
