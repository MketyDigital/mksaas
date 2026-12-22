'use client';

import Editor, { loader } from '@monaco-editor/react';
import { useEffect, useState } from 'react';

let configured: Promise<void> | undefined;
function configureLocalEditor() {
  configured ??= import('monaco-editor').then((monaco) => {
    const env = globalThis.MonacoEnvironment;
    if (!env?.getWorker && !env?.getWorkerUrl) {
      globalThis.MonacoEnvironment = {
        ...env,
        getWorker(_id, label) {
          if (label === 'html' || label === 'handlebars' || label === 'razor') return new Worker(new URL('./builder-html.worker.ts', import.meta.url), { type: 'module' });
          if (label === 'css' || label === 'scss' || label === 'less') return new Worker(new URL('./builder-css.worker.ts', import.meta.url), { type: 'module' });
          if (label === 'json') return new Worker(new URL('./builder-json.worker.ts', import.meta.url), { type: 'module' });
          if (label === 'javascript' || label === 'typescript') return new Worker(new URL('./builder-ts.worker.ts', import.meta.url), { type: 'module' });
          return new Worker(new URL('./builder-editor.worker.ts', import.meta.url), { type: 'module' });
        },
      };
    }
    loader.config({ monaco });
  });
  return configured;
}
const languages: Record<string, string> = { html: 'html', css: 'css', js: 'javascript', jsx: 'javascript', ts: 'typescript', tsx: 'typescript', json: 'json', md: 'markdown', svg: 'xml' };
export function BuilderMonacoEditor({ path, value, disabled, onChange }: { path: string; value: string; disabled: boolean; onChange: (value: string) => void }) {
  const [ready, setReady] = useState(false);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let active = true;
    void configureLocalEditor().then(() => { if (active) setReady(true); }, () => { if (active) setFailed(true); });
    return () => { active = false; };
  }, []);
  if (!ready) return <div>
    <p className="text-sm text-muted-foreground">{failed ? 'Code editor unavailable; using plain text.' : 'Loading code editor…'}</p>
    <textarea aria-label={'Edit ' + path} className="block min-h-64 w-full rounded border p-3 font-mono text-sm" spellCheck={false} disabled={disabled} value={value} onChange={(event) => onChange(event.target.value)} />
  </div>;
  return <Editor height="360px" path={'file:///builder/' + path} language={languages[path.split('.').pop()?.toLowerCase() ?? ''] ?? 'plaintext'} value={value} onChange={(next) => { if (!disabled) onChange(next ?? ''); }} options={{ readOnly: disabled, ariaLabel: 'Edit ' + path, minimap: { enabled: false }, automaticLayout: true, wordWrap: 'on' }} />;
}
