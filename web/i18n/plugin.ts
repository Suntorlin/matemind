import type { Plugin } from 'vite'
import { isPage, transform } from './transform'

/** Puts the words of the pages through the lookup, and has the browser fetch main together with boot, as when main was the first file. */
export function pagesInEnglish(src: string): Plugin {
    const root = `${src.replace(/\\/g, '/')}/`
    let off = false
    return {
        name: 'pages-in-english',
        enforce: 'pre',
        // The tests read the pages as they are written.
        configResolved(config) { off = config.mode === 'test' },
        transform(code, id) {
            const file = id.split('?')[0]!
            if (off || !file.startsWith(root) || !isPage(file)) return null
            const done = transform(code, file)
            return done && { code: done.code, map: done.map as never }
        },
        transformIndexHtml: {
            order: 'post',
            handler(html, { bundle }) {
                const main = Object.values(bundle ?? {}).find((c) => c.type === 'chunk' && c.moduleIds.some((m) => m.endsWith('/src/main.tsx')))
                if (main?.type !== 'chunk') return
                const css = [...((main as unknown as { viteMetadata?: { importedCss?: Set<string> } }).viteMetadata?.importedCss ?? [])], base = process.env.VITE_BASE_URL || '/'
                return [
                    ...[main.fileName, ...main.imports].filter((f) => !html.includes(f)).map((f) => ({ tag: 'link', attrs: { rel: 'modulepreload', crossorigin: true, href: base + f }, injectTo: 'head' as const })),
                    ...css.map((f) => ({ tag: 'link', attrs: { rel: 'stylesheet', crossorigin: true, href: base + f }, injectTo: 'head' as const })),
                ]
            },
        },
    }
}
