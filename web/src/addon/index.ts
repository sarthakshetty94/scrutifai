import addon from '@addon'
import type { Me } from '../api.ts'
import type { NavItem, Session, WebAddon } from './types.ts'

export type { NavItem, Session, WebAddon }

// The add-on with its defaults filled in. Gate, HomeAside and AccountExtra stay undefined when absent:
// the shell falls back to the core's sign-in (main.tsx) and renders nothing for the other two.
// The menu is always a function of GET /me (null until it loads).
const given: WebAddon = addon
const menu = given.menu
export default {
  ...given,
  boot: given.boot ?? (() => {}),
  routes: given.routes ?? (() => null),
  nav: given.nav ?? [],
  menu: (me: Me | null): NavItem[] => (typeof menu === 'function' ? menu(me) : (menu ?? [])),
  onMe: given.onMe ?? (() => {}),
} satisfies WebAddon
