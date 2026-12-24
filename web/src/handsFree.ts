// Hands-free voice chat on the team page (docs/superpowers/specs/2026-12-20-voice-chat-design.md): the browser listens,
// a pause of 1.5 s sends what was said, and the replies are read aloud by a Speaker. No i18n or React import, so
// node --test can load this file.
import { OWNER, isSystem, type TeamMember, type TeamMessage } from './team.ts'
import { groupOf, inChannel } from './teamTree.ts'
import { joinSpoken, voiceProblem, type VoiceProblem } from './voice.ts'
import type { Speaker } from './speaker.ts'

export const SILENCE_MS = 1500

export interface RecognitionLike {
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

/** Hands-free is English only: offered when the recognition language (voiceLang) is a kind of English. */
export function handsFreeOffered(recognitionLang: string | null, hasRecognition: boolean): boolean {
  return hasRecognition && !!recognitionLang && /^en(-|$)/i.test(recognitionLang)
}

// ---- R2: which replies are read aloud ----

// The member that leads a channel: the Lead in #team, L1 in #L1.
function channelLeader(channel: string): string {
  return channel === '#team' ? 'Lead' : channel.slice(1)
}

/** Whether `m` is read aloud to someone talking in `tab`. A computer's tab: its messages to the owner. A channel: its
 * leader's posts that @mention no teammate, and messages to the owner from any computer in the channel (agents answer
 * the owner's channel post with send_message, which lands in their own tab). Never the owner's own, system lines, or
 * messages between teammates. */
export function readAloud(m: TeamMessage, tab: string, members: TeamMember[]): boolean {
  if (m.from === OWNER || isSystem(m) || !m.text.trim()) return false
  if (!tab.startsWith('#')) return m.from === tab && m.to === OWNER
  if (m.to === tab) return m.from === channelLeader(tab) && (m.mentions ?? []).length === 0
  if (m.to !== OWNER) return false
  const from = members.find((x) => x.label === m.from)
  // A flat team has #team only; a member missing from the list is matched by its label.
  return from ? inChannel(from, tab) : tab === '#team' ? groupOf(m.from) === null : groupOf(m.from) === tab.slice(1)
}

/** Who voice mode talks with: whoever it was switched on with (`locked`), never the tab that happens to be shown (a
 * click on another computer changes the tab, not the conversation). Off (null): the shown tab. */
export function voicePartner(locked: string | null, tab: string): string {
  return locked ?? tab
}

/** The messages to read now: the ones not in `seen` that pass readAloud. Every message is then marked seen, so the
 * backlog (seen when hands-free was switched on) and other tabs' messages are never read later. */
export function newToRead(messages: TeamMessage[], seen: Set<string>, tab: string, members: TeamMember[]): TeamMessage[] {
  const out: TeamMessage[] = []
  for (const m of messages) {
    if (seen.has(m.id)) continue
    seen.add(m.id)
    if (readAloud(m, tab, members)) out.push(m)
  }
  return out
}

// ---- the listening and speaking loop ----

export interface HandsFreeOptions {
  lang: string
  makeRecognition: () => RecognitionLike
  speaker: Speaker
  /** Everything heard since the last send, each time more is heard ('' after a send). */
  heard: (text: string) => void
  /** Sends the words. Resolves false when nothing could be sent: the words are kept. */
  send: (text: string) => Promise<boolean>
  /** Hands-free switched itself off after a recognition error. */
  failed?: (problem: VoiceProblem) => void
  /** Something changed that the page shows (on, speaking). */
  changed?: () => void
  silenceMs?: number
}

export class HandsFree {
  on = false
  private o: HandsFreeOptions
  private rec: RecognitionLike | null = null
  private before = '' // words heard before the browser restarted recognition
  private text = '' // every word heard since the last send
  private timer: ReturnType<typeof setTimeout> | null = null
  private sending = false
  private talking = false // a reply is being read (R1: no listening meanwhile)
  private queue: { text: string; member: string }[] = []
  private now: { text: string; member: string } | null = null // the reply being read

  constructor(o: HandsFreeOptions) {
    this.o = o
  }

  get speaking(): boolean {
    return this.talking
  }

  /** The reply being read aloud and whose voice reads it, for the page to show (null when no voice plays). */
  get reading(): { text: string; member: string } | null {
    return this.talking ? this.now : null
  }

