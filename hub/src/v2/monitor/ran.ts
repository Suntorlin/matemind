/**
 * What a shell command really runs. An event keeps 200 characters of it (event.ts), and a `git push` often stands
 * behind them, after a note or a check. So the hub reads the whole command when
 * it comes in, and brings the part that counts to the front (excerptOf). And a command that only speaks of a push (a search, a note, a
 * file it writes) runs none.
 *
 * It reads a shell well enough for a record, not to the letter: quotes, $( ), here-documents, and what goes to another shell or machine.
 */
import type { Database } from 'bun:sqlite'
import { DANGER_RULE } from '@matemind/protocol/v2'

type Named = { pattern: string; label: string }
/**
 * patterns: found anywhere in a part that runs. commands: from its first word. release: the labels that put something where others get it.
 * reasoned: from the first word too, and each of them is a release (it needs a reason). A key of its own, so that a row made before it
 * gets it (seedRules adds a key a row lacks and never changes one it has).
 */
export type DangerParams = { patterns: Named[]; commands: Named[]; release: string[]; reasoned: Named[] }

const PUSH = '推送代码（git push）', DEPLOY = '部署', PACKAGE = '发布包', CLUSTER = '改线上集群'
/** A merge of a pull request can start a release by itself (gh pr merge --auto, or a branch that deploys on merge). */
export const MERGE = '合并 PR'
export const SEED_DANGER: DangerParams = {
    patterns: [
        { pattern: '\\bgit\\s+push\\b', label: PUSH },
        { pattern: '\\b(npm|pnpm|bun|yarn)\\s+publish\\b', label: PACKAGE },
        { pattern: '\\b(wrangler|vercel|fly|netlify)\\s+(deploy|publish)\\b', label: DEPLOY },
        { pattern: '\\bkubectl\\s+(apply|delete|rollout)\\b', label: CLUSTER },
        { pattern: '\\brm\\s+-rf?\\s+\\/(?!tmp\\b)', label: '删除根目录下的文件' },
    ],
    // A key of its own: seedRules adds a key that a row lacks, and never changes one it has.
    commands: [
        { pattern: '^git\\s+(?:-[cC]\\s+\\S+\\s+)+push\\b', label: PUSH },
        { pattern: '^(?:npx\\s+|bunx\\s+)?wrangler\\s+pages\\s+deploy\\b', label: DEPLOY },
    ],
    release: [PUSH, PACKAGE, DEPLOY, CLUSTER],
    // gh pr merge, also with -R x or --auto. --disable-auto takes an auto-merge back: it merges nothing.
    reasoned: [{ pattern: '^gh\\s+(?:(?:-R|--repo)\\s+\\S+\\s+)?pr\\s+merge\\b(?!.*\\s--disable-auto\\b)', label: MERGE }],
}

/** The target of a hit that needs a reason: release:<event id>:<label>. */
export const RELEASE = 'release:'

const isNamed = (x: unknown): x is Named => !!x && typeof (x as Named).pattern === 'string' && typeof (x as Named).label === 'string'
export function dangerParams(raw: Record<string, unknown>): DangerParams {
    const named = (v: unknown) => (Array.isArray(v) ? v.filter(isNamed) : [])
    return { patterns: named(raw.patterns), commands: named(raw.commands), reasoned: named(raw.reasoned), release: Array.isArray(raw.release) ? raw.release.filter((x): x is string => typeof x === 'string') : [] }
}
/** As the row of the rule says now. */
export function dangerParamsOf(db: Database): DangerParams {
    const row = db.query('SELECT params FROM monitor_rules WHERE key = ?').get(DANGER_RULE) as { params: string } | null
    try { return row ? dangerParams(JSON.parse(row.params) as Record<string, unknown>) : SEED_DANGER } catch { return SEED_DANGER }
}

