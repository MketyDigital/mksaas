import { decodeGitHubTextFile, parseGitHubSourceSelection } from './github-source';

describe('AI Studio GitHub sources', () => {
  it('validates a single repository file path', () => {
    expect(parseGitHubSourceSelection({ owner: 'MketyDigital', repository: 'mksaas', path: 'src/app.tsx' })).toEqual({
      owner: 'MketyDigital',
      repository: 'mksaas',
      path: 'src/app.tsx',
    });
    expect(parseGitHubSourceSelection({ owner: 'owner', repository: 'repo', path: '../secrets.env' })).toBeNull();
  });

  it('decodes bounded UTF-8 files while rejecting binary, directories, and oversized values', () => {
    expect(decodeGitHubTextFile({ type: 'file', encoding: 'base64', content: btoa('export const answer = 42;') })).toBe(
      'export const answer = 42;',
    );
    expect(decodeGitHubTextFile({ type: 'dir', encoding: 'base64', content: btoa('x') })).toBeNull();
    expect(decodeGitHubTextFile({ type: 'file', encoding: 'base64', content: btoa('x\0y') })).toBeNull();
    expect(decodeGitHubTextFile({ type: 'file', encoding: 'base64', content: btoa('x'.repeat(16_001)) })).toBeNull();
  });
});