  /** Switches hands-free on and starts listening. */
  start(): void {
    if (this.on) return
    this.on = true
    this.before = ''
    this.text = ''
    this.listen()
    this.o.changed?.()
  }

  /** Switches hands-free off: no listening, no voice, nothing queued. The words in the box stay. */
  stop(): void {
    if (!this.on) return
    this.on = false
    this.clearTimer()
    this.queue = []
    this.mute()
    if (this.talking) this.o.speaker.stop()
    this.talking = false
    this.o.changed?.()
  }

  /** R3: the person tapped the mic. The voice stops, the queued replies are dropped, listening resumes. (Speaking over
   * the voice cannot stop it: R1 keeps the microphone off while a voice plays.) */
  bargeIn(): void {
    this.queue = []
    if (this.talking) this.o.speaker.stop() // say()'s wait ends and starts listening again
    else if (this.on) this.listen()
  }

  /** Words in the box were sent or cleared by hand: forget them, and the words still on their way. */
  clear(): void {
    if (!this.text && !this.before) return
    this.clearTimer()
    this.before = ''
    this.text = ''
    if (this.rec) {
      this.mute()
      this.listen()
    }
  }

  /** A reply to read aloud. It waits while the person has unsent words or another reply is read. */
  say(text: string, member: string): void {
    if (!this.on || !text.trim()) return
    this.queue.push({ text, member })
    void this.pump()
  }

  private async pump(): Promise<void> {
    if (!this.on || this.talking || this.sending || this.text.trim() || this.queue.length === 0) return
    const next = this.queue.shift()!
    this.now = next
    this.talking = true
    this.mute() // R1: the microphone must not hear the voice
    this.o.changed?.()
    try {
      await this.o.speaker.speak(next.text, next.member)
    } catch {
      /* a voice that fails is skipped */
    }
    this.talking = false
    this.now = null
    this.o.changed?.()
    if (!this.on) return
    if (this.queue.length > 0) void this.pump()
    else this.listen()
  }

  private listen(): void {
    if (!this.on || this.rec || this.talking || this.sending) return
    let r: RecognitionLike
    try {
      r = this.o.makeRecognition()
    } catch {
      return this.fail('failed')
    }
    r.lang = this.o.lang
    r.continuous = true
    r.interimResults = true
    r.onresult = (e) => {
      if (this.rec !== r) return
      let all = ''
      for (let i = 0; i < e.results.length; i++) all += e.results[i][0].transcript
      this.text = joinSpoken(this.before, all)
      this.o.heard(this.text)
      this.restartTimer()
    }
    r.onerror = (e) => {
      if (this.rec !== r) return
      if (e.error === 'language-not-supported') return this.fail('failed')
      const p = voiceProblem(e.error)
      if (p) this.fail(p)
    }
    r.onend = () => {
      if (this.rec !== r) return
      this.rec = null
      this.before = this.text // Chrome ends listening by itself now and then: keep what was heard and go on
      this.listen()
    }
    try {
      r.start()
      this.rec = r
    } catch {
      this.fail('failed')
    }
  }

  // Stops listening now and drops the words still on their way.
  private mute(): void {
    const r = this.rec
    if (!r) return
    this.rec = null
    r.onresult = null
    r.onerror = null
    r.onend = null
    r.abort()
  }

  private fail(problem: VoiceProblem): void {
    this.stop()
    this.o.failed?.(problem)
  }

  private clearTimer(): void {
    if (this.timer) clearTimeout(this.timer)
    this.timer = null
  }

  private restartTimer(): void {
    this.clearTimer()
    this.timer = setTimeout(() => void this.quiet(), this.o.silenceMs ?? SILENCE_MS)
  }

  // The person has been quiet long enough: send what they said.
  private async quiet(): Promise<void> {
    this.timer = null
    const words = this.text.trim()
    if (!this.on || this.sending || !words) return
    this.sending = true
    this.mute()
    let sent = false
    try {
      sent = await this.o.send(words)
    } catch {
      sent = false
    }
    this.sending = false
    if (!this.on) return
    if (sent) this.clear()
    else this.before = this.text // kept in the box; the next pause tries again
    if (this.queue.length > 0 && sent) void this.pump()
    else this.listen()
  }
}
