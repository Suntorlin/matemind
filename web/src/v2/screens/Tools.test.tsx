import { beforeEach, describe, expect, it, vi } from 'vitest'
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { ApiError } from '@/api/client'
import { encodeBase64 } from '@/lib/utils'
import { renderAt } from '../testing/renderPage'

type Handler = (payload?: unknown) => void
/** A socket that says only what a test makes it say. */
const net = vi.hoisted(() => ({ sockets: [] as { on: Record<string, Handler>; sent: [string, Record<string, unknown>][]; connected: boolean; say: (event: string, data?: object) => void }[] }))
vi.mock('socket.io-client', () => ({
    io: () => {
        const on: Record<string, Handler> = {}, sent: [string, Record<string, unknown>][] = []
        const s = {
            on: (e: string, f: Handler) => { on[e] = f }, emit: (e: string, d: Record<string, unknown>) => { sent.push([e, d]) }, connected: false, auth: {},
            connect() { s.connected = true; on.connect?.() }, disconnect() { s.connected = false }, removeAllListeners() { for (const k of Object.keys(on)) delete on[k] },
        }
        net.sockets.push({ on, sent, get connected() { return s.connected }, say: (e, d = {}) => on[e]?.(e === 'disconnect' ? 'transport close' : { terminalId: sent.find(([x]) => x === 'terminal:create')?.[1].terminalId, ...d }) })
        return s
    },
}))
const xterm = vi.hoisted(() => ({ out: '', type: (_: string) => {}, mounts: 0 }))
vi.mock('../kit/Terminal', async () => {
    const { useEffect } = await import('react')
    return { default: (p: { onMount: (t: object) => void; onResize: (c: number, r: number) => void }) => {
        useEffect(() => { xterm.mounts += 1; p.onMount({ write: (t: string) => { xterm.out += t }, onData: (f: (t: string) => void) => { xterm.type = f; return { dispose() {} } }, focus() {} }); p.onResize(0, 0); p.onResize(80, 24) }, []) // eslint-disable-line react-hooks/exhaustive-deps
        return <div data-testid="screen" />
    } }
})
vi.mock('../kit/Diff', () => ({ default: (p: { before: string; after: string; diff: string; language: string }) => <pre data-testid="diff">{JSON.stringify([p.language, p.before, p.after, p.diff])}</pre> }))
vi.mock('../kit/Code', () => ({ default: (p: { text: string }) => <pre data-testid="code">{p.text}</pre> }))
const app = vi.hoisted(() => ({ api: null as unknown }))
vi.mock('@/lib/app-context', () => ({ useAppContext: () => { if (!app.api) throw new Error('no app'); return { api: app.api, token: 't', baseUrl: 'http://hub' } } }))

const session = (over: object = {}) => ({ session: { id: 's1', active: true, metadata: { path: '/work/site', host: 'h' }, previewUrl: null, ...over } })
const STATUS = '# branch.head main\n1 .M N... 100644 100644 100644 aaaa aaaa src/a.ts\n1 A. N... 000000 100644 100644 0000 bbbb src/new.ts\n? notes.md'
const ok = (stdout: string) => ({ success: true, stdout })
function open(path: string, over: object = {}) {
    const api = {
        getSession: vi.fn(async () => session()), hubUrl: (p: string) => p,
        listSessionDirectory: vi.fn(async (_id: string, dir: string) => ({ success: true, entries: dir ? [{ name: 'a.ts', type: 'file' }] : [{ name: 'src', type: 'directory' }, { name: 'README.md', type: 'file' }] })),
        searchSessionFiles: vi.fn(async () => ({ success: true, files: [{ fileName: 'a.ts', filePath: 'src', fullPath: 'src/a.ts', fileType: 'file' }, { fileName: 'src', filePath: '', fullPath: 'src', fileType: 'folder' }] })),
        readSessionFile: vi.fn(async () => ({ success: true, content: encodeBase64('const a = 2\n') })),
        getGitStatus: vi.fn(async () => ok(STATUS)), getGitDiffNumstat: vi.fn(async (_: string, staged: boolean) => ok(staged ? '9\t0\tsrc/new.ts' : '3\t1\tsrc/a.ts')),
        getGitDiffFile: vi.fn(async () => ok('--- a/src/a.ts\n+++ b/src/a.ts\n@@ -1 +1 @@\n-const a = 1\n+const a = 2')), readGitSnapshot: vi.fn(async () => ({ success: true, content: encodeBase64('const a = 1\n') })),
        getPreviewUrlHistory: vi.fn(async () => ({ urls: ['http://localhost:4000/'] })), setSessionPreviewUrl: vi.fn(async (_: string, url: string | null) => ({ ok: true, previewUrl: url })), ...over,
    }
    app.api = api
    return { api, ...renderAt(path) }
}
const socket = async () => { await waitFor(() => expect(net.sockets.at(-1)?.sent.length).toBeGreaterThan(0)); return net.sockets.at(-1)! }
const state = () => screen.getByText((_, el) => el?.getAttribute('role') === 'status' && !!el.closest('.m-term')).textContent
beforeEach(() => { net.sockets.length = 0; xterm.out = ''; xterm.mounts = 0; app.api = null })

