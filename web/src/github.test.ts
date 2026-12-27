import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import {
  AWAY, BAD_REPO, GITHUB_STRINGS, HONEST, NOT_A_TOKEN, NO_SECRET, REPOS_MAX, SAID_NO, SAME_NAME, SAVE_FAILED, STEP_OPEN,
  STEP_PERMISSIONS, STEP_REPOS, TOKEN_PAGE, TOO_MANY, cleanRepo, cleanToken, readRepos, reposLine, reposOf, saveError,
  stateOf,
} from './github.ts'

// GitHub repositories plugged into a team's computers (the open edition): the Account page's token box, the Start a
// team form's Repositories field and the team page's line. The token in these tests is made up.
const read = (f: string) => readFileSync(new URL(f, import.meta.url), 'utf8').replace(/\r\n/g, '\n')
const TOKEN = 'github_pat_' + 'A1b2C3d4E5'.repeat(4)

test('a repository is owner/name in GitHub\'s own characters', () => {
  assert.equal(cleanRepo('octocat/hello-world'), 'octocat/hello-world')
  assert.equal(cleanRepo('  Acme-Inc/site.web_2  '), 'Acme-Inc/site.web_2')
  assert.equal(cleanRepo('acme/.github'), 'acme/.github')
  assert.equal(cleanRepo('a/b'), 'a/b')
  assert.equal(cleanRepo('a'.repeat(39) + '/' + 'n'.repeat(100)), 'a'.repeat(39) + '/' + 'n'.repeat(100))
})

test('a full GitHub address is kept as owner/name', () => {
  for (const typed of [
    'https://github.com/octocat/hello-world', 'https://github.com/octocat/hello-world.git',
    'https://github.com/octocat/hello-world/', 'github.com/octocat/hello-world', 'octocat/hello-world.git',
    'https://www.github.com/octocat/hello-world', 'HTTPS://GitHub.com/octocat/hello-world',
  ]) assert.equal(cleanRepo(typed), 'octocat/hello-world', typed)
})

// The same list as the server's test (tests/api/test_github.py BAD_REPOS).
const BAD = [
  '', '   ', 'octocat', 'octocat/', '/hello', 'octocat/hello/world', 'octocat//hello', 'octocat/.', 'octocat/..',
  'octocat/...', '../..', './x', 'octocat/.git', 'octocat/x.git.git', '-octocat/x', 'octocat-/x', 'octo--cat/x',
  'a'.repeat(40) + '/x', 'octocat/' + 'n'.repeat(101), 'octo cat/x', 'octocat/he llo', 'octocat/hello\nworld', 'octocat/x;rm -rf ~',
  'octocat/$(id)', 'octocat/`id`', 'octocat/x\'y', 'octocat/x"y', 'octocat/x?y=1', 'octocat/x#frag', 'octocat/x@y',
  'octo.cat/x', 'octo_cat/x', 'octocat\\x', 'öcto/x', 'octocat/héllo', 'ｏctocat/x',
  'https://gitlab.com/octocat/hello', 'https://github.com.evil.example/octocat/hello',
  'https://evil.example/github.com/octocat/hello', 'https://github.com@evil.example/octocat/hello',
  'https://user:pass@github.com/octocat/hello', 'http://github.com/octocat/hello',
  'https://github.com/octocat/hello/tree/main', 'https://github.com/octocat/hello?tab=readme',
  'git@github.com:octocat/hello.git', 'ssh://git@github.com/octocat/hello', 'file:///etc/passwd',
  'https://github.com/octocat', 'https://github.com//hello',
]

test('anything else is no repository: another site, a path, an option, a shell sign', () => {
  for (const bad of BAD) assert.equal(cleanRepo(bad), null, JSON.stringify(bad))
  assert.equal(cleanRepo('a-b-c-d-e-f-g-h-i-j-k-l-m-n-o-p-q-r-s-t-u/x'), null) // 41 characters with the hyphens
})

test('the field is read one name on each line, and commas and spaces part names too', () => {
  assert.deepEqual(readRepos(''), { repos: [], error: null })
  assert.deepEqual(readRepos('  \n '), { repos: [], error: null })
  assert.deepEqual(readRepos('octocat/hello-world\nhttps://github.com/acme/site.git\n'), { repos: ['octocat/hello-world', 'acme/site'], error: null })
  assert.deepEqual(readRepos('a/one, a/two  a/three\r\na/four').repos, ['a/one', 'a/two', 'a/three', 'a/four'])
  // each one once: GitHub reads names without case
  assert.deepEqual(readRepos('Octocat/Hello\noctocat/hello').repos, ['Octocat/Hello'])
})

