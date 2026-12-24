// Page addresses are plain paths (app.scrutifai.com/runs/123), not #/ links.
// The server sends every page load to index.html (deploy/cloud/Caddyfile), and API calls go to the API.

// Tells the app the address changed. Back and forward fire it too.
export const ROUTE_EVENT = 'popstate'

// The path and query, as a page address: "/runs/123?watch=1".
export function here(): string {
  return location.pathname + location.search
}

// Opens a page of the app without reloading it. Takes a path, an old #/path, or a full URL (Clerk passes those).
export function go(to: string, replace = false): void {
  const url = new URL(to.replace(/^#\//, '/'), location.href)
  if (url.origin !== location.origin) {
    location.assign(url.href)
    return
  }
  const next = url.pathname + url.search + url.hash
  if (next === here() + location.hash) return
  if (replace) history.replaceState(null, '', next)
  else history.pushState(null, '', next)
  window.dispatchEvent(new PopStateEvent(ROUTE_EVENT))
}

// Old links (emails, bookmarks, the website) use #/path. They open the same page at the plain path.
// The query the link arrived with is kept ("/?utm_source=x#/legal/terms" -> "/legal/terms?utm_source=x"): the website
// adds a visitor's utm values to its links, and firstTouch.ts reads them.
export function plainAddress(hash: string, search: string): string {
  const to = hash.slice(1)
  return to.includes('?') ? to : to + search
}
// Runs when this file loads, before any page reads the address.
if (typeof location !== 'undefined' && location.hash.startsWith('#/')) history.replaceState(null, '', plainAddress(location.hash, location.search))

// File links (signed with sig=, or a challenge's files) are served by the API, so the browser opens them itself.
function isFileLink(url: URL): boolean {
  return url.searchParams.has('sig') || /^\/challenges\/[^/]+\/files\//.test(url.pathname)
}

// Clicks on the app's own links change the page without a reload.
export function interceptLinks(): void {
  document.addEventListener('click', (e) => {
    if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return
    const a = (e.target as Element | null)?.closest?.('a')
    if (!a || a.hasAttribute('download') || (a.target && a.target !== '_self')) return
    const href = a.getAttribute('href')
    if (!href || href.startsWith('#')) return
    const url = new URL(href, location.href)
    if (url.origin !== location.origin || isFileLink(url)) return
    e.preventDefault()
    go(url.pathname + url.search + url.hash) // the hash for /plan#earnings (the top bar's earnings link)
  })
}
