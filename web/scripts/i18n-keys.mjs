// Lists every t('...') key in web/src and reports keys each locale file is missing.
// Usage: node scripts/i18n-keys.mjs            -> prints missing counts per locale
//        node scripts/i18n-keys.mjs --json     -> prints all keys as a JSON array
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'

const SRC = new URL('../src/', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')
const CALL = /\bt\(\s*'((?:[^'\\]|\\.)*)'/g

function files(dir) {
  return readdirSync(dir).flatMap((n) => {
    const p = join(dir, n)
    if (statSync(p).isDirectory()) return files(p)
    return /\.(ts|tsx)$/.test(n) ? [p] : []
  })
}

const keys = new Set()
for (const f of files(SRC)) {
  for (const m of readFileSync(f, 'utf8').matchAll(CALL)) keys.add(m[1].replace(/\\(.)/g, '$1'))
}
const all = [...keys].sort()

if (process.argv.includes('--json')) {
  console.log(JSON.stringify(all, null, 2))
} else {
  let bad = false
  for (const l of ['tr', 'ur', 'ar-PS', 'ar-SD', 'so']) {
    const dict = JSON.parse(readFileSync(join(SRC, 'locales', `${l}.json`), 'utf8'))
    const missing = all.filter((k) => !dict[k])
    const vars = all.filter((k) => dict[k] && (k.match(/\{\w+\}/g) ?? []).sort().join() !== (dict[k].match(/\{\w+\}/g) ?? []).sort().join())
    console.log(`${l}: ${all.length - missing.length}/${all.length} translated, ${missing.length} missing, ${vars.length} placeholder mismatches`)
    for (const k of vars) console.log(`  placeholder mismatch: ${k}`)
    if (missing.length || vars.length) bad = true
  }
  process.exitCode = bad ? 1 : 0
}
