import { useEffect, useRef } from 'react'
import { Terminal, type ITheme } from '@xterm/xterm'
import { FitAddon } from '@xterm/addon-fit'
import { WebLinksAddon } from '@xterm/addon-web-links'
import '@xterm/xterm/css/xterm.css'
import { useTheme } from '@/hooks/useTheme'
import { ensureBuiltinFontLoaded, getFontProvider } from '@/lib/terminalFont'

/** The colours programs ask for by number. The ones of xterm are hard to read here: yellow on white, red on dark grey. */
const ON_LIGHT: ITheme = {
    black: '#111114', red: '#c42b3f', green: '#127a47', yellow: '#8a5a00', blue: '#1565c0', magenta: '#8a2aa8', cyan: '#0b6e78', white: '#68686f',
    brightBlack: '#68686f', brightRed: '#c42b3f', brightGreen: '#127a47', brightYellow: '#8a5a00', brightBlue: '#1565c0', brightMagenta: '#8a2aa8', brightCyan: '#0b6e78', brightWhite: '#3c3c43',
}
const ON_DARK: ITheme = {
    black: '#34343a', red: '#ff6b7d', green: '#3ecf86', yellow: '#f0c36a', blue: '#6aa8ff', magenta: '#d79bf0', cyan: '#5fd3dc', white: '#d4d4da',
    brightBlack: '#a6a6ae', brightRed: '#ff8f9d', brightGreen: '#6fe0a6', brightYellow: '#ffd98a', brightBlue: '#93c0ff', brightMagenta: '#e6bcf7', brightCyan: '#8fe4ea', brightWhite: '#f2f2f5',
}
function look(dark: boolean): ITheme {
    const css = getComputedStyle(document.documentElement), at = (name: string, or: string) => css.getPropertyValue(name).trim() || or
    const foreground = at('--fg-primary', dark ? '#f2f2f5' : '#111114')
    return { ...(dark ? ON_DARK : ON_LIGHT), background: at('--bg-reading', dark ? '#1c1c1f' : '#ffffff'), foreground, cursor: foreground, selectionBackground: dark ? 'rgba(255, 255, 255, .2)' : 'rgba(17, 17, 20, .15)' }
}
const scale = () => Number(getComputedStyle(document.documentElement).getPropertyValue('--app-font-scale')) || 1

/** xterm in a box. Loaded only when a terminal opens (kit/parts/tools.tsx). onResize: also when it is first measured. */
export default function TerminalScreen(props: { onMount: (terminal: Terminal) => void; onResize: (cols: number, rows: number) => void }) {
    const box = useRef<HTMLDivElement>(null), shown = useRef<Terminal | null>(null), now = useRef(props), { isDark } = useTheme()
    now.current = props
    useEffect(() => { if (shown.current) shown.current.options.theme = look(isDark) }, [isDark])
    useEffect(() => {
        const el = box.current
        if (!el) return
        let over = false
        const font = getFontProvider(), fit = new FitAddon()
        const terminal = new Terminal({ cursorBlink: true, fontFamily: font.getFontFamily(), fontSize: Math.round(13 * scale()), theme: look(document.documentElement.dataset.theme === 'dark'), convertEol: true })
        shown.current = terminal
        terminal.loadAddon(fit)
        terminal.loadAddon(new WebLinksAddon())
        terminal.open(el)
        // xterm draws with the page itself. Its canvas add-on (0.7) is for xterm 5 and fails in the 6 we have.
        // A hidden box has no size: the terminal keeps the one it had.
        const measure = () => { if (over || !el.offsetWidth) return; fit.fit(); now.current.onResize(terminal.cols, terminal.rows) }
        const watch = new ResizeObserver(() => requestAnimationFrame(measure))
        watch.observe(el)
        // The icon font comes later. xterm measures again only when the name of the font changes.
        void ensureBuiltinFontLoaded().then((loaded) => {
            if (!loaded || over) return
            terminal.options.fontFamily = `${font.getFontFamily()}, "__again__"`
            requestAnimationFrame(() => { if (over) return; terminal.options.fontFamily = font.getFontFamily(); measure() })
        })
        requestAnimationFrame(measure)
        now.current.onMount(terminal)
        return () => { over = true; watch.disconnect(); shown.current = null; terminal.dispose() }
    }, [])
    return <div ref={box} className="m-term__screen" />
}