describe('终端', () => {
    it('opens once with the size of the screen; shows what comes and sends what is typed', async () => {
        open('/tools/s1')
        const s = await socket()
        expect(s.sent[0]).toEqual(['terminal:create', { sessionId: 's1', terminalId: expect.any(String), cols: 80, rows: 24 }])
        expect(state()).toBe('正在连')
        act(() => { s.say('terminal:ready') })
        expect(state()).toBe('连着')
        act(() => { s.say('terminal:output', { data: '$ ' }); s.say('terminal:output', { terminalId: 'other', data: 'no' }); xterm.type('ls\r') })
        expect(xterm.out).toBe('$ ')
        expect(s.sent.at(-1)).toEqual(['terminal:write', { terminalId: s.sent[0]![1].terminalId, data: 'ls\r' }])
        expect(s.sent.filter(([e]) => e === 'terminal:create')).toHaveLength(1)
    })
    it('the keys of the phone: Esc, and Ctrl for the next key only', async () => {
        open('/tools/s1')
        const s = await socket(), last = () => s.sent.at(-1)![1].data
        expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Esc' }).disabled).toBe(true)
        act(() => { s.say('terminal:ready') })
        fireEvent.click(screen.getByRole('button', { name: 'Esc' }))
        expect(last()).toBe('\x1b')
        fireEvent.click(screen.getByRole('button', { name: 'Ctrl' }))
        expect(screen.getByRole('button', { name: 'Ctrl' }).getAttribute('aria-pressed')).toBe('true')
        act(() => { xterm.type('c') })
        expect(last()).toBe('\x03')
        act(() => { xterm.type('c') })
        expect(last()).toBe('c')
        const slash = screen.getByRole('button', { name: '斜杠' })
        fireEvent.touchStart(slash, { touches: [{ clientX: 1, clientY: 1 }] }); fireEvent.touchEnd(slash)
        expect(last()).toBe('/')
    })
    it('a line that breaks says so and connects again; one that ends can be opened again', async () => {
        open('/tools/s1')
        const s = await socket()
        act(() => { s.say('terminal:ready'); s.say('disconnect') })
        expect(state()).toBe('断开了，正在重新连')
        act(() => { s.on.connect!(); s.say('terminal:ready') })
        expect(state()).toBe('连着')
        act(() => { s.say('terminal:exit', { code: 0, signal: null }) })
        expect(state()).toBe('终端结束了')
        const before = s.sent.filter(([e]) => e === 'terminal:create').length
        fireEvent.click(screen.getByRole('button', { name: '再开一个' }))
        expect(s.sent.filter(([e]) => e === 'terminal:create')).toHaveLength(before + 1)
    })
    it('nobody is there: it says so, without a spinner, a code or a socket', async () => {
        open('/tools/s1', { getSession: async () => session({ active: false }) })
        await screen.findByText('员工没开着，终端打不开')
        expect(net.sockets).toHaveLength(0)
    })
    it('the hub says he is gone: the same words, not its own', async () => {
        open('/tools/s1')
        const s = await socket()
        act(() => { s.say('terminal:error', { message: 'CLI is not connected for this session.' }) })
        expect(state()).toBe('员工没开着，终端打不开')
        expect(screen.getByRole('button', { name: '再试一次' })).toBeTruthy()
    })
    it('it goes on behind the files and an open file', async () => {
        const { router } = open('/tools/s1')
        const s = await socket()
        act(() => { s.say('terminal:ready') })
        fireEvent.click(screen.getByRole('radio', { name: '文件' }))
        fireEvent.click(await screen.findByRole('link', { name: 'README.md' }))
        await screen.findByTestId('code')
        act(() => { router.history.back() })
        await waitFor(() => expect(router.state.location.href).toBe('/tools/s1?t=files'))
        fireEvent.click(screen.getByRole('radio', { name: '终端' }))
        await waitFor(() => expect(state()).toBe('连着'))
        expect([xterm.mounts, net.sockets.length, s.connected]).toEqual([1, 1, true])
    })
    it('pasting puts the words in; when the browser does not allow it there is a box', async () => {
        const readText = vi.fn(async () => 'git status')
        Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { readText } })
        open('/tools/s1')
        const s = await socket()
        act(() => { s.say('terminal:ready') })
        fireEvent.click(screen.getByRole('button', { name: '粘贴' }))
        await waitFor(() => expect(s.sent.at(-1)![1].data).toBe('git status'))
        readText.mockRejectedValueOnce(new Error('blocked'))
        fireEvent.click(screen.getByRole('button', { name: '粘贴' }))
        const box = await screen.findByRole('dialog', { name: '粘贴到终端' })
        fireEvent.change(within(box).getByRole('textbox'), { target: { value: 'pwd' } })
        fireEvent.click(within(box).getByRole('button', { name: '放进去' }))
        expect(s.sent.at(-1)![1].data).toBe('pwd')
    })
})

