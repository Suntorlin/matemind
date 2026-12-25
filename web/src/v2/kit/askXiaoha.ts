/** ⌘K and the 问小哈 button open one search box. The box itself is mounted once per page by the Home team's AskXiaoha. */
const EVT = 'matemind:ask-xiaoha'
export const openAskXiaoha = () => window.dispatchEvent(new Event(EVT))
export function onAskXiaoha(open: () => void): () => void {
    const key = (e: KeyboardEvent) => { if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); open() } }
    window.addEventListener(EVT, open); window.addEventListener('keydown', key)
    return () => { window.removeEventListener(EVT, open); window.removeEventListener('keydown', key) }
}
