/** @jest-environment node */
import { extractWorkspaceDocument } from './workspace-document';
import { retrieveWorkspaceReference } from './workspace-research';
import { readWorkspaceZip } from './workspace-zip';

const signal = new AbortController().signal;
const buffer = (text: string) => new TextEncoder().encode(text).buffer;
it('extracts bounded CSV and rejects invalid or oversized text', async () => {
  await expect(extractWorkspaceDocument('test.csv', buffer('a,b\n1,"x,y"'), signal)).resolves.toEqual({name:'test.csv', content:'[["a","b"],["1","x,y"]]'});
  await expect(extractWorkspaceDocument('test.txt', buffer('x'.repeat(16001)), signal)).rejects.toThrow('exceeds');
  await expect(extractWorkspaceDocument('../test.txt', buffer('x'), signal)).rejects.toThrow();
  await expect(readWorkspaceZip(buffer('not a zip'), signal)).rejects.toThrow();
});
it('never dispatches unapproved or credentialed URLs and refuses redirects', async () => {
  const fetcher = jest.fn(async () => new Response('Reference', {headers:{'content-type':'text/plain'}}));
  for (const url of ['https://127.0.0.1/a','https://evil.test/a','https://foo@docs.github.com/a','https://docs.github.com.evil.org/a','https://docs.github.com/a?secret=1']) {
    await expect(retrieveWorkspaceReference(url,signal,fetcher)).rejects.toThrow();
  }
  expect(fetcher).not.toHaveBeenCalled();
  await expect(retrieveWorkspaceReference('https://docs.github.com/en/rest',signal,fetcher)).resolves.toMatchObject({content:'Reference',truncated:false});
  expect(fetcher).toHaveBeenCalledWith(expect.any(URL),expect.objectContaining({redirect:'error',credentials:'omit'}));
  await expect(retrieveWorkspaceReference('https://docs.github.com/en/rest',signal,async()=>new Response(null,{status:302}))).rejects.toThrow();
});
