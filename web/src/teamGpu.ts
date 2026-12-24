// GPU switches on a proposal card (docs/superpowers/specs/2026-12-19-team-gpu-and-layouts-design.md G2, G4). No i18n or
// React import, so node --test can load this file.

export interface GpuStatus {
  used: number // the team's live GPU computers
  max: number // team_max_gpu
  free: boolean // a worker could get a GPU now
}

export interface GpuWorker {
  label: string
  gpu?: boolean // the Lead's choice
  role?: string // 'lead' for a proposed sub-Lead, which never gets a GPU
}

export interface GpuChoice {
  on: boolean // the switch is on: this worker starts on a GPU computer
  disabled: boolean // the switch cannot be turned on (no GPU left) or changed at all
  note: boolean // a GPU was asked for, but none is free: "GPU recommended, but none is free right now…"
}

export const GPU_NONE_FREE = 'GPU recommended, but none is free right now. This worker will run without one.'

// Each worker's switch: preset to the Lead's choice, the owner's flips over it (`picked`), at most the GPUs the team
// may still get on at once. With none free, the switches are off and disabled, and a worker that asked shows the note.
export function gpuChoices(workers: GpuWorker[], gpu: GpuStatus | undefined, picked: Record<string, boolean>): Record<string, GpuChoice> {
  let left = gpu?.free ? Math.max(0, gpu.max - gpu.used) : 0
  const none = left === 0
  const out: Record<string, GpuChoice> = {}
  for (const w of workers) {
    if (w.role === 'lead') continue
    const want = picked[w.label] ?? Boolean(w.gpu)
    const on = want && left > 0
    if (on) left -= 1
    out[w.label] = { on, disabled: none, note: want && !on }
  }
  // once the GPUs are given out, the other switches cannot be turned on
  for (const c of Object.values(out)) if (!c.on && left === 0) c.disabled = true
  return out
}

// The owner's overrides sent with Start workers: every switch, so the server does what the card showed.
export function gpuOverrides(choices: Record<string, GpuChoice>): Record<string, boolean> {
  return Object.fromEntries(Object.entries(choices).map(([label, c]) => [label, c.on]))
}

// Every string the GPU parts of the team page show (components/team/GpuSwitch.tsx), for the locale test.
export const GPU_STRINGS = ['GPU', 'Give {name} a GPU', GPU_NONE_FREE] as const