describe('文件', () => {
    it('a folder is read when it opens; a file has its own address', async () => {
        const { api, router } = open('/tools/s1?t=files')
        const folder = await screen.findByRole('button', { name: 'src' })
        expect(api.listSessionDirectory).toHaveBeenCalledTimes(1)
        fireEvent.click(folder)
        fireEvent.click(await screen.findByRole('link', { name: 'a.ts' }))
        expect((await screen.findByTestId('code')).textContent).toBe('const a = 2\n')
        expect(router.state.location.search).toEqual({ t: 'files', f: 'src/a.ts' })
        expect(api.getGitDiffFile).not.toHaveBeenCalled()
        expect(net.sockets).toHaveLength(0)
    })
    it('the search asks once the typing stops, and lists files only', async () => {
        const { api } = open('/tools/s1?t=files')
        const box = await screen.findByLabelText('找文件')
        for (const v of ['a', 'a.', 'a.t']) fireEvent.change(box, { target: { value: v } })
        const list = await screen.findByRole('list', { name: '找到的文件' })
        expect(within(list).getAllByRole('link').map((a) => a.getAttribute('href'))).toEqual(['/tools/s1?t=files&f=src%2Fa.ts'])
        expect(api.searchSessionFiles.mock.calls).toEqual([['s1', 'a.t', 200]])
    })
    it('a file whose name is a number opens', async () => {
        const { api } = open('/tools/s1?t=files&f=%222026%22')
        await screen.findByTestId('code')
        expect(api.readSessionFile).toHaveBeenCalledWith('s1', '2026')
    })
    it('what is no text says so', async () => {
        open('/tools/s1?t=files&f=a.bin', { readSessionFile: async () => ({ success: true, content: btoa('\0\x01\x02') }) })
        await screen.findByText('这不是文字，下载后再看')
    })
    it('nobody is there: 文件 and 改动 say so too', async () => {
        const off = { success: false, error: 'RPC handler not registered: s1:listDirectory' }
        open('/tools/s1?t=files', { listSessionDirectory: async () => off, getGitStatus: async () => off })
        await screen.findByText('员工没开着，文件读不到')
        fireEvent.click(screen.getByRole('radio', { name: '改动' }))
        await screen.findByText('员工没开着，改动读不到')
        expect(document.body.textContent).not.toMatch(/RPC/)
    })
    it('a session that is gone', async () => {
        open('/tools/s1?t=files', { getSession: async () => { throw new ApiError('HTTP 404', 404) } })
        await screen.findByText('找不到这里了')
    })
})

describe('改动', () => {
    it('two lists with the lines of each file; a file opens on its changes, and on its text', async () => {
        const { api } = open('/tools/s1?t=changes')
        const work = await screen.findByRole('list', { name: '没暂存的' })
        expect(within(work).getAllByRole('link').map((a) => a.textContent)).toEqual(['a.tssrc+3−1改了', 'notes.md新文件'])
        expect(within(screen.getByRole('list', { name: '已暂存，下次提交' })).getByRole('link').getAttribute('href')).toBe('/tools/s1?t=changes&f=src%2Fnew.ts&s=staged')
        fireEvent.click(within(work).getByRole('link', { name: /a\.ts/ }))
        const diff = JSON.parse((await screen.findByTestId('diff')).textContent!)
        expect(diff.slice(0, 3)).toEqual(['typescript', 'const a = 1\n', 'const a = 2\n'])
        expect(diff[3]).toContain('+const a = 2')
        expect(api.getGitDiffFile).toHaveBeenCalledWith('s1', 'src/a.ts', false)
        fireEvent.click(screen.getByRole('radio', { name: '全文' }))
        expect((await screen.findByTestId('code')).textContent).toBe('const a = 2\n')
    })
    it('staged changes are the index against the last commit', async () => {
        const { api } = open('/tools/s1?t=changes&f=src%2Fa.ts&s=staged')
        await screen.findByTestId('diff')
        expect(api.readGitSnapshot.mock.calls.map((c) => (c as unknown as string[])[2])).toEqual(['head', 'index'])
    })
    it('no Git, and nothing changed', async () => {
        open('/tools/s1?t=changes', { getGitStatus: async () => ({ success: false, error: 'Not a git repository and no nested git repositories were found' }) })
        await screen.findByText('这个文件夹没有用 Git。')
    })
})

