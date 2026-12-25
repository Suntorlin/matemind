import { useShikiHighlighter } from '@/lib/shiki'

/** The text of one file, in the colours of its language. Loaded only when one opens (kit/parts/tools.tsx). */
export default function Code(props: { text: string; language?: string }) {
    return <pre className="m-code shiki" tabIndex={0}><code>{useShikiHighlighter(props.text, props.language) ?? props.text}</code></pre>
}