test('a wrong name, too many and two with the same folder are said in plain words, and nothing is sent', () => {
  assert.deepEqual(readRepos('octocat/hello\nnot a repo'), { repos: [], error: { key: BAD_REPO, vars: { name: 'not' } } })
  assert.deepEqual(readRepos('https://gitlab.com/a/b').error, { key: BAD_REPO, vars: { name: 'https://gitlab.com/a/b' } })
  assert.equal(String(readRepos('a/' + 'x'.repeat(200)).error?.vars?.name).length, 60) // a long paste is cut in the line
  assert.equal(REPOS_MAX, 5)
  assert.equal(readRepos('a/1 a/2 a/3 a/4 a/5').error, null)
  assert.deepEqual(readRepos('a/1 a/2 a/3 a/4 a/5 a/6'), { repos: [], error: { key: TOO_MANY, vars: { n: 5 } } })
  assert.deepEqual(readRepos('acme/site\nother/Site'), { repos: [], error: { key: SAME_NAME, vars: { a: 'acme/site', b: 'other/Site' } } })
})

test('a paste that cannot be a token is not sent anywhere', () => {
  assert.equal(cleanToken(`  ${TOKEN}\n`), TOKEN)
  assert.equal(cleanToken('ghp_' + 'a'.repeat(36)), 'ghp_' + 'a'.repeat(36))
  for (const bad of ['', '   ', 'two words', 'tok-en', 'tok\nen', 'tok@github.com', 'https://github.com', 'a'.repeat(256), 'tökèn']) {
    assert.equal(cleanToken(bad), null, JSON.stringify(bad))
  }
})

test('why a token was not saved is said by the kind of answer, in the server\'s own sentences', () => {
  assert.equal(saveError(422), SAID_NO)
  assert.equal(saveError(502), AWAY)
  assert.equal(saveError(503), NO_SECRET)
  for (const other of [undefined, 0, 401, 404, 500]) assert.equal(saveError(other), SAVE_FAILED)
  const server = read('../../api/github.py')
  for (const same of [NOT_A_TOKEN, SAID_NO, AWAY]) assert.ok(server.includes(`"${same}"`), same)
  assert.match(server, /\nREPOS_MAX = 5 /)
})

test('the state shows who is connected and never needs a token', () => {
  assert.deepEqual(stateOf({ connected: true, login: 'octo-owner', saved_at: '2026-12-27T12:00:00+00:00', problem: null }), { connected: true, login: 'octo-owner', problem: false })
  assert.deepEqual(stateOf({ connected: false, login: null, saved_at: null, problem: null }), { connected: false, login: null, problem: false })
  assert.deepEqual(stateOf({ connected: false, login: null, saved_at: null, problem: 'The saved token can no longer be read' }), { connected: false, login: null, problem: true })
  for (const odd of [null, undefined, 'x', 3, [], { connected: true }, { connected: 'yes', login: 'a' }]) assert.equal(stateOf(odd).connected, false)
})

test('the team page names the repositories in one line, and a team with none shows nothing', () => {
  assert.deepEqual(reposLine(['octocat/hello-world', 'acme/site']), { key: 'Repositories: {names}', vars: { names: 'octocat/hello-world, acme/site' } })
  assert.deepEqual(reposLine(['acme/site']), { key: 'Repository: {names}', vars: { names: 'acme/site' } })
  for (const none of [undefined, null, [], 'acme/site', [3, null, '']]) assert.equal(reposLine(none), null)
  assert.deepEqual(reposOf(['a/b', 7, '', 'c/d']), ['a/b', 'c/d'])
  const view = read('./pages/TeamView.tsx')
  assert.match(view, /const repos = reposLine\(feed\.repos\)/)
  assert.match(view, /\{repos && \(\s*<span className="team-repos" title=\{t\(repos\.key, repos\.vars\)\}>\s*\{t\(repos\.key, repos\.vars\)\}/)
  assert.match(read('./team.ts'), /\n {2}repos\?: string\[\]/)
  // a long list is cut with dots and never pushes the bar's buttons out
  assert.match(read('./team.css'), /\n\.team-repos \{[^}]*text-overflow: ellipsis;[^}]*min-width: 0;[^}]*\}/)
})

test('the Account page has the GitHub box in the open edition only', () => {
  const page = read('./pages/Account.tsx')
  assert.match(page, /\{OPEN_EDITION && <GitHubBox \/>\}/)
  assert.match(page, /import \{ OPEN_EDITION \} from '\.\.\/addon\/open\.ts'/)
  assert.equal(page.split('<GitHubBox').length - 1, 1)
})

test('the box takes the token in a hidden field, sends it once and keeps it nowhere', () => {
  const box = read('./components/o1/GitHubBox.tsx')
  assert.match(box, /<input\s+type="password"\s+value=\{token\}[^/]*autoComplete="new-password"/)
  assert.match(box, /api<unknown>\('PUT', '\/account\/github', \{ token: clean \}\)/)
  assert.match(box, /api<unknown>\('DELETE', '\/account\/github'\)/)
  assert.match(box, /api<unknown>\('GET', '\/account\/github'\)/)
  assert.match(box, /setToken\(''\)/) // the field is emptied once the token is saved
  assert.match(box, /if \(!clean\) return setLine\(\{ text: NOT_A_TOKEN, bad: true \}\)/) // a wrong paste is not sent
  assert.doesNotMatch(box, /localStorage|sessionStorage|console\.|document\.cookie/)
  assert.doesNotMatch(box, /e\.message|\.body/) // the server's own words about a failed save are not shown
  assert.match(box, /t\(CONNECTED, \{ login: state\.login \?\? '' \}\)/)
  assert.match(box, /className="pr-card"/) // the Account page's own card, as the box above it
})

