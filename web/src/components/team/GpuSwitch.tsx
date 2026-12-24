// GPU on the team page (docs/superpowers/specs/2026-12-19-team-gpu-and-layouts-design.md G2, G4, G5): a worker's GPU
// switch on a proposal card, and the GPU badge on a computer's tile.
import { t } from '../../i18n'
import { GPU_NONE_FREE, type GpuChoice } from '../../teamGpu'
import '../../teamTree.css'

export function GpuBadge() {
  return <span className="team-chip is-gpu">{t('GPU')}</span>
}

export default function GpuSwitch({ label, choice, onChange }: { label: string; choice: GpuChoice; onChange: (on: boolean) => void }) {
  return (
    <>
      <label className={`team-gpu-switch${choice.on ? ' is-on' : ''}`} title={t('Give {name} a GPU', { name: label })}>
        <input
          type="checkbox"
          role="switch"
          checked={choice.on}
          disabled={choice.disabled && !choice.on}
          aria-label={t('Give {name} a GPU', { name: label })}
          onChange={(e) => onChange(e.target.checked)}
        />
        <i aria-hidden="true" />
        {t('GPU')}
      </label>
      {choice.note && <p className="team-gpu-note">{t(GPU_NONE_FREE)}</p>}
    </>
  )
}
