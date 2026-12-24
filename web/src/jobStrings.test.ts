import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

// Every string the job picker added, the 14 job names and their example lines included. A missing translation
// would show English to that language's users.
const NEW_STRINGS = [
  'What do you do?',
  'Pick your job to see work an AI agent already finished for people like you.',
  'Coming soon',
  '1 task',
  '{n} tasks',
  'Show all jobs',
  'Clear app',
  'No tasks for this job yet. They are coming soon.',
  'Job',
  'No job',
  'Vibe Tasking shows this template to people in this job.',
  'Accountant',
  'Founder / finance',
  'Mechanical engineer',
  'Structural engineer',
  'Architect',
  'Landlord / estate agent',
  'Marketing',
  'Shop owner',
  'Operations',
  'Planner / risk',
  'Electronics engineer',
  'Researcher',
  'Teacher',
  'Bid writer / admin',
  'Bank reconciliation, VAT workings',
  'Cash-flow forecast, pitch deck',
  'CAD brackets, stress checks',
  'Truss checks, base plates',
  'Floor plans, room layouts',
  'Inspection reports, staging',
  'Promo videos, ad graphics',
  'Product photos, reorder plan',
  'Stock policy, site shortlist',
  'Flood screening, access maps',
  'Circuit boards, simulations',
  'Survey stats, paper figures',
  'Worksheets, marking summary',
  'Tender responses, letters',
  'Author / publisher',
  'NGO / development',
  'Maker / fabrication',
  'Land surveyor',
  'Office admin',
  'Healthcare',
  'Book interiors, EPUB files',
  'Survey reports, donor reports, maps',
  '3D prints, laser cut files',
  'Plot plans, coordinate conversion',
  'PDF tables to spreadsheets',
  'Clinical audits, control charts',
  'Translator',
  'Translated files, glossary checks',
  'Solar installer',
  'System sizing, roof layouts',
  'Agriculture',
  'Field maps, input quantities',
  'Restaurant / hospitality',
  'Recipe costing, menus',
  'Fashion / apparel',
  'Tech packs, size specs',
]
const LOCALES = ['ar-PS', 'ar-SD', 'so', 'tr', 'ur']

for (const lang of LOCALES) {
  test(`${lang} translates every job picker string`, () => {
    const dict = JSON.parse(readFileSync(new URL(`./locales/${lang}.json`, import.meta.url), 'utf-8')) as Record<string, string>
    const missing = NEW_STRINGS.filter((k) => !dict[k]?.trim())
    assert.deepEqual(missing, [])
  })
}

test('job picker translations keep the {n} placeholder', () => {
  for (const lang of LOCALES) {
    const dict = JSON.parse(readFileSync(new URL(`./locales/${lang}.json`, import.meta.url), 'utf-8')) as Record<string, string>
    assert.ok(dict['{n} tasks']?.includes('{n}'), lang)
  }
})