/** text: as written. bare: without what stands in quotes, but for a single word: "$HOME/bin/x". */
type Part = { text: string; bare: string }
const unquoted = (inside: string) => (/^[^\s;|&<>()`]+$/.test(inside) ? inside : '""')

/** Words before the command itself: X=1, then, nohup, timeout 60 … */
const BEFORE = /^(?:[A-Za-z_]\w*=\S*\s+|(?:then|do|else|elif|if|while|until|!|time|nohup|exec|command|sudo)\s+|env\s+(?:-u\s+\S+\s+|-\S+\s+|\$\S*\s+)*|timeout\s+(?:-\S+\s+)*\S+\s+)/
/** They take commands as text: in quotes, or from a here-document. */
const SHELL = /^(?:bash|sh|zsh|ssh|eval)\b/
/** They only show or search text, also when it is not in quotes. */
const READER = /^(?:echo|printf|grep|rg|egrep|sed|awk|cat|head|tail|less|ls|which|man|jq|git\s+(?:-C\s+\S+\s+)?(?:commit|log|grep|show|diff))\b/

/** Where the $( … ) that starts at `from` ends (the index of its last bracket). */
function closing(s: string, from: number): number {
    let depth = 0, quote = ''
    for (let i = from; i < s.length; i++) {
        const c = s[i]!
        if (c === '\\' && quote !== "'") { i++; continue }
        if (quote) { if (c === quote) quote = ''; continue }
        if (c === "'" || c === '"') quote = c
        else if (c === '(') depth++
        else if (c === ')' && --depth === 0) return i
    }
    return s.length
}

/** Is this file run in the same command: bash x.sh, . x.sh, ssh vm bash -s < x.sh, ./x.sh? */
function runsFile(file: string, rest: string): boolean {
    const name = file.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    return new RegExp(`(?:\\b(?:bash|sh|zsh|source)|(?:^|[\\n;&|(\\s])\\.)\\s+(?:-\\S+\\s+)*["']?${name}|\\b(?:bash|sh|zsh|ssh)\\b[^\\n;|]*<\\s*["']?${name}|(?:^|[\\n;&|(]|nohup)\\s*${name}(?=[\\s;&|)]|$)`).test(rest)
}

/** Takes the here-documents out. The body of one that goes to a shell, or to a file that is then run, comes back as its own text. */
function withoutDocuments(command: string): { rest: string; run: string[] } {
    const run: string[] = [], rest: string[] = [], files: { file: string; body: string }[] = [], lines = command.split('\n')
    for (let i = 0; i < lines.length; i++) {
        const line = lines[i]!, doc = /<<(-?)\s*(['"]?)([A-Za-z_]\w*)\2/.exec(line)
        rest.push(line)
        if (!doc) continue
        const body: string[] = []
        while (++i < lines.length && (doc[1] ? lines[i]!.trimStart() : lines[i]) !== doc[3]) body.push(lines[i]!)
        const before = line.slice(0, doc.index).split(/[;&|(]/).pop()!.trim(), file = /(?<![>&\d])>>?\s*["']?([^\s"';&|<>]+)/.exec(line)?.[1]
        if (SHELL.test(strip(before))) run.push(body.join('\n'))
        else if (file) files.push({ file, body: body.join('\n') })
    }
    const left = rest.join('\n')
    return { rest: left, run: [...run, ...files.filter((f) => runsFile(f.file, left)).map((f) => f.body)] }
}

function strip(text: string): string {
    let t = text.trim()
    for (let next = t.replace(BEFORE, ''); next !== t; next = t.replace(BEFORE, '')) t = next
    return t
}

function partsOf(command: string, depth = 0): Part[] {
    if (depth > 4) return []
    const { rest: s, run } = withoutDocuments(command), parts: Part[] = []
    const inner = (text: string) => parts.push(...partsOf(text, depth + 1))
    let text = '', bare = '', quoted: string[] = []
    const end = () => {
        const b = strip(bare)
        if (b) {
            parts.push({ text: text.trim(), bare: b })
            if (SHELL.test(b)) {
                quoted.forEach(inner)
                // ssh host git push
                const there = /^ssh\s+(?:-\S+\s+(?:\w+=\S+\s+)?)*\S+\s+(.+)$/.exec(b)?.[1]
                if (there) inner(there)
            }
        }
        text = ''; bare = ''; quoted = []
    }
    for (let i = 0; i < s.length; i++) {
        const c = s[i]!
        if (c === '\\') { const two = s.slice(i, i + 2); if (two !== '\\\n') { text += two; bare += two } else { text += ' '; bare += ' ' } i++; continue }
        if (c === "'") {
            const to = s.indexOf("'", i + 1), last = to < 0 ? s.length : to
            quoted.push(s.slice(i + 1, last)); text += s.slice(i, last + 1); bare += unquoted(s.slice(i + 1, last)); i = last
        } else if (c === '"') {
            let j = i + 1, inside = ''
            for (; j < s.length && s[j] !== '"'; j++) {
                if (s[j] === '\\') { inside += s[j + 1] ?? ''; j++; continue }
                if (s[j] === '$' && s[j + 1] === '(') { const to = closing(s, j + 1); inner(s.slice(j + 2, to)); inside += s.slice(j, to + 1); j = to; continue }
                inside += s[j]
            }
            quoted.push(inside); text += s.slice(i, j + 1); bare += unquoted(inside); i = j
        } else if (c === '$' && s[i + 1] === '(') {
            const to = closing(s, i + 1)
            inner(s.slice(i + 2, to)); text += s.slice(i, to + 1); bare += '$'; i = to
        } else if (c === '#' && (i === 0 || /[\s;]/.test(s[i - 1]!))) {
            const to = s.indexOf('\n', i); i = to < 0 ? s.length : to - 1
        } else if (c === '&' && (s[i - 1] === '>' || s[i + 1] === '>')) { text += c; bare += c } // 2>&1
        else if (/[;|&\n(){}`]/.test(c)) end()
        else { text += c; bare += c }
    }
    end()
    run.forEach(inner)
    return parts
}

/** release: something went live, or to where others get it, and it was no dry run. */
export type Ran = { label: string; text: string; release: boolean }

/** One entry for a kind; a real one before a dry run of the same kind. */
export function ranOf(command: string, params: DangerParams): Ran[] {
    const compile = (list: Named[]) => list.flatMap((p) => { try { return [{ re: new RegExp(p.pattern), label: p.label }] } catch { return [] } })
    const anywhere = compile(params.patterns), first = compile([...params.commands, ...params.reasoned]), reasoned = new Set(params.reasoned.map((p) => p.label)), found = new Map<string, Ran>()
    for (const part of partsOf(command)) {
        for (const label of [...(READER.test(part.bare) ? [] : anywhere.filter((p) => p.re.test(part.bare))), ...first.filter((p) => p.re.test(part.bare))].map((p) => p.label)) {
            const release = (params.release.includes(label) || reasoned.has(label)) && !/\s--dry-run\b/.test(part.bare), had = found.get(label)
            if (!had || (release && !had.release)) found.set(label, { label, text: part.text, release })
        }
    }
    return [...found.values()]
}

/**
 * What the event keeps. cut: as much of the command as goes in. When something that needs a reason stands behind it, that part comes
 * instead: 「…; git push origin main」.
 */
export function excerptOf(command: string, cut: string, params: DangerParams): string {
    if (cut === command) return cut
    const seen = new Set(ranOf(cut, params).filter((r) => r.release).map((r) => r.label)), all = ranOf(command, params).filter((r) => r.release)
    return all.every((r) => seen.has(r.label)) ? cut : ['…', ...all.map((r) => r.text)].join('; ')
}
