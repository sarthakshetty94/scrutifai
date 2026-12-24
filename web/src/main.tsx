// First, so an old #/ link becomes a plain path before any page reads the address.
import { interceptLinks } from './router'
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import '@fontsource/schibsted-grotesk/400.css'
import '@fontsource/schibsted-grotesk/500.css'
import '@fontsource/schibsted-grotesk/600.css'
import '@fontsource/schibsted-grotesk/700.css'
import '@fontsource/fragment-mono/400.css'
import './index.css'
import App from './App.tsx'
import addon from './addon'
import { DEV_AUTH } from './api'
import DevGate from './components/DevGate'
import LocalGate from './components/LocalGate'
// Last, so the O1 look (light tokens, Geist) overrides every page's own styles.
import './o1.css'

interceptLinks()
// Before the first render (the add-on may read the address before anything changes it).
addon.boot()

// Who is signed in: the add-on's sign-in, or the core's. The core's is the local owner's session (LocalGate), and
// the email form only for the prototype (VITE_DEV_AUTH=1).
const Gate = addon.Gate ?? (DEV_AUTH ? DevGate : LocalGate)

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <Gate>{(s) => <App key={s.email} session={s} />}</Gate>
  </StrictMode>,
)
