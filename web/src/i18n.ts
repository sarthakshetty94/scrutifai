// Site translations. English text is the key: a missing translation shows the English text.
// The language is read once at load. Changing it saves the choice and reloads the page.
import arPS from './locales/ar-PS.json'
import arSD from './locales/ar-SD.json'
import so from './locales/so.json'
import tr from './locales/tr.json'
import ur from './locales/ur.json'

export const LANGS = [
  { code: 'en', name: 'English' },
  { code: 'tr', name: 'Türkçe' },
  { code: 'ur', name: 'اردو' },
  { code: 'ar-PS', name: 'عربي فلسطيني' },
  { code: 'ar-SD', name: 'عربي سوداني' },
  { code: 'so', name: 'Soomaali' },
] as const

export type Lang = (typeof LANGS)[number]['code']

const RTL: readonly Lang[] = ['ur', 'ar-PS', 'ar-SD']
const DICTS: Record<Lang, Record<string, string>> = { en: {}, tr, ur, 'ar-PS': arPS, 'ar-SD': arSD, so }
const KEY = 'scrutifai_lang'

function isLang(v: string | null): v is Lang {
  return LANGS.some((l) => l.code === v)
}

function saved(): Lang {
  try {
    const v = localStorage.getItem(KEY)
    if (isLang(v)) return v
  } catch {
    /* storage unavailable */
  }
  return 'en'
}

export const lang: Lang = saved()
export const isRtl = RTL.includes(lang)
const dict = DICTS[lang]

document.documentElement.lang = lang
document.documentElement.dir = isRtl ? 'rtl' : 'ltr'

/** The text in the chosen language. `{name}` in the text is replaced by `vars.name`. */
export function t(text: string, vars?: Record<string, string | number>): string {
  let out = dict[text] || text
  if (vars) for (const [k, v] of Object.entries(vars)) out = out.split(`{${k}}`).join(String(v))
  return out
}

export function setLang(code: string): void {
  if (!isLang(code) || code === lang) return
  try {
    localStorage.setItem(KEY, code)
  } catch {
    /* storage unavailable */
  }
  location.reload()
}