describe('预览', () => {
    it('opens an address without http, keeps it, and offers the old ones; no switch is asked for', async () => {
        const { api } = open('/tools/s1?t=preview')
        const box = await screen.findByLabelText('网址')
        fireEvent.change(box, { target: { value: 'localhost:3000' } })
        fireEvent.click(screen.getByRole('button', { name: '打开' }))
        expect((await screen.findByTitle('预览')).getAttribute('src')).toBe('http://localhost:3000/')
        expect(api.setSessionPreviewUrl).toHaveBeenCalledWith('s1', 'http://localhost:3000/')
        fireEvent.change(box, { target: { value: 'ftp://x' } })
        fireEvent.click(screen.getByRole('button', { name: '打开' }))
        expect((await screen.findByRole('alert')).textContent).toContain('只能用 http 或 https')
        fireEvent.click(screen.getByRole('button', { name: /^以前打开过的/ }))
        fireEvent.click(screen.getByRole('option', { name: 'localhost:4000' }))
        await waitFor(() => expect(screen.getByTitle('预览').getAttribute('src')).toBe('http://localhost:4000/'))
    })
    it('works while nobody is there', async () => {
        open('/tools/s1?t=preview', { getSession: async () => session({ active: false, previewUrl: 'http://localhost:5000/' }) })
        expect((await screen.findByTitle('预览')).getAttribute('src')).toBe('http://localhost:5000/')
    })
})

describe('the way in', () => {
    it('an item has it in 更多 only when a session is behind it', async () => {
        const { createMockSource } = await import('../api/mock')
        const base = createMockSource({ latency: 0 }), item = (await base.items()).items[0]!
        const talk = async (sessionId: string | null) => ({ ...(await base.conversation(item.id)), itemId: item.id, sessionId })
        app.api = null
        const { router } = renderAt(`/items/${item.id}`, { conversation: () => talk('s9') })
        fireEvent.click(await screen.findByRole('button', { name: '更多' }))
        fireEvent.click(await screen.findByRole('menuitem', { name: '终端和文件' }))
        await waitFor(() => expect(router.state.location.pathname).toBe('/tools/s9'))
    })
    it('and not without one', async () => {
        const { createMockSource } = await import('../api/mock')
        const base = createMockSource({ latency: 0 }), item = (await base.items()).items[0]!
        renderAt(`/items/${item.id}`, { conversation: async () => ({ ...(await base.conversation(item.id)), itemId: item.id, sessionId: null }) })
        fireEvent.click(await screen.findByRole('button', { name: '更多' }))
        await screen.findByRole('menuitem', { name: '重命名' })
        expect(screen.queryByRole('menuitem', { name: '终端和文件' })).toBeNull()
    })
    it('运行情况 has it on a line with a session', async () => {
        const kid = (sessionId: string | null) => [{ id: 'k', kind: '对话' as const, employeeId: 'qh', text: '主对话', last: '', time: '', sessionId }]
        const line = (id: string, sessionId: string | null) => ({ itemId: id, title: `事 ${id}`, employeeId: 'qh', state: 'busy' as const, now: '在做', kids: kid(sessionId) })
        const { router } = renderAt('/me/runtime', { recentEvents: async () => [], runtime: async () => ({ summary: '', stuck: null, last24h: '', tree: [line('a', 's7'), line('b', null)] }) })
        await screen.findByText('事 a')
        const links = screen.getAllByRole('button', { name: '终端和文件 ›', hidden: true })
        expect(links).toHaveLength(1)
        fireEvent.click(links[0]!)
        await waitFor(() => expect(router.state.location.pathname).toBe('/tools/s7'))
    })
})
