// Voice mode on the team page (O2b, C:/work/demo-team/mockup/voice/o2b.html; logic in useVoiceChat, looks in
// voiceLook.ts). A round voice button next to "Chat". While it is on, the focused screen gets a soft ring on its
// border and a slim bar along its bottom edge: the words on the left, a small mic with a waveform at the lower right.
// Neither takes a click except that mic, so the computer stays fully usable. With no screen in focus the same bar
// sits at the foot of the chat.
import type { CSSProperties } from 'react'
import { t } from '../../i18n'
import type { useVoiceChat } from '../../useVoiceChat'
import { lastWords, lookTint, ringFor, type VoiceLook } from '../../voiceLook'

type VoiceChat = ReturnType<typeof useVoiceChat>

/** What the page needs to draw the ring and the bar on the focused screen. */
export interface VoiceShown {
  look: VoiceLook
  tab: string
  onOff: () => void // voice mode off
  onBargeIn: () => void // stop the voice reading now
}

const WAVE = Array.from({ length: 14 }, (_, i) => 30 + Math.round(Math.abs(Math.sin(i * 0.9) * Math.cos(i * 0.31)) * 70))

function MicIcon() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <rect x="9" y="2" width="6" height="12" rx="3" />
      <path d="M5 11a7 7 0 0 0 14 0M12 18v4M8 22h8" />
    </svg>
  )
}

function WaveIcon() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <path d="M4 10v4M8 7v10M12 4v16M16 7v10M20 10v4" />
    </svg>
  )
}

/** The colours a look gives the ring, the bar and the button, as CSS variables. */
function voiceStyle(look: VoiceLook): CSSProperties {
  const [c1, c2, c3] = ringFor(look)
  return { '--vm-c1': `rgb(${c1})`, '--vm-c2': `rgb(${c2})`, '--vm-c3': `rgb(${c3})`, '--vm-tint': lookTint(look) } as CSSProperties
}

/** The round voice button next to "Chat". While a voice reads, a press stops the voice; otherwise it switches voice
 * mode on or off. */
export function VoiceButton({ chat, onStart }: { chat: VoiceChat; onStart: () => void }) {
  if (!chat.offered) return null
  const speaking = chat.look.kind === 'speaking'
  const label = speaking ? t('Stop reading') : chat.on ? t('Stop voice mode') : t('Voice mode')
  return (
    <button
      type="button"
      className={`team-voice-btn${chat.on ? ' is-on' : ''}${speaking ? ' is-speaking' : ''}`}
      style={chat.on ? voiceStyle(chat.look) : undefined}
      aria-pressed={chat.on}
      aria-label={label}
      title={chat.on ? label : t('Talk to the team. A pause sends what you said, and replies are read aloud. Your browser sends your voice to its maker to turn it into text.')}
      onClick={() => {
        if (speaking) return chat.bargeIn()
        if (!chat.on) onStart()
        chat.toggle()
      }}
    >
      <WaveIcon />
    </button>
  )
}

/** The voice errors under the chat (they switch voice mode off). */
export function VoiceProblem({ chat }: { chat: VoiceChat }) {
  if (chat.problem === 'blocked') return <p className="team-error">{t('The microphone is blocked. Allow it in your browser settings.')}</p>
  if (chat.problem === 'failed') return <p className="team-error">{t('Voice typing is not working right now. Please type instead.')}</p>
  return null
}

/** The soft gradient ring round the focused screen: behind the card, so only its edge shows. */
export function VoiceRing({ look }: { look: VoiceLook }) {
  return (
    <>
      <div className={`vm-ring vm-halo is-${look.kind}`} style={voiceStyle(look)} aria-hidden="true" />
      <div className={`vm-ring is-${look.kind}`} style={voiceStyle(look)} aria-hidden="true" />
    </>
  )
}

/** The slim bar: words on the left, the mic and waveform (or three soft dots while waiting for the reply) at the
 * lower right. `docked`: at the foot of the chat instead of over the screen. */
export function VoiceBar({ v, docked = false }: { v: VoiceShown; docked?: boolean }) {
  const { look } = v
  if (look.kind === 'off') return null
  const speaking = look.kind === 'speaking'
  const who = speaking ? look.member : t('You')
  return (
    <div className={`vm-bar is-${look.kind}${docked ? ' is-docked' : ''}`} style={voiceStyle(look)} role="status" aria-live="polite">
      <span className="vm-tag">{who}</span>
      <span className="vm-words" key={`${look.kind}:${speaking ? look.member : ''}`}>
        {look.kind === 'listening' && (
          <>
            <b>{t('Start speaking')}</b> <span className="vm-hint">{t('To {name}', { name: v.tab })}</span>
          </>
        )}
        {look.kind === 'hearing' && (
          <>
            {lastWords(look.words)}
            <i className="vm-caret" aria-hidden="true" />
          </>
        )}
        {look.kind === 'waiting' && <span className="vm-faded">{lastWords(look.words)}</span>}
        {speaking && <span className="vm-read">{look.words}</span>}
      </span>
      <span className="vm-side">
        <span className="vm-wave" aria-hidden="true">
          {WAVE.map((h, i) => (
            <i key={i} style={{ height: `${h}%`, animationDelay: `${-(i % 7) * 0.13}s` }} />
          ))}
        </span>
        <span className="vm-dots" aria-hidden="true">
          <s />
          <s />
          <s />
        </span>
        <button
          type="button"
          className="vm-stop"
          aria-label={speaking ? t('Stop reading') : t('Stop voice mode')}
          title={speaking ? t('Stop reading') : t('Stop voice mode')}
          onClick={speaking ? v.onBargeIn : v.onOff}
        >
          {speaking ? (
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <rect x="7" y="7" width="10" height="10" rx="2" />
            </svg>
          ) : (
            <MicIcon />
          )}
        </button>
      </span>
    </div>
  )
}
