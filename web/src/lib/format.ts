// Dates, durations and initials for the signed-in Home's boxes (components/o1/HomeBoxes.tsx). No i18n import, so
// `node --test` can load this file.

/** "19 Dec, 20:46", or "today, 01:39" (24-hour). */
export function shortWhen(iso: string, now = new Date()): string {
  const d = new Date(iso)
  const time = d.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', hour12: false })
  if (d.toDateString() === now.toDateString()) return `today, ${time}`
  return `${d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })}, ${time}`
}

/** "1 h 12 min", "8 min". */
export function runningFor(fromIso: string, now = new Date()): string {
  const min = Math.max(0, Math.floor((now.getTime() - Date.parse(fromIso)) / 60000))
  const h = Math.floor(min / 60)
  return h > 0 ? `${h} h ${min % 60} min` : `${min} min`
}

/** Initials for a connected tool's tile: "Claude Code" -> "CC". */
export function initials(name: string): string {
  const words = name.trim().split(/\s+/).filter(Boolean)
  if (words.length === 0) return '?'
  return words.length === 1 ? words[0].slice(0, 2).toUpperCase() : (words[0][0] + words[1][0]).toUpperCase()
}
