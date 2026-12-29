export interface VirtualFile {
  readonly path: string;
  readonly text: string;
}

export interface VirtualFilePatch {
  path: string;
  expected: string | null;
  replacement: string | null;
}

const MAX_FILES = 100;
const MAX_FILE_BYTES = 250_000;
const MAX_PROJECT_BYTES = 1_000_000;

function assertRelativePath(path: string): void {
  const segments = path.split('/');
  if (path.length > 240 || segments.some((segment) => !/^[a-z0-9_-][a-z0-9_.-]*$/i.test(segment))) {
    throw new Error('Virtual file path is invalid.');
  }
}

/** In-memory structured text tools. Each instance receives only one authorized revision. */
export class VirtualFiles {
  private files: Map<string, string>;

  constructor(files: readonly VirtualFile[]) {
    this.files = new Map(files.map(({ path, text }) => [path, text]));
    if (this.files.size !== files.length) throw new Error('Duplicate virtual file.');
    this.validate(this.files);
  }

  private validate(files: ReadonlyMap<string, string>): void {
    if (files.size > MAX_FILES) throw new Error('Too many virtual files.');
    const encoder = new TextEncoder();
    let total = 0;
    const paths = [...files.keys()].map((path) => path.toLowerCase());
    const identities = new Set(paths);
    if (identities.size !== files.size) throw new Error('Ambiguous virtual file path.');
    for (const [path, text] of files) {
      assertRelativePath(path);
      const segments = path.toLowerCase().split('/');
      if (segments.some((_, index) => index > 0 && identities.has(segments.slice(0, index).join('/')))) {
        throw new Error('Virtual file overlaps a directory.');
      }
      const bytes = encoder.encode(text).byteLength;
      if (bytes > MAX_FILE_BYTES) throw new Error('Virtual file is too large.');
      total += bytes;
    }
    if (total > MAX_PROJECT_BYTES) throw new Error('Virtual project is too large.');
  }

  list(): string[] {
    return [...this.files.keys()].sort();
  }

  read(path: string): string | null {
    assertRelativePath(path);
    return this.files.get(path) ?? null;
  }

  search(query: string, limit = 20): string[] {
    if (!query || query.length > 200 || !Number.isInteger(limit) || limit < 1 || limit > 100) {
      throw new Error('Virtual file search is invalid.');
    }
    return this.list()
      .filter((path) => this.files.get(path)?.includes(query))
      .slice(0, limit);
  }

  /** Apply the whole batch only if every edit still matches its base text. */
  apply(patches: readonly VirtualFilePatch[]): void {
    if (patches.length > MAX_FILES) throw new Error('Too many virtual file edits.');
    const updated = new Map(this.files);
    const seen = new Set<string>();
    for (const { path, expected, replacement } of patches) {
      assertRelativePath(path);
      if (seen.has(path) || (this.files.get(path) ?? null) !== expected) {
        throw new Error('Virtual file edit conflicts with the base revision.');
      }
      seen.add(path);
      if (replacement === null) updated.delete(path);
      else updated.set(path, replacement);
    }
    this.validate(updated);
    this.files = updated;
  }
}
