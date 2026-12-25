import ReactMarkdown, { type Components } from 'react-markdown'
import remarkGfm from 'remark-gfm'
import remarkBreaks from 'remark-breaks'
import { isValidElement, type ReactNode } from 'react'
import { AssetLink, AssetMedia, Diagram } from './parts/read'

type Node = { type: string; value?: string; children?: Node[]; data?: { hProperties?: Record<string, unknown> } }
const CALLOUT: Record<string, [tone: string, label: string]> = { NOTE: ['info', '说明'], TIP: ['ok', '建议'], IMPORTANT: ['key', '重点'], WARNING: ['warn', '风险'], CAUTION: ['bad', '严重'] }

/**
 * 「**结论。**后面」 is not bold by the letter of markdown: a mark next to 。 needs a space after it. Agents write it all the time.
 * An invisible character inside the marks makes it bold; remarkReport takes the character out again. Code stays as written.
 */
const JOIN = '\u200b'
const boldNextToHan = (t: string) => t.split(/(^ {0,3}(`{3,}|~{3,})[\s\S]*?^ {0,3}\2[`~]*[ \t]*$|`[^`\n]+`)/m).map((x, i) => (i % 3 === 0 ? x?.replace(/\*\*(?=\S)([^*\n]*?[^\s*])\*\*/g, `**${JOIN}$1${JOIN}**`) : i % 3 === 1 ? x : '')).join('')

/** 「> [!WARNING]」 becomes a callout; <br> breaks the line; the few harmless inline tags agents write go away, their text stays. */
function remarkReport() {
    const walk = (n: Node) => {
        if (n.value?.includes(JOIN)) n.value = n.value.replaceAll(JOIN, '')
        if (n.type === 'blockquote') {
            const first = n.children?.[0]?.type === 'paragraph' ? n.children[0].children?.[0] : undefined
            const m = first?.type === 'text' ? /^\s*\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\][ \t]*\n?/i.exec(first.value ?? '') : null
            if (m && first) {
                const [tone, label] = CALLOUT[m[1]!.toUpperCase()]!
                first.value = first.value!.slice(m[0].length)
                const p = n.children![0]!
                if (!first.value && p.children!.length === 1) n.children!.shift()
                n.data = { hProperties: { 'data-tone': tone } }
                n.children!.unshift({ type: 'paragraph', data: { hProperties: { className: 'm-callout__l' } }, children: [{ type: 'text', value: label }] })
            }
        }
        n.children = n.children?.flatMap((c) => (c.type !== 'html' ? [c] : /^<br\s*\/?>$/i.test(c.value!.trim()) ? [{ type: 'break' }] : /^<\/?(b|i|em|strong|kbd|sub|sup|span|small|u|mark|div|p|center)\b[^>]*>$/i.test(c.value!.trim()) ? [] : [c]))
        n.children?.forEach(walk)
    }
    return walk as (tree: unknown) => void
}

const codeOf = (n: ReactNode) => { const p = isValidElement<{ className?: string; children?: ReactNode }>(n) ? n.props : null; return p ? { lang: /language-(\S+)/.exec(p.className ?? '')?.[1] ?? '', text: String(p.children ?? '').replace(/\n$/, '') } : null }

/** Made once: made anew at each render, every link, picture and table is built again, and a click at that moment is lost. */
const PARTS: Components = {
    h1: ({ children }) => <h2>{children}</h2>,
    h4: ({ children }) => <h3>{children}</h3>, h5: ({ children }) => <h3>{children}</h3>, h6: ({ children }) => <h3>{children}</h3>,
    a: ({ href, children }) => <AssetLink href={href}>{children}</AssetLink>,
    table: ({ children }) => <div className="m-table" tabIndex={0} role="region" aria-label="表格"><table>{children}</table></div>,
    pre: ({ children }) => { const c = codeOf(children); return c && /^(mermaid|mmd)$/i.test(c.lang) ? <Diagram code={c.text} /> : <pre tabIndex={0}>{children}</pre> },
    img: ({ src, alt }) => <AssetMedia src={typeof src === 'string' ? src : ''} alt={alt ?? ''} />,
}
const LINE: Components = { ...PARTS, p: ({ children }) => <>{children}</> }

/**
 * Markdown for reports and answers. inline: one line inside other text, so 「1. x」 and 「- x」 are words, not a list.
 * h1 becomes h2: a page has one title. Tables scroll inside themselves.
 */
export function Markdown(props: { text: string; bare?: boolean; inline?: boolean }) {
    const body = (
        <ReactMarkdown remarkPlugins={[remarkGfm, remarkReport, remarkBreaks]} urlTransform={(u) => (/^(https?:|mailto:|asset:|\/|#|data:image)/.test(u) ? u : '')}
            components={props.inline ? LINE : PARTS}>{(props.inline ? JOIN : '') + boldNextToHan(props.text)}</ReactMarkdown>
    )
    return props.bare || props.inline ? body : <div className="m-doc">{body}</div>
}
