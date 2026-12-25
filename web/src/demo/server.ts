/**
 * Demo mode (VITE_DEMO=1 builds only): answers /api in the browser. The pages themselves read the made-up desk of
 * v2/api/mock.ts; this covers what a page asks the hub for directly: sign-in, accounts, usage, gallery, files.
 */
import { b64, claudeAccounts, DIRS, FILES, gallery, machine, NOW, numstatLine, session, unifiedDiff, usage } from './fixtures'

type Answer = { status: number; body: unknown }
const json = (body: unknown, status = 200): Answer => ({ status, body })
const git = (stdout: string) => json({ success: true, stdout, exitCode: 0 })
const no = () => json({ error: '演示里没有这一步，装好 Matemind 就能用' }, 403)

const flags = { claudeLoginShell: false, codexReportPromptEnabled: true, previewEnabled: true, alwaysYolo: false }
let accounts = claudeAccounts
let notes = { path: '~/.matemind/MEMORY.md', content: '- 先说结论，再说依据。\n- 给数字时写清楚和什么比。\n', updatedAt: NOW, bytes: 0, version: '1', enabled: true, pureContextMode: false }

function sessionPart(id: string, part: string, q: URLSearchParams): Answer | null {
    const path = q.get('path') ?? '', file = FILES[path]
    switch (part) {
        case '': return json({ session: session(id) })
        case 'git-status': return git([
            '# branch.oid 1a2b3c4d5e6f', '# branch.head fix/checkout-race', '# branch.upstream origin/fix/checkout-race', '# branch.ab +2 -0',
            ...Object.entries(FILES).map(([name, f]) => (f.status === 'untracked' ? `? ${name}` : `1 .M N... 100644 100644 100644 ${'a'.repeat(40)} ${'b'.repeat(40)} ${name}`)),
        ].join('\n') + '\n')
        case 'git-diff-numstat': return git(q.get('staged') === 'true' ? '' : Object.keys(FILES).filter((name) => FILES[name].status !== 'untracked').map((name) => { const n = numstatLine(name); return `${n.added}\t${n.removed}\t${name}\n` }).join(''))
        case 'git-diff-file': return git(file ? unifiedDiff(path) : '')
        case 'git-read-snapshot': return file?.head != null ? json({ success: true, content: b64(file.head), size: file.head.length }) : json({ success: false, error: 'not in HEAD' })
        case 'file': return file ? json({ success: true, content: b64(file.content), size: file.content.length }) : json({ success: false, error: '演示里只放了 src/checkout 的 3 个文件' })
        case 'directory': return json({ success: true, entries: (DIRS[path.replace(/^\.\/?|\/$/g, '')] ?? []).map(([name, type, size]) => ({ name, type, size, modified: NOW - 10_800_000 })) })
        case 'files': {
            const want = (q.get('query') ?? '').toLowerCase()
            return json({ success: true, files: Object.keys(FILES).filter((f) => f.toLowerCase().includes(want)).map((f) => ({ fileName: f.split('/').pop(), filePath: f.split('/').slice(0, -1).join('/'), fullPath: f, fileType: 'file' })) })
        }
        default: return null
    }
}

function read(url: URL): Answer {
    const p = url.pathname, q = url.searchParams
    const at = p.match(/^\/api\/sessions\/([^/]+)(?:\/([^/]+))?$/)
    if (p === '/api/sessions/preview-url-history') return json({ urls: [], entries: [] })
    if (at) return sessionPart(decodeURIComponent(at[1]), at[2] ?? '', q) ?? json({ error: 'not found' }, 404)
    if (/^\/api\/machines\/[^/]+\/claude-accounts$/.test(p)) return json(accounts)
    if (/^\/api\/machines\/[^/]+\/codex-credentials$/.test(p)) return json({ current: { exists: false, activeProfileId: null, summary: null }, profiles: [] })
    switch (p) {
        case '/api/sessions': return json({ sessions: [] })
        case '/api/machines': return json({ machines: [machine] })
        case '/api/tasks': return json({ tasks: [] })
        case '/api/usage/overview': return json({ success: true, overview: usage })
        case '/api/reports/domain': return json({ settings: { value: 'https://reports.example.com', source: 'default', envOverride: false } })
        case '/api/settings/experimental': return json({ settings: flags })
        case '/api/memory': return json({ memory: notes })
        case '/api/gallery': return json({ items: gallery })
        case '/api/gallery/candidates': return json({ candidates: [] })
        case '/api/gallery/candidates/buckets': return json({ buckets: [] })
        case '/api/voice/dictation': return json({ available: false })
        case '/api/companion/journal': return json({ entries: [] })
        default: return json({ error: 'not in the demo' }, 404)
    }
}

function write(url: URL, body: Record<string, unknown> | null): Answer {
    const p = url.pathname
    if (p === '/api/auth' || p === '/api/bind') return json({ token: 'demo-token', user: { id: 1, firstName: 'Sam', username: 'sam' } })
    if (/^\/api\/machines\/[^/]+\/claude-accounts$/.test(p) && body?.pool) { accounts = { ...accounts, pool: body.pool as typeof accounts.pool, revision: `rev-${Date.now()}` }; return json(accounts) }
    if (/^\/api\/machines\/[^/]+$/.test(p)) return json({ ok: true, machine })
    if (p === '/api/settings/experimental') { Object.assign(flags, body); return json({ settings: { ...flags } }) }
    if (p === '/api/memory') { notes = { ...notes, ...(typeof body?.content === 'string' ? { content: body.content } : {}), version: String(Date.now()) }; return json({ memory: notes }) }
    if (p === '/api/companion/journal') return json({ saved: 0 })
    return no()
}

/** The event stream: open and quiet. */
class QuietEventSource extends EventTarget {
    static readonly CONNECTING = 0
    static readonly OPEN = 1
    static readonly CLOSED = 2
    readyState = 0
    onopen: ((e: Event) => void) | null = null
    onmessage: ((e: MessageEvent) => void) | null = null
    onerror: ((e: Event) => void) | null = null
    readonly withCredentials = false
    constructor(readonly url: string) {
        super()
        setTimeout(() => { if (this.readyState === 2) return; this.readyState = 1; const e = new Event('open'); this.onopen?.(e); this.dispatchEvent(e) }, 30)
    }
    close() { this.readyState = 2 }
}

export function installDemoServer() {
    const realFetch = window.fetch.bind(window)
    window.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url, window.location.href)
        if (url.origin !== window.location.origin || !url.pathname.startsWith('/api/')) return realFetch(input, init)
        const method = String(init?.method ?? (input instanceof Request ? input.method : 'GET')).toUpperCase()
        let body: Record<string, unknown> | null = null
        if (typeof init?.body === 'string') { try { body = JSON.parse(init.body) as Record<string, unknown> } catch { body = null } }
        const answer = method === 'GET' ? read(url) : write(url, body)
        await new Promise((done) => setTimeout(done, 80))
        return new Response(JSON.stringify(answer.body), { status: answer.status, headers: { 'content-type': 'application/json' } })
    }
    window.EventSource = QuietEventSource as unknown as typeof EventSource
}
