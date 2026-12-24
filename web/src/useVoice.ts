// The microphone of the chat's message box. It uses the browser's own speech recognition (Chrome and Edge send the
// voice to their makers' servers and get text back). A browser without it (Firefox) gets no button.
import { useEffect, useRef, useState } from 'react'
import { lang } from './i18n'
import { voiceLang, voiceProblem, type VoiceProblem } from './voice'

type Recognition = {
  lang: string
  continuous: boolean
  interimResults: boolean
  onresult: ((e: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void) | null
  onerror: ((e: { error: string }) => void) | null
  onend: (() => void) | null
  start(): void
  stop(): void
  abort(): void
}

function recognitionClass(): (new () => Recognition) | null {
  const w = window as unknown as { SpeechRecognition?: new () => Recognition; webkitSpeechRecognition?: new () => Recognition }
  return w.SpeechRecognition ?? w.webkitSpeechRecognition ?? null
}

/** `onSpoken` gets everything heard since `start`, again each time more is heard. */
export function useVoice(onSpoken: (spoken: string) => void) {
  const [on, setOn] = useState(false)
  const [problem, setProblem] = useState<VoiceProblem>(null)
  // The browser said it cannot hear this language: the button goes away.
  const [refused, setRefused] = useState(false)
  const rec = useRef<Recognition | null>(null)
  const heard = useRef(onSpoken)
  useEffect(() => {
    heard.current = onSpoken
  })
  const code = voiceLang(lang, navigator.language)
  const can = !!code && !!recognitionClass() && !refused

  function start() {
    const Rec = recognitionClass()
    if (!Rec || !code || rec.current) return
    const r = new Rec()
    r.lang = code
    // Android Chrome repeats the words in its results when it keeps listening, so there it hears one sentence a press.
    r.continuous = !/Android/i.test(navigator.userAgent)
    r.interimResults = true
    r.onresult = (e) => {
      let all = ''
      for (let i = 0; i < e.results.length; i++) all += e.results[i][0].transcript
      heard.current(all)
    }
    r.onerror = (e) => {
      if (e.error === 'language-not-supported') setRefused(true)
      else setProblem(voiceProblem(e.error))
    }
    r.onend = () => {
      if (rec.current === r) rec.current = null
      setOn(false)
    }
    setProblem(null)
    try {
      r.start()
      rec.current = r
      setOn(true)
    } catch {
      setProblem('failed')
    }
  }

  /** Stops listening. The words still on their way are kept. */
  function stop() {
    rec.current?.stop()
  }

  /** Stops listening now and drops the words still on their way: the box has been sent, cleared or typed in. */
  function drop() {
    const r = rec.current
    setProblem(null)
    if (!r) return
    rec.current = null
    r.onresult = null
    r.onerror = null
    r.onend = null
    r.abort()
    setOn(false)
  }

  useEffect(() => drop, []) // eslint-disable-line react-hooks/exhaustive-deps -- drop only reads the ref

  return { can, on, problem, start, stop, drop }
}
