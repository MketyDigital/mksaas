import { VirtualFiles } from './virtual-files';

describe('structured virtual file tools', () => {
  it('lists, reads and searches one revision and applies a batch of edits', () => {
    const files = new VirtualFiles([{ path: 'src/index.ts', text: 'old' }]);
    files.apply([
      { path: 'src/index.ts', expected: 'old', replacement: 'new' },
      { path: 'readme.md', expected: null, replacement: 'new' },
    ]);
    expect(files.list()).toEqual(['readme.md', 'src/index.ts']);
    expect(files.read('src/index.ts')).toBe('new');
    expect(files.search('new', 1)).toEqual(['readme.md']);
    files.apply([{ path: 'readme.md', expected: 'new', replacement: null }]);
    expect(files.read('readme.md')).toBeNull();
  });

  it('rejects absolute paths, traversal, and ambiguous file identities', () => {
    for (const path of ['/root.txt', '../root.txt', 'src/../root.txt', 'src/%2e%2e/root', 'src//index', 'src\\file']) {
      expect(() => new VirtualFiles([{ path, text: 'text' }])).toThrow();
    }
    for (const path of ['SRC.txt', 'src.txt/index']) {
      expect(
        () =>
          new VirtualFiles([
            { path: 'src.txt', text: 'text' },
            { path, text: 'other' },
          ]),
      ).toThrow();
    }
  });

  it('leaves the original revision intact after stale or oversized edits', () => {
    const files = new VirtualFiles([{ path: 'index.ts', text: 'old' }]);
    for (const other of [
      { path: 'readme.md', expected: 'stale', replacement: 'new' },
      { path: 'readme.md', expected: null, replacement: 'é'.repeat(125_001) },
    ]) {
      expect(() => files.apply([{ path: 'index.ts', expected: 'old', replacement: 'new' }, other])).toThrow();
      expect(files.read('index.ts')).toBe('old');
      expect(files.list()).toEqual(['index.ts']);
    }
  });
});
