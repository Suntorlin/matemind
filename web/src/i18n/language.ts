/** The language of the pages: what the user picked in 设置, else that of the browser. */
export function pickedLanguage(): 'en' | 'zh-CN' {
    try { const saved = localStorage.getItem('matemind-lang'); if (saved === 'en' || saved === 'zh-CN') return saved } catch { /* no storage */ }
    return typeof navigator !== 'undefined' && !/^zh\b/i.test(navigator.language ?? '') ? 'en' : 'zh-CN'
}
