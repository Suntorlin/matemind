/**
 * Demo mode (VITE_DEMO=1 builds only): the app runs against an in-browser mock backend with
 * synthetic data. No hub, no agent, no model calls. Loaded by main.tsx before the first render.
 */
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

const REPO_URL = 'https://github.com/Suntorlin/matemind' // public-safety: allow
const GITHUB_MARK = '<svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true" fill="currentColor"><path d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82.64-.18 1.32-.27 2-.27.68 0 1.36.09 2 .27 1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.013 8.013 0 0016 8c0-4.42-3.58-8-8-8z"/></svg>'

/**
 * The demo bar: one 32px strip above the app that says this is a demo and links to the source.
 * It takes its own row (body is a column; #root gets the rest), so it never covers a header,
 * a list row or an input. An earlier floating toast and a floating GitHub button did both.
 */
function addDemoBar() {
    const style = document.createElement('style')
    style.textContent = `
body{display:flex;flex-direction:column}
body>#root{flex:1 1 auto;min-height:0;height:auto}
.matemind-demo-bar{order:-1;flex:none;display:flex;align-items:center;justify-content:center;gap:8px;
  height:32px;box-sizing:content-box;padding:env(safe-area-inset-top) 20px 0;
  font:400 12px/16px -apple-system,system-ui,sans-serif;color:var(--social-fg-muted);
  background:var(--social-surface);border-bottom:1px solid var(--social-border)}
.matemind-demo-bar a{display:inline-flex;align-items:center;gap:4px;height:32px;padding:0 8px;margin:0 -8px;
  font-weight:500;color:var(--social-fg);text-decoration:none;border-radius:8px}
.matemind-demo-bar a{position:relative}
.matemind-demo-bar a::after{content:'';position:absolute;top:-6px;bottom:-6px;left:0;right:0}
.matemind-demo-bar a:hover{background:var(--social-hover)}
.matemind-demo-bar a:focus-visible{outline:2px solid var(--social-fg);outline-offset:-2px}
html[data-keyboard='open'] .matemind-demo-bar{display:none}`
    document.head.appendChild(style)
    const bar = document.createElement('div')
    bar.className = 'matemind-demo-bar'
    bar.setAttribute('role', 'note')
    const label = document.createElement('span')
    label.textContent = 'Demo · mock data, no AI calls'
    const dot = document.createElement('span')
    dot.textContent = '·'
    dot.setAttribute('aria-hidden', 'true')
    const link = document.createElement('a')
    link.href = REPO_URL
    link.target = '_blank'
    link.rel = 'noopener noreferrer'
    link.title = 'Matemind on GitHub'
    link.innerHTML = `${GITHUB_MARK}<span>GitHub</span>`
    bar.append(label, dot, link)
    document.body.prepend(bar)
}

function addDemoChrome() {
    addDemoBar()
}
if (document.body) addDemoChrome()
else document.addEventListener('DOMContentLoaded', addDemoChrome)
