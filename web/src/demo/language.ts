/**
 * The language of the demo site. A link can ask for one (?lang=en, ?lang=zh): that goes before the language of the browser and stays
 * while the visitor moves on and reloads. What they pick themselves goes before both (i18n/language.ts). Only the demo build has this.
 */
export type Language = 'en' | 'zh-CN'
const PICKED = 'matemind-lang', LINKED = 'matemind-demo-lang', PARAM = 'lang'
const read = (v: string | null): Language | null => (/^en\b/i.test(v ?? '') ? 'en' : /^zh\b/i.test(v ?? '') ? 'zh-CN' : null)

export function linkedLanguage(): Language | null {
    const asked = read(new URLSearchParams(window.location.search).get(PARAM))
    try { if (asked) localStorage.setItem(LINKED, asked); return asked ?? read(localStorage.getItem(LINKED)) } catch { return asked }
}

/** The visitor picks one. The page loads again where it is: many words are made once, when a page module runs. */
export function switchLanguage(to: Language, reload = () => window.location.reload()) {
    const at = new URL(window.location.href)
    at.searchParams.delete(PARAM)
    // No storage: the address has to carry it.
    try { localStorage.setItem(PICKED, to) } catch { at.searchParams.set(PARAM, to === 'en' ? 'en' : 'zh') }
    window.history.replaceState(window.history.state, '', at)
    reload()
}
