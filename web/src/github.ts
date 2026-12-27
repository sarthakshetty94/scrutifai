// GitHub repositories plugged into a team's computers (the open edition: api/github.py, api/routes/github.py). The
// owner saves one GitHub access token on the Account page, names up to 5 repositories in the Start a team form, and
// the team page lists them. What the pages say and send. No React or DOM import, so `node --test` can drive it. The
// texts are English keys: the pages show them through t().

export interface Line {
  key: string
  vars?: Record<string, string | number>
}

/** GET /account/github. The token itself never comes back. */
export interface GitHubState {
  connected: boolean
  login: string | null
  problem: boolean // a token is saved, but this install can no longer read it
}

export const REPOS_MAX = 5 // as the server's api.github.REPOS_MAX
export const TOKEN_MAX = 255
/** Where a fine-grained token is made. */
export const TOKEN_PAGE = 'https://github.com/settings/personal-access-tokens/new'

// The Account page's box.
export const INTRO = 'Paste a GitHub access token here once. When you start a team you name the repositories, and every computer of the team gets a copy and can push its own branches.'
export const CONNECTED = 'Connected as {login}'
export const TOKEN_LABEL = 'GitHub access token'
export const SAVE = 'Save token'
export const SAVING = 'Asking GitHub…'
export const REMOVE = 'Remove token'
export const REMOVING = 'Removing…'
export const REMOVED = 'The token was removed. Computers that are running stop using it.'
export const HOW = 'How to make a token'
export const STEP_OPEN = 'On GitHub, open Settings, then Developer settings, then Personal access tokens, then Fine-grained tokens. Press Generate new token.'
export const OPEN_PAGE = 'Open that page on GitHub'
export const STEP_REPOS = 'Under Repository access, choose Only select repositories and pick the ones your teams will work on.'
export const STEP_PERMISSIONS = 'Under Repository permissions, set Contents to Read and write. Metadata is set to Read-only by itself.'
export const STEP_PASTE = 'Press Generate token, copy the token and paste it here.'
export const HONEST = 'The token is kept on this PC, encrypted. While a team works, its computers hold the token, so the AI agents on them can read it. Give it only the repositories your teams work on, and only the Contents permission.'
export const NO_TOKEN = 'Without a token a team can still copy public repositories. It cannot push.'
export const UNREADABLE = 'The saved token can no longer be read. Paste it again.'

// Why a token was not saved (PUT /account/github), by the server's answer.
export const NOT_A_TOKEN = 'That is not a GitHub token. Copy the whole token from GitHub: it has only letters, numbers and _ in it.'
export const SAID_NO = 'GitHub did not accept this token. Check that you copied all of it and that it has not run out. Nothing was saved.'
export const AWAY = 'GitHub could not be reached. Nothing was saved. Try again in a minute.'
export const NO_SECRET = 'This install has no secret of its own, so it cannot keep a token safely. Set SCRUTIFAI_LOCAL_TOKEN and start ScrutifAI again.'
export const SAVE_FAILED = 'Could not save the token. Try again.'
export const REMOVE_FAILED = 'Could not remove the token. Try again.'
export const LOAD_FAILED = 'Could not read the GitHub set-up. Load the page again.'

// The Start a team form's field, and the team page.
export const REPOS_LABEL = 'GitHub repositories (optional)'
export const REPOS_HINT = 'owner/name, one on each line'
export const REPOS_HELP = 'Every computer of the team gets a copy in /home/agent/repos. Up to {n}.'
export const REPOS_NEED_TOKEN = 'For a private repository, and to push, save a GitHub token on the Account page first.'
export const REPOS_AS = 'With the GitHub token of {login}.'
export const BAD_REPO = '"{name}" is not a GitHub repository. Write it as owner/name, for example octocat/hello-world.'
export const TOO_MANY = 'A team can have at most {n} repositories.'
export const SAME_NAME = '{a} and {b} have the same name, so their folders on a computer would be the same. Name only one of them.'
export const REPOS_NOT_SET = 'The team has started, but its repositories could not be added. Tell the Lead their names in the chat.'
export const OPEN_TEAM = 'Open the team'
export const REPOS_LINE = 'Repositories: {names}'
export const REPO_LINE = 'Repository: {names}'

