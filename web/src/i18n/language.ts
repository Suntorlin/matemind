import { linkedLanguage } from '@/demo/language'

/** The language of the pages: what the user picked in 设置, else that of the browser. In the demo a link can ask for one. */
export function pickedLanguage(): 'en' | 'zh-CN' {
    try { const saved = localStorage.getItem('matemind-lang'); if (saved === 'en' || saved === 'zh-CN') return saved } catch { /* no storage */ }
    const linked = import.meta.env.VITE_DEMO === '1' ? linkedLanguage() : null
    if (linked) return linked
    return typeof navigator !== 'undefined' && !/^zh\b/i.test(navigator.language ?? '') ? 'en' : 'zh-CN'
}
