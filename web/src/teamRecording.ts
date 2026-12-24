// A team computer's screen recording on the team page (components/team/Recordings.tsx). Each computer uploads one video
// when it stops, and GET /teams/{id} says which member has one (`recording`). No i18n or React import, so node --test
// can load this file. Callers translate the strings with t().
import type { LinkRequest, TeamMember } from './team.ts'

// Every string the recordings show, for the locale test (they are part of TEAM_STRINGS).
export const RECORDING_STRINGS = [
  'Screen recordings',
  'Watch what each computer did on its screen.',
  'Watch recording',
  'Hide recording',
  'Screen recording of {name}',
  'No screen recording was saved for this computer.',
  'Download the recording',
  'Could not load the recording.',
  'Try again',
  'This recording cannot be played here. Download it to watch it.',
] as const

// live: the computer is on, the page shows its screen. saving: it is stopping, the video is not in yet.
// ready: stopped, with a recording to play. none: stopped with no recording (it never started, or the video is gone).
export type RecordingState = 'live' | 'saving' | 'ready' | 'none'

const ON = ['queued', 'starting', 'running', 'user_control', 'credit_hold', 'saving']

export function recordingState(m: TeamMember): RecordingState {
  if (m.saving || m.status === 'finishing') return 'saving'
  if (ON.includes(m.status)) return 'live'
  return m.recording ? 'ready' : 'none'
}

// POST /teams/{id}/links: a signed link the player and the download both use.
export function recordingRequest(label: string): LinkRequest {
  return { kind: 'recording', label }
}

// The same link, sent as a file named after the team and the member.
export function downloadLink(url: string): string {
  return `${url}${url.includes('?') ? '&' : '?'}download=1`
}
