import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readdirSync, readFileSync, statSync } from 'node:fs'

// Jobs have no price (subscription plans): no page reads a price field the API no longer sends, and none shows a
// price a minute. Pounds stay only on the Plans, Plan, payout and admin pages, and in the top bar's earned figure
// (App.tsx, GET /wallet/earned): money the user has earned, not a price. This test greps field names, not "£", so
// neither needs an entry here.
const GONE = [
  'usd_per_minute',
  'paid_usd_per_minute',
  'hardware_usd_per_hour',
  'compute_usd_per_hour',
  'unbilled_since',
  'cost_usd',
  'avg_cost_usd',
  'template_discount',
  'template_royalty_pct',
  'liveCost',
  "'/min'",
]

function sources(dir: URL): URL[] {
  return readdirSync(dir).flatMap((name) => {
    const url = new URL(name, dir)
    if (statSync(url).isDirectory()) return sources(new URL(`${name}/`, dir))
    return /\.tsx?$/.test(name) && !/\.test(-util)?\.ts$/.test(name) && !name.includes('.test-util.') ? [url] : []
  })
}

test('no page reads a job price or shows a price a minute', () => {
  const root = new URL('./', import.meta.url)
  const hits: string[] = []
  for (const url of sources(root)) {
    const src = readFileSync(url, 'utf-8')
    for (const word of GONE) if (src.includes(word)) hits.push(`${url.pathname.slice(root.pathname.length)}: ${word}`)
  }
  assert.deepEqual(hits, [])
})

// The plan and usage wording that replaced prices and credit on these pages. A missing translation shows English.
const NEW_STRINGS = [
  "Paused: this week's usage ran out",
  "Stopped: this week's usage ran out",
  "Your job stopped: this week's usage ran out. Files made so far are below.",
  'Usage ran out',
  "This week's usage has run out. Upgrade to continue now, or it will save and stop.",
  'Long or hard jobs. Uses more of your week.',
  'uses least',
  'uses most',
  '{left} of {total} free jobs left this week, back on {day}',
  '{left} of {total} free jobs left this week',
  'Your free jobs come back on {day}',
  '{left} of {total} free jobs left',
  'Sign up for {n} free jobs a week.',
  'Your free jobs are used. Press Start again to use your plan.',
  'On uses more: every helper agent counts toward your usage too.',
  'Same usage on or off.',
  'Free while you have free jobs left.',
  'How much the planning model thinks before each instruction, and more thinking uses more of your week.',
  'Uses a computer with a GPU, for 3D work, which uses more of your week. Open Advanced to change it.',
  'Uses two AI models, one that plans and one that does the work, which uses more of your week. Open Advanced to change it.',
  'How much the model thinks before each step, and more thinking uses more of your week.',
  'Nearly the same usage: asking first adds a short exchange',
  'Most tasks. Balanced usage and quality.',
  'Long or hard tasks. Strongest model, uses the most.',
  'Computer time {value}',
  'Computer time',
  'computer time',
  'avg computer time of {n} runs',
  'Least computer time',
  '{pct}% less',
  'Prizes are paid as earnings, shown on your Plan page.',
  "This run's video is private to the person who ran it. Its computer time and working time are below.",
  'Each card is a run someone shared, with its video, time and rating. Hover a card to preview it.',
  'A challenge is a set task with prizes. Enter it with your own run. The fastest, the one with the least computer time and the best quality runs win.',
  'Pick how much effort the agent puts in, from lightest to strongest. Advanced at the top shows every setting.',
  'Every run you start is listed here. Open one to watch it live, or later to see its video and output files.',
  'anything that broke, was slow, or used more than you expected',
  'Free gives you 3 free jobs a week on the Basic model. A plan gives you a week of usage on every model, shown as a percent with the day it resets.',
  'You can redeem a coupon code on your Plan page.',
  'Yes. When other people start runs from your published template, you earn a share of what it saves them. Your own runs do not count.',
  'A challenge sets a goal for everyone to try with their own prompt and settings. Entries are compared on quality, time and computer time, and winners get prizes as earnings.',
  'Browse runs other people shared, with their time and rating.',
  'Uses more',
  'Same usage for every option',
  'Please read and accept our terms. They explain how plans, runs, recordings and templates work.',
  '(only paid plans)',
  'Only plan payments count. Free jobs and coupons do not fill the bar.',
  "Preparing your job: the scripts from the template are being adapted to your files. It starts by itself in a few minutes. It uses none of your week's usage while it waits.",
  "All computers are busy. Your run is waiting in line (number {n}) and starts by itself when one is free. It uses none of your week's usage while it waits.",
  "All computers are busy. Your run is waiting in line and starts by itself when one is free. It uses none of your week's usage while it waits.",
  'This job reached its size limit.',
  "This week's usage has run out. It will save and stop.",
  "Your job is paused and is not using your week's usage.",
  'Our AI is busy right now. Your message is saved.',
]
const LOCALES = ['ar-PS', 'ar-SD', 'so', 'tr', 'ur']
const placeholders = (s: string) => (s.match(/\{\w+\}/g) ?? []).sort()

for (const lang of LOCALES) {
  test(`${lang} translates the no-prices wording and keeps its placeholders`, () => {
    const d = JSON.parse(readFileSync(new URL(`./locales/${lang}.json`, import.meta.url), 'utf-8')) as Record<string, string>
    assert.deepEqual(NEW_STRINGS.filter((k) => !d[k]?.trim()), [])
    for (const k of NEW_STRINGS) assert.deepEqual(placeholders(d[k]), placeholders(k), k)
  })
}
