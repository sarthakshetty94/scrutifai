import { useCallback, useState } from 'react'
import addon from '../addon'
import { t } from '../i18n'
import { openAuth } from '../signin'
import { DEV_AUTH } from '../api'
import { CopyBlock } from '../components/product/Frame'
import { ConnectBox, TeamsBox } from '../components/o1/HomeBoxes'
import { StartTeam } from '../components/o1/StartTeam'
import { ProgramsCard } from '../components/o1/ProgramsCard'
import { OPEN_EDITION } from '../addon/open.ts'
import { oneCommand, openOnThisPc } from '../connect.ts'
import { NEW_LINK_COMMAND, SIGN_IN_FROM_ICON, signInPage } from '../localSession.ts'
import { FIRST_STEPS, showFirstSteps } from '../localAgents.ts'

// `/`. Signed out: one sentence, the one command, Sign in. Signed in (o1/app-home.html): Connect your agent on the
// left, the add-on's box (addon.HomeAside) and Your teams on the right (components/o1/HomeBoxes.tsx).
// The open edition with no agent ready yet starts with two numbered steps: pick your AI (on the Connect page), then
// say what you want done (the Start a team box). With an agent ready the steps are gone.
// Once this PC has answered the Start a team box, the open edition may show one small card about the programs on the
// computers (components/o1/ProgramsCard.tsx).
// Signed out in the open edition on the user's own PC: the way back in (the icon, or `npx scrutifai open`), and no
// Sign in button where there is no sign-in page. An install shows LocalGate's page instead: this is the prototype's.

export function when(iso: string): string {
  return new Date(iso).toLocaleString(undefined, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })
}

export default function Home({ signedIn }: { signedIn: boolean }) {
  const Aside = addon.HomeAside
  const [ready, setReady] = useState<number | null>(null) // the agents ready on this PC, once Start a team knows
  const [pcAnswers, setPcAnswers] = useState(false) // the page is open on the PC that runs ScrutifAI, and it answered Start a team
  const onAgents = useCallback((n: number, answered: boolean) => {
    setReady(n)
    setPcAnswers(answered && openOnThisPc(OPEN_EDITION, location.origin))
  }, [])
  const first = showFirstSteps(OPEN_EDITION, ready)
  const thisPc = openOnThisPc(OPEN_EDITION, location.origin)
  if (!signedIn) {
    return (
      <section className="pr-hero">
        <h1>{t('Give your AI agent its own computers. Watch them work.')}</h1>
        {thisPc ? (
          <>
            <p className="pr-lead">{t(SIGN_IN_FROM_ICON)}</p>
            <CopyBlock text={NEW_LINK_COMMAND} oneLine />
          </>
        ) : (
          <CopyBlock text={oneCommand(OPEN_EDITION)} label={t('The one command')} oneLine />
        )}
        <div className="pr-hero-actions">
          {signInPage(thisPc, DEV_AUTH) && (
            <button type="button" className="primary" data-track="Home sign in" onClick={() => openAuth('/sign-in', '/')}>
              {t('Sign in')}
            </button>
          )}
          <a href="/connect">{t('Other ways to connect')}</a>
        </div>
      </section>
    )
  }
  return (
    <>
      <h1 className="o1-app-title">{t('Home')}</h1>
      <div className="o1-app-grid">
        <div className="o1-stack">
          {first && (
            <section className="o1-box o1-first">
              <h2 className="o1-box-title">{t(FIRST_STEPS.pick)}</h2>
              <p className="o1-small">{t('Your team works with the AI you pick. ScrutifAI sets it up on this PC.')}</p>
              <a className="o1-btn o1-btn-primary" href="/connect#agents">
                {t('Pick your AI')}
              </a>
            </section>
          )}
          {first && <h2 className="o1-box-title o1-step">{t(FIRST_STEPS.say)}</h2>}
          {OPEN_EDITION && <StartTeam onAgents={onAgents} />}
          {OPEN_EDITION && <ProgramsCard ask={pcAnswers} />}
          <ConnectBox />
        </div>
        <div className="o1-stack">
          {Aside && <Aside />}
          <TeamsBox />
        </div>
      </div>
    </>
  )
}

export function lastUsed(iso: string | null): string {
  return iso ? t('Last used {date}', { date: when(iso) }) : t('Not used yet')
}
