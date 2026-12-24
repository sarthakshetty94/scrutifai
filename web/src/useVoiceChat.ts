// Hands-free voice chat for the team chat (docs/superpowers/specs/2026-12-20-voice-chat-design.md). The logic is in
// handsFree.ts and speaker.ts; this hook ties it to ChatPanel's box, tab and feed.
import { useCallback, useEffect, useReducer, useRef, useState } from 'react'
import { lang } from './i18n'
import { voiceLang, type VoiceProblem } from './voice'
import { HandsFree, handsFreeOffered, newToRead, voicePartner, type RecognitionLike } from './handsFree'
import { browserSpeaker, silentSpeaker, speakable, type Speaker, type UtteranceLike, type SynthLike } from './speaker'
import type { TeamFeed } from './team'
import { LOOK_OFF, WAIT_MS, nextLook } from './voiceLook'

function recognitionClass(): (new () => RecognitionLike) | null {
  const w = window as unknown as { SpeechRecognition?: new () => RecognitionLike; webkitSpeechRecognition?: new () => RecognitionLike }
  return w.SpeechRecognition ?? w.webkitSpeechRecognition ?? null
}

function makeSpeaker(team: () => string[]): Speaker {
  const synth = (window as unknown as { speechSynthesis?: SynthLike }).speechSynthesis
  const Utterance = (window as unknown as { SpeechSynthesisUtterance?: new (text: string) => UtteranceLike }).SpeechSynthesisUtterance
  if (!synth || !Utterance) return silentSpeaker
  synth.getVoices() // Chrome loads its voices on the first ask
  return browserSpeaker(synth, (text) => new Utterance(text), team)
}

/** `text` is the message box. `setText` shows what was heard; `send` is ChatPanel's own send to the current tab (false
 * when nothing was sent). */
export function useVoiceChat(p: { feed: TeamFeed; tab: string; text: string; setText: (t: string) => void; send: (words: string, to: string) => Promise<boolean> }) {
  const code = voiceLang(lang, navigator.language)
  const offered = handsFreeOffered(code, !!recognitionClass()) && p.feed.stopped_at === null
  const [shown, setShown] = useState({ on: false, speaking: false })
  const [problem, setProblem] = useState<VoiceProblem>(null)
  const latest = useRef(p)
  useEffect(() => {
    latest.current = p
  })
  const hf = useRef<HandsFree | null>(null)
  const seen = useRef(new Set<string>())
  // Who voice mode talks with: the tab it was switched on in, until it is switched off (a click on another screen only
  // changes the tab shown). Reading and sending both use it.
  const [locked, setLocked] = useState<string | null>(null)
  const partner = voicePartner(locked, p.tab)
  const partnerNow = useRef(partner)
  useEffect(() => {
    partnerNow.current = partner
  })
  // What the page shows (voiceLook.ts): the ring and the slim bar.
  const [look, dispatch] = useReducer(nextLook, LOOK_OFF)
  const wait = useRef<ReturnType<typeof setTimeout> | null>(null)
  const reading = useRef(false)
  const endWait = () => {
    if (wait.current) clearTimeout(wait.current)
    wait.current = null
  }

  function controller(): HandsFree {
    if (!hf.current) {
      const c: HandsFree = new HandsFree({
        lang: code ?? 'en-GB',
        makeRecognition: () => new (recognitionClass()!)(),
        speaker: makeSpeaker(() => latest.current.feed.members.map((m) => m.label)),
        heard: (t) => {
          latest.current.setText(t)
          endWait()
          dispatch({ type: 'heard', words: t })
        },
        // What is in the box is sent: a box sent or cleared by hand sends nothing.
        send: async () => {
          const words = latest.current.text.trim()
          if (!words) return true
          const sent = await latest.current.send(words, partnerNow.current)
          if (sent) {
            dispatch({ type: 'sent', words })
            endWait()
            wait.current = setTimeout(() => dispatch({ type: 'rest' }), WAIT_MS)
          }
          return sent
        },
        failed: setProblem,
        changed: () => {
          setShown({ on: c.on, speaking: c.speaking })
          if (!c.on) {
            setLocked(null)
            endWait()
            reading.current = false
            return dispatch({ type: 'stop' })
          }
          dispatch({ type: 'start' })
          const r = c.reading
          if (r) {
            endWait()
            reading.current = true
            dispatch({ type: 'speak', member: r.member, words: r.text })
          } else if (reading.current) {
            reading.current = false
            dispatch({ type: 'spoke' })
          }
        },
      })
      hf.current = c
    }
    return hf.current
  }

  function toggle() {
    const c = controller()
    if (c.on) return c.stop()
    setProblem(null)
    seen.current = new Set(latest.current.feed.messages.map((m) => m.id)) // R2: never the backlog
    partnerNow.current = latest.current.tab
    setLocked(latest.current.tab)
    c.start()
  }

  // R2: the new replies in the tab the person talks in.
  useEffect(() => {
    const c = hf.current
    if (!c?.on) return
    for (const m of newToRead(p.feed.messages, seen.current, partner, p.feed.members)) c.say(speakable(m.text), m.from)
  }, [p.feed.messages, p.feed.members, partner])

  // The box was sent or cleared by hand.
  useEffect(() => {
    if (p.text !== '') return
    hf.current?.clear()
    dispatch({ type: 'cleared' })
  }, [p.text])

  useEffect(() => {
    if (!offered) hf.current?.stop()
  }, [offered])
  useEffect(
    () => () => {
      hf.current?.stop()
      endWait()
    },
    [],
  )
  const bargeIn = useCallback(() => hf.current?.bargeIn(), [])
  const toggleNow = useRef(toggle)
  useEffect(() => {
    toggleNow.current = toggle
  })
  const stableToggle = useCallback(() => toggleNow.current(), [])

  return {
    offered,
    on: shown.on,
    speaking: shown.speaking,
    problem,
    look,
    partner,
    toggle: stableToggle,
    bargeIn,
  }
}
