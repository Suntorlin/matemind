/**
 * Pure helpers for the report tools: change one "## " part of a report, and find local files a report links
 * as images, so the tool can upload them.
 */

/** Replace the "## <section>" part (up to the next "## ") with `markdown`; keeps the heading when `markdown` has none. */
export function replaceMarkdownSection(current: string, section: string, markdown: string): string {
    const lines = current.split('\n')
    const name = section.replace(/^#+\s*/, '').trim()
    if (!name) throw new Error('section is empty: give the text of the "## " heading.')
    // A "## " line inside a code fence is code, not a part.
    let fence: string | null = null
    const headings: Array<{ index: number; title: string }> = []
    lines.forEach((line, index) => {
        const mark = /^\s{0,3}(`{3,}|~{3,})/.exec(line)?.[1]
        if (mark && !fence) fence = mark
        else if (mark && fence && mark[0] === fence[0] && mark.length >= fence.length && line.trim() === mark) fence = null
        else if (!fence && /^##\s/.test(line)) headings.push({ index, title: line.replace(/^##\s+/, '').trim() })
    })
    const hit = headings.find((h) => h.title === name) ?? headings.find((h) => h.title.startsWith(name))
    if (!hit) throw new Error(`No "## ${name}" part. Parts: ${headings.map((h) => h.title).join(' | ') || '(none)'}`)
    const start = hit.index
    let end = headings.find((h) => h.index > start)?.index ?? -1
    if (end < 0) end = lines.length
    const body = /^##\s/.test(markdown.trimStart()) ? markdown.trim() : `${lines[start]}\n\n${markdown.trim()}`
    const tail = lines.slice(end)
    return [...lines.slice(0, start), body, ...(tail.length ? ['', ...tail] : [])].join('\n').replace(/\n{3,}/g, '\n\n')
}

/** Images and players that point at a local file: ![caption](/abs/path), (file:///...) or (~/...). */
export function localMediaLinks(markdown: string): Array<{ whole: string; caption: string; path: string }> {
    return [...markdown.matchAll(/!\[([^\]]*)\]\((file:\/\/[^)\s]+|\/[^)\s]+|~\/[^)\s]+)\)/g)]
        .filter((match) => !match[2]!.startsWith('/share/') && !match[2]!.startsWith('/api/'))
        .map((match) => ({ whole: match[0], caption: match[1] ?? '', path: match[2]! }))
}
