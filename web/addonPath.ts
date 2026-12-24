import { existsSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import type { ProxyOptions } from 'vite'

// The web add-on is one entry file named by SCRUTIFAI_WEB_ADDON (absolute, or relative to the web folder).
// Without it the build uses the empty add-on in src/addon/none.ts.
export function addonEntry(env: Record<string, string | undefined>, webDir: string): string {
  const named = env.SCRUTIFAI_WEB_ADDON
  if (!named) return join(webDir, 'src/addon/none.ts')
  const entry = resolve(webDir, named)
  if (!existsSync(entry)) throw new Error(`SCRUTIFAI_WEB_ADDON: add-on entry not found: ${entry}`)
  return entry
}

// Page addresses are plain paths that share names with the API (/runs/123). As on the server (Caddyfile), a page
// load gets the app and everything else goes to the API.
export function page(req: { method?: string; url?: string; headers: Record<string, string | string[] | undefined> }): string | undefined {
  const accept = String(req.headers.accept ?? '')
  const url = new URL(req.url ?? '/', 'http://x')
  const fileLink = url.searchParams.has('sig')
  if (req.method === 'GET' && accept.includes('text/html') && !fileLink) return '/index.html'
  return undefined
}

// Extra dev-server proxy routes an add-on needs: dev-proxy.json next to its entry, { "/path": { target?, ... } }.
// A route without a target goes to `defaultTarget`, the same API as the core's routes.
export function addonProxy(entry: string, defaultTarget?: string): Record<string, ProxyOptions> {
  const file = join(dirname(entry), 'dev-proxy.json')
  if (!existsSync(file)) return {}
  const routes = JSON.parse(readFileSync(file, 'utf8')) as Record<string, ProxyOptions>
  // JSON cannot hold the page bypass, so every add-on route gets the core one: page loads go to the app.
  return Object.fromEntries(Object.entries(routes).map(([path, options]) => [path, { target: defaultTarget, bypass: page, ...options }]))
}
