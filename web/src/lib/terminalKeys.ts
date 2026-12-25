import type { Key } from '@/v2/kit'

export type Held = 'ctrl' | 'alt' | null

/** What a key sends while Ctrl or Alt is down: Ctrl and c is 0x03, Alt puts an Esc in front. */
export function withHeld(text: string, held: Held): string {
    if (held === 'alt') return `\u001b${text}`
    if (held !== 'ctrl' || text.length !== 1) return text
    const code = text.toUpperCase().charCodeAt(0)
    return code >= 64 && code <= 95 ? String.fromCharCode(code - 64) : text
}

/** The keys the keyboard of a phone does not have. */
export const KEY_ROWS: Key[][] = [
    [
        { label: 'Esc', name: 'Esc', send: '\u001b' }, { label: '/', name: '斜杠', send: '/', more: { send: '?', name: '问号' } }, { label: '-', name: '横线', send: '-', more: { send: '|', name: '竖线' } },
        { label: 'Home', name: '到行首', send: '\u001b[H' }, { label: '↑', name: '上', send: '\u001b[A' }, { label: 'End', name: '到行尾', send: '\u001b[F' }, { label: 'PgUp', name: '上一页', send: '\u001b[5~' },
    ],
    [
        { label: 'Tab', name: 'Tab', send: '\t' }, { label: 'Ctrl', name: 'Ctrl', hold: 'ctrl' }, { label: 'Alt', name: 'Alt', hold: 'alt' },
        { label: '←', name: '左', send: '\u001b[D' }, { label: '↓', name: '下', send: '\u001b[B' }, { label: '→', name: '右', send: '\u001b[C' }, { label: 'PgDn', name: '下一页', send: '\u001b[6~' },
    ],
]
