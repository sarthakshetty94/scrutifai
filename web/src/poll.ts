// Calls `load` at once and every `ms` while the tab is visible, not at all while it is hidden, and again at once when it
// shows. Returns the stop function. No React or DOM import, so `node --test` can drive it with a fake page.
export interface PollEnv {
  visible: () => boolean
  onVisibility: (fn: () => void) => () => void // listen for visibility changes; returns the unlisten function
  every: (fn: () => void, ms: number) => number
  stop: (id: number) => void
}

export function pollWhileVisible(load: () => void, ms: number, env: PollEnv): () => void {
  let timer: number | null = null
  const start = () => {
    if (timer === null) timer = env.every(load, ms)
  }
  const pause = () => {
    if (timer !== null) env.stop(timer)
    timer = null
  }
  const changed = () => {
    if (!env.visible()) return pause()
    if (timer !== null) return
    load()
    start()
  }
  changed()
  const unlisten = env.onVisibility(changed)
  return () => {
    unlisten()
    pause()
  }
}

// The real page.
export function pageEnv(): PollEnv {
  return {
    visible: () => document.visibilityState === 'visible',
    onVisibility: (fn) => {
      document.addEventListener('visibilitychange', fn)
      return () => document.removeEventListener('visibilitychange', fn)
    },
    every: (fn, ms) => window.setInterval(fn, ms),
    stop: (id) => window.clearInterval(id),
  }
}
