import type { BuilderRevision } from './builder-revision';
import { verifyBuilderRevision } from './builder-export';

/** Deliberately script-free preview. Rebuild from a narrow DOM allowlist rather
 * than embedding arbitrary source HTML in the authenticated application. */
export async function buildSafeBuilderPreview(revision: BuilderRevision, expected: string, page = 'index.html'): Promise<string> {
  const canonical = await verifyBuilderRevision(revision, expected);
  const entry = canonical.files.find((file) => file.path === page && /\.html$/i.test(file.path));
  if (!entry) throw new Error('Choose an HTML page from this revision.');
  // Template contents are inert, including image and iframe resource loading.
  const parsed = document.createElement('template');
  parsed.innerHTML = entry.content;
  const allowed = new Set(['div','span','main','section','article','header','footer','nav','h1','h2','h3','h4','h5','h6','p','ul','ol','li','table','thead','tbody','tr','th','td','strong','em','small','br','hr','pre','code','blockquote','button','label','details','summary','input']);
  const blocked = new Set(['script','style','iframe','object','embed','template','svg','math','noscript']);
  const doc = document.implementation.createHTMLDocument('');
  let count = 0;
  const copy = (node: Node, parent: Node, depth = 0) => {
    if (++count > 20000 || depth > 128) throw new Error('Preview layout exceeds complexity limit.');
    if (node.nodeType === 3) { parent.appendChild(doc.createTextNode(node.textContent ?? '')); return; }
    if (node.nodeType !== 1) return;
    const element = node as Element;
    const tag = element.localName;
    if (blocked.has(tag)) return;
    let target = parent;
    if (allowed.has(tag)) {
      const kind = element.getAttribute('type')?.toLowerCase();
      if (tag === 'input' && kind !== 'checkbox' && kind !== 'radio') return;
      const created = doc.createElement(tag);
      // Only native toggles. Never copy form destinations, values or event handlers.
      if (tag === 'details' && element.hasAttribute('open')) created.setAttribute('open', '');
      if (tag === 'input' && kind) {
        created.setAttribute('type', kind);
        if (element.hasAttribute('checked')) created.setAttribute('checked', '');
        if (element.hasAttribute('disabled')) created.setAttribute('disabled', '');
        if (kind === 'radio' && element.hasAttribute('name')) created.setAttribute('name', element.getAttribute('name')!);
      }
      if (tag === 'label' && element.hasAttribute('for')) created.setAttribute('for', element.getAttribute('for')!);
      for (const name of ['class','id','title']) {
        const value = element.getAttribute(name);
        if (value !== null) created.setAttribute(name, value);
      }
      parent.appendChild(created); target = created;
    }
    for (const child of Array.from(node.childNodes)) copy(child, target, depth + 1);
  };
  for (const child of Array.from(parsed.content.childNodes)) copy(child, doc.body);
  const styles = canonical.files.filter((file) => file.path.endsWith('.css')).map((file) => file.content).join('\n');
  const safeCss = styles.replace(/</g, '\\3c ');
  return '<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src \'none\'; style-src \'unsafe-inline\'; base-uri \'none\'; form-action \'none\'"><style>' + safeCss + '</style></head><body>' + doc.body.innerHTML + '</body></html>';
}