test('the help says where to make the token, what it needs, to limit it, and that the computers can read it', () => {
  const box = read('./components/o1/GitHubBox.tsx')
  for (const shown of ['HONEST', 'STEP_OPEN', 'STEP_REPOS', 'STEP_PERMISSIONS', 'STEP_PASTE', 'NO_TOKEN']) assert.match(box, new RegExp(`\\{t\\(${shown}\\)\\}`), shown)
  assert.match(box, /<p>\{t\(HONEST\)\}<\/p>\n {6}\{state && !state\.connected && \(/) // shown with and without a token
  assert.match(box, /<a href=\{TOKEN_PAGE\} target="_blank" rel="noreferrer">/)
  assert.equal(TOKEN_PAGE, 'https://github.com/settings/personal-access-tokens/new')
  assert.match(STEP_OPEN, /Fine-grained tokens/)
  assert.match(STEP_REPOS, /Only select repositories/)
  assert.match(STEP_PERMISSIONS, /Contents to Read and write/)
  assert.match(STEP_PERMISSIONS, /Metadata/)
  assert.match(HONEST, /its computers hold the token, so the AI agents on them can read it/)
})

test('the Start a team form has the Repositories field for a team on this PC in the open edition', () => {
  const form = read('./components/o1/StartTeam.tsx')
  assert.match(form, /const withRepos = OPEN_EDITION && here && login !== undefined/)
  assert.match(form, /const typed = withRepos \? readRepos\(repoText\) : \{ repos: \[\], error: null \}/)
  assert.match(form, /\{withRepos && \(\s*<label>\s*\{t\(REPOS_LABEL\)\}/)
  assert.match(form, /if \(OPEN_EDITION\) \{\s*api<unknown>\('GET', '\/account\/github'\)/) // ScrutifAI's own servers are not asked
  assert.match(form, /disabled=\{busy \|\| !task\.trim\(\) \|\| !!tooBig \|\| !!typed\.error\}/) // a wrong name starts no team
  assert.match(form, /login \? t\(REPOS_AS, \{ login \}\) : t\(REPOS_NEED_TOKEN\)/)
})

test('the repositories are set on the team as soon as this PC has made it, before its page opens', () => {
  const form = read('./components/o1/StartTeam.tsx')
  const put = form.indexOf("await api('PUT', `/teams/${id}/repos`, { repos: typed.repos })")
  const open = form.indexOf('if (id) go(`/teams/${id}`)')
  assert.ok(put > 0 && open > put)
  assert.match(form, /if \(id && typed\.repos\.length\) \{/) // a team without repositories sends nothing more
  // the team runs even when that failed: the line says what is missing and its page is one press away
  assert.match(form, /setMade\(id\)\s*setLine\(t\(REPOS_NOT_SET\)\)/)
  assert.match(form, /<a href=\{`\/teams\/\$\{made\}`\}>\{t\(OPEN_TEAM\)\}<\/a>/)
  // the helper's own request is as it was: this PC's helper has no field for repositories
  assert.match(form, /askPc\(api, 'start_team', \{ \.\.\.payload \}/)
})

test('every new word is listed, and every language has it with its placeholders', () => {
  assert.equal(new Set(GITHUB_STRINGS).size, GITHUB_STRINGS.length)
  assert.equal(GITHUB_STRINGS.length, 36)
  const sources = ['./components/o1/GitHubBox.tsx', './components/o1/StartTeam.tsx', './github.ts'].map(read).join('\n')
  // no sentence is written in a page itself: each one is a key in github.ts
  for (const k of GITHUB_STRINGS) assert.ok(sources.includes(`'${k.replace(/'/g, '\\\'')}'`), k)
  for (const lang of ['ar-PS', 'ar-SD', 'so', 'tr', 'ur']) {
    const dict = JSON.parse(read(`./locales/${lang}.json`)) as Record<string, string>
    for (const k of GITHUB_STRINGS) {
      assert.ok(dict[k]?.trim() && dict[k] !== k, `${lang}: ${k}`)
      for (const hole of k.match(/\{\w+\}/g) ?? []) assert.ok(dict[k].includes(hole), `${lang}: ${k} keeps ${hole}`)
      // GitHub's own words stay as GitHub shows them, so the steps can be followed on its English pages
      for (const word of ['Fine-grained tokens', 'Only select repositories', 'Read and write', 'Read-only', 'Generate token', 'SCRUTIFAI_LOCAL_TOKEN', '/home/agent/repos', 'octocat/hello-world']) {
        if (k.includes(word)) assert.ok(dict[k].includes(word), `${lang}: ${k} keeps ${word}`)
      }
    }
  }
})