/** Every string this adds, so a test can see that each language has them. */
export const GITHUB_STRINGS = [
  INTRO, CONNECTED, TOKEN_LABEL, SAVE, SAVING, REMOVE, REMOVING, REMOVED, HOW, STEP_OPEN, OPEN_PAGE, STEP_REPOS,
  STEP_PERMISSIONS, STEP_PASTE, HONEST, NO_TOKEN, UNREADABLE, NOT_A_TOKEN, SAID_NO, AWAY, NO_SECRET, SAVE_FAILED,
  REMOVE_FAILED, LOAD_FAILED, REPOS_LABEL, REPOS_HINT, REPOS_HELP, REPOS_NEED_TOKEN, REPOS_AS, BAD_REPO, TOO_MANY,
  SAME_NAME, REPOS_NOT_SET, OPEN_TEAM, REPOS_LINE, REPO_LINE,
] as const

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null

/** The server's answer as the box shows it. Anything else reads as not connected. */
export function stateOf(raw: unknown): GitHubState {
  if (!isObj(raw)) return { connected: false, login: null, problem: false }
  const login = typeof raw.login === 'string' && raw.login ? raw.login : null
  return { connected: raw.connected === true && !!login, login, problem: typeof raw.problem === 'string' && !!raw.problem }
}

/** What was pasted without the spaces around it, or null when it cannot be a GitHub token: the server says the same
 *  (api.github.clean_token), and this way a wrong paste is not sent anywhere. */
export function cleanToken(raw: string): string | null {
  const token = raw.trim()
  return new RegExp(`^[A-Za-z0-9_]{1,${TOKEN_MAX}}$`).test(token) ? token : null
}

/** Why saving failed, from the status of the server's answer. The server's own words are not shown: these are the
 *  same sentences, kept here so every language has them. */
export function saveError(status: number | undefined): string {
  if (status === 422) return SAID_NO
  if (status === 502) return AWAY
  if (status === 503) return NO_SECRET
  return SAVE_FAILED
}

// GitHub's own rules, as the server's (api.github.clean_repo). An account name: letters, numbers and single hyphens,
// not at an end, at most 39. A repository name: letters, numbers, dot, hyphen and underscore, at most 100, not only
// dots, not ending in .git.
const OWNER = /^[A-Za-z0-9](?:-?[A-Za-z0-9]){0,38}$/
const NAME = /^[A-Za-z0-9._-]{1,100}$/
const ADDRESS = /^(?:https:\/\/)?(?:www\.)?github\.com\//i

/** One repository as it is kept: `owner/name`. A full https://github.com/owner/name address (with or without .git
 *  or a last slash) is taken as that. Null for anything else. */
export function cleanRepo(raw: string): string | null {
  let text = raw.trim()
  const address = ADDRESS.exec(text)
  if (address) {
    text = text.slice(address[0].length)
    if (text.endsWith('/')) text = text.slice(0, -1)
  }
  if (text.endsWith('.git')) text = text.slice(0, -4)
  const slash = text.indexOf('/')
  if (slash < 0) return null
  const owner = text.slice(0, slash)
  const name = text.slice(slash + 1)
  if (!OWNER.test(owner) || owner.length > 39) return null
  if (!NAME.test(name) || /^\.+$/.test(name) || name.toLowerCase().endsWith('.git')) return null
  return `${owner}/${name}`
}

/** What the user typed in the Repositories field (one on each line; commas and spaces part them too) as the list
 *  the server takes, or the first thing wrong with it. Each repository once: GitHub reads names without case. */
export function readRepos(typed: string): { repos: string[]; error: Line | null } {
  const repos: string[] = []
  for (const part of typed.split(/[\s,]+/).filter(Boolean)) {
    const repo = cleanRepo(part)
    if (!repo) return { repos: [], error: { key: BAD_REPO, vars: { name: part.slice(0, 60) } } }
    if (!repos.some((r) => r.toLowerCase() === repo.toLowerCase())) repos.push(repo)
  }
  if (repos.length > REPOS_MAX) return { repos: [], error: { key: TOO_MANY, vars: { n: REPOS_MAX } } }
  const folders = new Map<string, string>()
  for (const repo of repos) {
    const folder = repo.split('/')[1].toLowerCase()
    const first = folders.get(folder)
    if (first) return { repos: [], error: { key: SAME_NAME, vars: { a: first, b: repo } } }
    folders.set(folder, repo)
  }
  return { repos, error: null }
}

/** A feed's `repos` as a list of names: an older server sends none. */
export function reposOf(raw: unknown): string[] {
  return Array.isArray(raw) ? raw.filter((r): r is string => typeof r === 'string' && !!r) : []
}

/** The team page's line: "Repositories: octocat/hello-world, acme/site". Nothing for a team with none. */
export function reposLine(raw: unknown): Line | null {
  const repos = reposOf(raw)
  if (!repos.length) return null
  return { key: repos.length === 1 ? REPO_LINE : REPOS_LINE, vars: { names: repos.join(', ') } }
}
