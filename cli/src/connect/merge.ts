// Merge our server into another tool's config text without dropping anything else in it.

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);

/** Set `<keyPath...>.<name> = entry` in a JSON document. Throws if the text is not plain JSON (comments included) or
 *  a section on the path is not an object, so a file we cannot read safely is never overwritten. */
export function mergeJsonServer(text: string | null, keyPath: string[], name: string, entry: unknown): string {
  let doc: unknown = {};
  if (text !== null && text.trim() !== '') {
    try { doc = JSON.parse(text.replace(/^﻿/, '')); } catch (e) { throw new Error(`not plain JSON: ${(e as Error).message}`); }
  }
  if (!isObj(doc)) throw new Error('the file is not a JSON object');
  let node: Obj = doc;
  for (const k of keyPath) {
    if (node[k] === undefined) node[k] = {};
    const next = node[k];
    if (!isObj(next)) throw new Error(`"${k}" is not an object`);
    node = next;
  }
  node[name] = entry;
  return JSON.stringify(doc, null, 2) + '\n';
}

const HEADER = /^\s*\[\s*([^[\]]+?)\s*\]\s*(#.*)?$/;

function normTable(raw: string): string {
  const parts: string[] = [];
  let cur = '';
  let quote = '';
  for (const ch of raw) {
    if (quote) { if (ch === quote) quote = ''; else cur += ch; continue; }
    if (ch === '"' || ch === "'") { quote = ch; continue; }
    if (ch === '.') { parts.push(cur.trim()); cur = ''; continue; }
    cur += ch;
  }
  parts.push(cur.trim());
  return parts.join('.');
}

/** Replace the TOML table `table` (and its sub-tables `table.*`) with `block`, appended at the end. Returns null when
 *  the same table is set another way (dotted keys or an inline table), which we do not edit. */
export function upsertTomlTables(text: string | null, table: string, block: string): string | null {
  const src = (text ?? '').replace(/^﻿/, '');
  const eol = src.includes('\r\n') ? '\r\n' : '\n';
  const [parent, leaf] = [table.slice(0, table.lastIndexOf('.')), table.slice(table.lastIndexOf('.') + 1)];
  const keep: string[] = [];
  let current = '';
  let ours = false;
  for (const line of src.split(/\r?\n/)) {
    const h = HEADER.exec(line);
    if (h && !line.trim().startsWith('[[')) {
      current = normTable(h[1]);
      ours = current === table || current.startsWith(table + '.');
      if (ours) continue;
    } else if (ours) {
      continue;
    } else {
      const t = line.trim();
      const keyRe = new RegExp(`^["']?${leaf}["']?\\s*[.=]`);
      if (current === parent && keyRe.test(t)) return null;
      if (current === '' && t.startsWith(parent) && new RegExp(`^${parent}\\s*(\\.\\s*["']?${leaf}["']?\\s*[.=]|=.*\\b${leaf}\\b)`).test(t)) return null;
    }
    keep.push(line);
  }
  const rest = keep.join(eol).trimEnd();
  const body = block.replace(/\r?\n/g, eol);
  return rest ? rest + eol + eol + body : body;
}
