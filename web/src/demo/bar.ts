import { inEnglish } from '@/i18n/runtime'
import { switchLanguage } from './language'

const REPO_URL = 'https://github.com/Suntorlin/matemind' // public-safety: allow
const GITHUB_MARK = '<svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true" fill="currentColor"><path d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82.64-.18 1.32-.27 2-.27.68 0 1.36.09 2 .27 1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.013 8.013 0 0016 8c0-4.42-3.58-8-8-8z"/></svg>'

const STYLE = `
body{--demo-bar:calc(33px + env(safe-area-inset-top))}
.m-app,.m-over{top:var(--demo-bar)}
.matemind-demo-bar{position:fixed;inset:0 0 auto;z-index:50;display:flex;align-items:center;justify-content:center;gap:8px;
  height:32px;box-sizing:content-box;padding:env(safe-area-inset-top) 20px 0;white-space:nowrap;
  font:400 12px/16px -apple-system,system-ui,sans-serif;color:var(--social-fg-muted);
  background:var(--social-surface);border-bottom:1px solid var(--social-border)}
.matemind-demo-bar :is(a,button){position:relative;display:inline-flex;align-items:center;justify-content:center;gap:4px;height:32px;min-width:44px;
  box-sizing:border-box;padding:0 8px;margin:0 -8px;font:inherit;font-weight:500;color:var(--social-fg);text-decoration:none;
  background:none;border:0;border-radius:8px;cursor:pointer}
.matemind-demo-bar :is(a,button)::after{content:'';position:absolute;top:-6px;bottom:-6px;left:0;right:0}
.matemind-demo-bar :is(a,button):hover{background:var(--social-hover)}
.matemind-demo-bar :is(a,button):focus-visible{outline:2px solid var(--social-fg);outline-offset:-2px}
@media (max-width:359px){.matemind-demo-bar a span{display:none}}
html[data-keyboard='open'] body{--demo-bar:0px}
html[data-keyboard='open'] .matemind-demo-bar{display:none}`

/** The other language, by its own name: who needs it cannot read this one. */
function languageButton() {
    const to = inEnglish() ? { language: 'zh-CN', name: '中文', says: '切换到中文' } as const : { language: 'en', name: 'English', says: 'Switch to English' } as const // i18n: raw
    const button = document.createElement('button')
    button.type = 'button'
    button.lang = to.language
    button.textContent = to.name
    button.title = to.says
    button.addEventListener('click', () => switchLanguage(to.language))
    return button
}

function sourceLink() {
    const link = document.createElement('a')
    link.href = REPO_URL
    link.target = '_blank'
    link.rel = 'noopener noreferrer'
    link.title = 'Matemind on GitHub'
    link.innerHTML = `${GITHUB_MARK}<span>GitHub</span>`
    return link
}

/** One 32px strip above the app: this is a demo, the other language, and the source. */
export function demoBar() {
    const bar = document.createElement('div'), style = document.createElement('style'), label = document.createElement('span')
    style.textContent = STYLE
    bar.className = 'matemind-demo-bar'
    bar.setAttribute('role', 'note')
    label.textContent = '演示 · 数据是编的，不调用 AI'
    const dot = () => { const d = document.createElement('span'); d.textContent = '·'; d.setAttribute('aria-hidden', 'true'); return d }
    bar.append(style, label, dot(), languageButton(), dot(), sourceLink())
    return bar
}
