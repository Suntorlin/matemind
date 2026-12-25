/**
 * An agent sometimes escapes its text for HTML before it hands a memory over: 「git show &lt;sha&gt;」. Nothing here
 * renders HTML, so the marks would be read by the user and by the next agent as they are. They are undone once, on the
 * way in. What stands in `code` is left alone: there the marks can be the subject. A text the user typed is not touched.
 */
const MARKS: Record<string, string> = { lt: '<', gt: '>', quot: '"', '#39': "'", apos: "'", amp: '&' }

export function unescapeHtml(text: string): string {
    if (!/&(?:lt|gt);/.test(text)) return text
    return text.split(/(`[^`]*`)/).map((part, i) => (i % 2 ? part : part.replace(/&(lt|gt|quot|#39|apos|amp);/g, (_, m: string) => MARKS[m]!))).join('')
}
