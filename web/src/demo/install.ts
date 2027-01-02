/**
 * Demo mode (VITE_DEMO=1 builds only): the pages read the made-up desk (v2/api/mock.ts) and the few
 * direct hub calls are answered in the browser. No hub, no agent, no model calls. Loaded by main.tsx before the first render.
 */
import { demoBar } from './bar'
import { installDemoServer } from './server'

installDemoServer()

try {
    // Sign in automatically: the mock /api/auth accepts any token.
    const key = `matemind_access_token::${window.location.origin}`
    if (!localStorage.getItem(key)) localStorage.setItem(key, 'demo')
    localStorage.setItem('pwa_install_dismissed', '1')
} catch {
    // Storage blocked: the login page shows instead; any token works.
}

/** The pages are fixed to the window, so they start below the bar and nothing is covered. */
const addDemoBar = () => document.body.prepend(demoBar())
if (document.body) addDemoBar()
else document.addEventListener('DOMContentLoaded', addDemoBar)
