import type { CompanionReply, CompanionDecision } from '@matemind/protocol'
import { Dialog } from '@/components/ui/dialog'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { I18nProvider } from '@/lib/i18n-context'
import { CompanionSession } from './session'
import { VoiceRoom } from './VoiceCompanion'
import { capture, speak } from './audio'

vi.mock('./audio', async (importOriginal) => ({
    ...await importOriginal<typeof import('./audio')>(),
    capture: vi.fn(),
    speak: vi.fn()
}))

function setup(standalone = false) {
    const api = {
        resolveCompanion: vi.fn(async (_input: CompanionDecision, _signal: AbortSignal): Promise<CompanionReply> => ({ text: '未提交' })),
        askCompanion: vi.fn(async (_question: string, _history: { question: string; reply: string }[], _signal: AbortSignal): Promise<CompanionReply> => ({ text: '自然对话回答' })),
        getTasks: vi.fn(async () => ({ tasks: [] })),
        getSessions: vi.fn(async () => ({ sessions: [] })),
        getTask: vi.fn(async () => { throw Error() }),
        getSession: vi.fn(async () => { throw Error() }),
        getDictationStatus: vi.fn(async () => ({ available: true })),
        transcribeAudio: vi.fn(async () => ({ text: '现在有多少个会话在工作？' })),
        voiceRoomFetch: vi.fn(async (_path: string, _init: RequestInit) => new Response(null, { status: 404 }))
    }
    const room = <VoiceRoom legacy api={api} scope={{ kind: 'overview' }} standalone={standalone} close={vi.fn()} />
    const view = render(<I18nProvider>{standalone ? room : <Dialog open>{room}</Dialog>}</I18nProvider>)
    return { api, view }
}
const click = (name: string) => fireEvent.click(screen.getByRole('button', { name }))
function toggle(name: string) {
    click('对话设置')
    fireEvent.click(screen.getByRole('switch', { name }))
    click('完成')
}
async function submit(text: string) {
    if (!screen.queryByRole('textbox')) click('打字')
    fireEvent.change(screen.getByRole('textbox'), { target: { value: text } })
    await act(async () => { click('提问') })
}
beforeEach(() => {
    localStorage.setItem('matemind-lang', 'zh-CN')
    vi.mocked(capture).mockResolvedValue(new Blob(['audio']))
    vi.mocked(speak).mockResolvedValue(undefined)
})
afterEach(() => {
    cleanup()
    vi.useRealTimers()
    localStorage.clear()
    vi.resetAllMocks()
})

describe('voice interaction', () => {
    it('keeps switches, prompts, typing and source off the opening screen; details never re-query', async () => {
        const { api } = setup(true)
        expect(screen.getAllByRole('button')).toHaveLength(5)
        expect(screen.queryByRole('textbox')).toBeNull()
        expect(screen.queryByRole('switch')).toBeNull()
        click('打字')
        expect(screen.getByRole('textbox')).toHaveFocus()
        await submit('你在什么环境上运行？')
        expect(screen.getByText('自然对话回答')).toBeVisible()
        expect(screen.queryByText('你在什么环境上运行？')).toBeNull()
        click('详情')
        expect(screen.getByText('你在什么环境上运行？')).toBeVisible()
        expect(screen.getByText(/未查工作记录/)).toBeVisible()
        click('收起')
        expect(api.askCompanion).toHaveBeenCalledOnce()
        expect(capture).not.toHaveBeenCalled()
    })
    it('shows one quiet cue only if the answer is slow, then removes it on cancellation', async () => {
        vi.useFakeTimers()
        const { api } = setup(true)
        api.askCompanion.mockReturnValue(new Promise(() => {}))
        await submit('你在哪里运行？')
        act(() => vi.advanceTimersByTime(899))
        expect(screen.queryByText('稍等一下…')).toBeNull()
        act(() => vi.advanceTimersByTime(2000))
        expect(screen.getAllByText('稍等一下…')).toHaveLength(1)
        expect(speak).not.toHaveBeenCalled()
        click('取消')
        act(() => vi.advanceTimersByTime(3000))
        expect(screen.queryByText('稍等一下…')).toBeNull()
        expect(api.askCompanion.mock.calls[0][2].aborted).toBe(true)
    })
    it('only expands work records on request and keeps risk and target visible when confirming', async () => {
        const { api } = setup(true)
        const receipt = { area: 'people', title: '数字员工', operation: 'list', outcome: 'read', via: 'shortcut',
            callId: 'abc', at: Date.now(), rows: [{ label: '示例员工', detail: '在岗' }] } as const
        api.askCompanion.mockResolvedValueOnce({ text: '一位在岗。', receipt: { ...receipt, rows: [...receipt.rows] } })
        await submit('数字员工')
        expect(screen.queryByText(/示例员工/)).toBeNull()
        click('查看依据')
        expect(screen.getByText(/示例员工/)).toBeVisible()
        expect(screen.getByText(/Matemind 已查到/)).toBeVisible()
        api.askCompanion.mockResolvedValueOnce({ text: '请核对。', receipt: {
            ...receipt, operation: 'resume', outcome: 'confirm', confirmation: 'one',
            rows: [{ label: '恢复员工', detail: '示例员工' }, { label: '影响', detail: '可能产生费用。' }]
        } })
        await submit('恢复第一位员工')
        expect(screen.getByText('可能产生费用。')).toBeVisible()
        expect(screen.getByText('示例员工')).toBeVisible()
        expect(screen.queryByRole('textbox')).toBeNull()
        expect(screen.getByText(/30 秒/)).toBeVisible()
        expect(api.resolveCompanion).not.toHaveBeenCalled()
        click('放弃草案')
        await waitFor(() => expect(api.resolveCompanion).toHaveBeenCalledWith(
            { confirmation: 'one', decision: 'cancel' }, expect.any(AbortSignal)))
    })
    it('shows the same H01 without WebGL on the standalone page; touching its face never starts a query or a recording', () => {
        const { api } = setup(true)
        expect(screen.getByRole('main')).toBeVisible()
        const face = screen.getByRole('button', { name: '查看小哈的语音状态' })
        expect(face).toHaveAttribute('data-renderer', '2d')
        fireEvent.click(face)
        expect(face).toHaveAttribute('aria-pressed', 'true')
        expect(face).toHaveTextContent('等你开口')
        click('显示小哈的表情')
        expect(face).toHaveAttribute('aria-pressed', 'false')
        expect(capture).not.toHaveBeenCalled()
        expect(api.getSessions).not.toHaveBeenCalled()
        expect(api.getDictationStatus).not.toHaveBeenCalled()
    })
    it('changes face on mic readiness and actual speech start, then rests on interruption', async () => {
        let finish!: () => void
        let start!: () => void
        let end!: () => void
        vi.mocked(capture).mockImplementationOnce(async (_signal, ready, meter) => {
            return new Promise<Blob>(resolve => {
                finish = () => resolve(new Blob(['voice']))
                ready(finish)
                meter(0.8)
            })
        })
        vi.mocked(speak).mockImplementationOnce(async (_text, _signal, onStart) => {
            start = onStart
            await new Promise<void>(resolve => { end = resolve })
        })
        setup()
        const face = screen.getByRole('button', { name: '查看小哈的语音状态' })
        click('开始说话')
        await waitFor(() => expect(face).toHaveAttribute('data-h01', 'listening'))
        click('说完了')
        await waitFor(() => expect(speak).toHaveBeenCalledOnce())
        expect(face).toHaveAttribute('data-h01', 'thinking')
        act(() => start())
        expect(face).toHaveAttribute('data-h01', 'speaking')
        click('停止朗读')
        expect(face).toHaveAttribute('data-h01', 'idle')
        await act(async () => end())
        expect(face).toHaveAttribute('data-h01', 'idle')
    })
    it('never records on open; a spoken query fetches current state and speaks once', async () => {
        const { api } = setup()
        expect(capture).not.toHaveBeenCalled()
        click('开始说话')
        expect(await screen.findByText(/0 个在线会话/)).toBeVisible()
        expect(api.transcribeAudio).toHaveBeenCalledOnce()
        expect(api.getSessions).toHaveBeenCalledOnce()
        expect(speak).toHaveBeenCalledOnce()
        expect(vi.mocked(speak).mock.calls[0][0]).toContain('0 个正在思考')
        expect(api.getTask).not.toHaveBeenCalled()
    })
    it('discards late transcripts after closing and stops the active capture', async () => {
        const { view, api } = setup()
        let resolve!: (value: { text: string }) => void
        api.transcribeAudio.mockReturnValue(new Promise(done => { resolve = done }))
        click('开始说话')
        await waitFor(() => expect(api.transcribeAudio).toHaveBeenCalledOnce())
        const signal = vi.mocked(capture).mock.calls[0][0]
        view.unmount()
        expect(signal.aborted).toBe(true)
        await act(async () => resolve({ text: '现在怎么样' }))
        expect(api.getSessions).not.toHaveBeenCalled()
        expect(speak).not.toHaveBeenCalled()
    })
    it('interrupts synthesis before the next mic opens; no stale completion restarts it', async () => {
        let complete!: () => void
        vi.mocked(speak).mockImplementationOnce(() => new Promise(done => { complete = done }))
        setup()
        click('开始说话')
        await waitFor(() => expect(speak).toHaveBeenCalledOnce())
        const signal = vi.mocked(speak).mock.calls[0][1]
        vi.mocked(capture).mockImplementationOnce(async () => {
            expect(signal.aborted).toBe(true)
            return new Blob(['again'])
        })
        click('打断并追问')
        await waitFor(() => expect(speak).toHaveBeenCalledTimes(2))
        await act(async () => complete())
        expect(capture).toHaveBeenCalledTimes(2)
    })
    it('only loops after opt-in and a spoken stop never calls the work port again', async () => {
        const { api } = setup()
        api.transcribeAudio.mockResolvedValueOnce({ text: '现在怎么样' }).mockResolvedValueOnce({ text: '停' })
        toggle('连续对话')
        click('开始说话')
        await waitFor(() => expect(capture).toHaveBeenCalledTimes(2))
        expect(speak).toHaveBeenCalledOnce()
        expect(api.getSessions).toHaveBeenCalledOnce()
    })
    it('typed questions and muted speech never start audio playback', async () => {
        const { api } = setup()
        await submit('现在怎么样？')
        await waitFor(() => expect(api.getSessions).toHaveBeenCalledOnce())
        expect(capture).not.toHaveBeenCalled()
        toggle('朗读回答')
        click('切换到语音')
        click('开始说话')
        await waitFor(() => expect(api.getSessions).toHaveBeenCalledTimes(2))
        expect(speak).not.toHaveBeenCalled()
    })
    it('offlining clears the old answer', async () => {
        setup()
        await submit('现在怎么样？')
        await screen.findByText(/0 个在线会话/)
        fireEvent(window, new Event('offline'))
        expect(screen.queryByText(/0 个在线会话/)).toBeNull()
    })
})

describe('H01 open conversation', () => {
    it('remembers completed voice replies once, not stopped playback or replays', async () => {
        const { api } = setup(true)
        api.transcribeAudio.mockResolvedValueOnce({ text: '说个故事' }).mockResolvedValueOnce({ text: '你叫什么名字' })
        vi.mocked(speak).mockImplementationOnce(async (_, signal, start) => {
            start()
            await new Promise<void>(resolve => signal.addEventListener('abort', () => resolve()))
        })
        click('开始说话')
        await screen.findByRole('button', { name: '打断并追问' })
        click('打断并追问')
        await waitFor(() => expect(speak).toHaveBeenCalledTimes(2))
        expect(api.askCompanion.mock.calls[1][1]).toEqual([])
        await act(async () => { click('朗读回答') })
        await submit('再说一次')
        expect(api.askCompanion.mock.calls[2][1]).toEqual([{ question: '你叫什么名字', reply: '自然对话回答' }])
    })

    it('does not mistake the runtime question for a previous pending request, even with speech turned off', async () => {
        const { api } = setup(true)
        toggle('朗读回答')
        api.askCompanion.mockResolvedValueOnce({ text: '工作台里暂时没有等你处理的事。', receipt: {
            area: 'attention', title: '工作台 · 需要你', operation: 'list', outcome: 'read', via: 'shortcut',
            callId: 'queue', at: Date.now(), rows: [], cursor: 'prior'
        } })
        await submit('要我做什么？')
        await screen.findByText(/暂时没有等你处理/)
        expect(api.askCompanion).toHaveBeenCalledWith('要我做什么？', [], expect.any(AbortSignal), 'muted')
        const q = '嗯，你能够读？你在运行在哪个环境上呢？'
        await submit(q)
        await screen.findByText('自然对话回答')
        expect(api.askCompanion).toHaveBeenCalledWith(q, [], expect.any(AbortSignal), 'muted', { cursor: 'prior' })
        expect(api.getSessions).not.toHaveBeenCalled()
        expect(speak).not.toHaveBeenCalled()
        await submit('那手机呢？')
        expect(api.askCompanion).toHaveBeenLastCalledWith('那手机呢？',
            [{ question: q, reply: '自然对话回答' }], expect.any(AbortSignal), 'muted')
        await submit('哪些会话在工作？')
        expect(api.getSessions).toHaveBeenCalledTimes(1)
    })
    it('keeps the last four pairs, never sends work details and clears history on disconnect', async () => {
        const { api } = setup(true)
        for (let i = 0; i < 6; i++) {
            await submit('用一句话说说数字' + i)
            await waitFor(() => expect(api.askCompanion).toHaveBeenCalledTimes(i + 1))
        }
        expect(api.askCompanion).toHaveBeenLastCalledWith('用一句话说说数字5',
            [1, 2, 3, 4].map(i => ({ question: '用一句话说说数字' + i, reply: '自然对话回答' })), expect.any(AbortSignal), 'text')
        fireEvent(window, new Event('offline'))
        await submit('刚才说了什么？')
        expect(api.askCompanion).toHaveBeenLastCalledWith('刚才说了什么？', [], expect.any(AbortSignal), 'text')
    })
    it('cancels a pending model response on close and never reads the late result aloud', async () => {
        const { api, view } = setup()
        let finish!: (answer: { text: string }) => void
        api.askCompanion.mockReturnValue(new Promise(resolve => { finish = resolve }))
        api.transcribeAudio.mockResolvedValueOnce({ text: '说一个冷笑话' })
        click('开始说话')
        await waitFor(() => expect(api.askCompanion).toHaveBeenCalledOnce())
        const call = vi.mocked(api.askCompanion).mock.calls[0]
        view.unmount()
        expect(call[2].aborted).toBe(true)
        await act(async () => finish({ text: 'late' }))
        expect(speak).not.toHaveBeenCalled()
    })
    it('speaks a real model turn, resumes capture if requested and reports a disconnected model honestly', async () => {
        const { api } = setup()
        api.transcribeAudio.mockResolvedValueOnce({ text: '你好小哈' }).mockResolvedValueOnce({ text: '你是谁' })
        api.askCompanion.mockResolvedValueOnce({ text: '我叫小哈。' }).mockRejectedValueOnce(new Error())
        toggle('连续对话')
        click('开始说话')
        await screen.findByText(/小哈暂时没回应/)
        expect(capture).toHaveBeenCalledTimes(2)
        expect(speak).toHaveBeenCalledOnce()
        expect(api.getSessions).not.toHaveBeenCalled()
    })
})

describe('voice plus tools', () => {
    const plan: CompanionReply = {
        text: '需要确认。',
        receipt: { area: 'tasks', title: '任务', operation: 'create', outcome: 'confirm', via: 'model',
            callId: 'call-1', at: Date.now(), cursor: 'one', confirmation: 'one', rows: [{ label: '任务', detail: '核对报告' }] }
    }

    it('allows a spoken interruption only after opt-in and real playout; sends the already buffered utterance once', async () => {
        const { api } = setup(true)
        expect(screen.queryByRole('switch', { name: '语音插话' })).toBeNull()
        click('对话设置')
        fireEvent.click(screen.getByRole('switch', { name: '连续对话' }))
        expect(screen.getByRole('switch', { name: '语音插话' })).toHaveAttribute('aria-checked', 'false')
        fireEvent.click(screen.getByRole('switch', { name: '语音插话' }))
        click('完成')
        const clip = new Blob(['question two'])
        let start!: () => void
        let detect!: () => void
        let finish!: () => void
        vi.mocked(speak).mockImplementationOnce(async (_text, signal, play) => {
            start = play
            await new Promise<void>(resolve => signal.addEventListener('abort', () => resolve()))
        })
        vi.mocked(capture).mockResolvedValueOnce(new Blob(['one'])).mockImplementationOnce(async (_, ready, _meter, monitor) => {
            monitor!.armed()
            return new Promise(resolve => {
                detect = () => ready(() => {})
                finish = () => resolve(clip)
            })
        })
        api.transcribeAudio.mockResolvedValueOnce({ text: '怎么放松一下' }).mockResolvedValueOnce({ text: '帮我创建任务，核对报告' })
        api.askCompanion.mockResolvedValueOnce({ text: '第一句话还没说完。' }).mockResolvedValueOnce(plan)
        click('开始说话')
        await waitFor(() => expect(speak).toHaveBeenCalledOnce())
        expect(capture).toHaveBeenCalledOnce()
        act(start)
        expect(await screen.findByText(/麦克风已开启/)).toBeVisible()
        act(detect)
        expect(screen.getByText('正在听')).toBeVisible()
        expect(screen.queryByText('怎么放松一下')).toBeNull()
        expect(screen.queryByText('第一句话还没说完。')).toBeNull()
        act(finish)
        await screen.findByText('需要确认。')
        expect(api.askCompanion.mock.calls[1][1]).toEqual([])
        expect(vi.mocked(speak).mock.calls[0][1].aborted).toBe(true)
        expect(api.transcribeAudio.mock.calls.at(1)?.at(0)).toBe(clip)
        expect(capture).toHaveBeenCalledTimes(2)
        expect(api.resolveCompanion).not.toHaveBeenCalled()
        expect(screen.getByText('核对报告')).toBeVisible()
        expect(screen.queryByRole('button', { name: '开始说话' })).toBeNull()
    })

    it('only sends the opaque reference after a button press, not speech or the draft text', async () => {
        const { api } = setup()
        api.askCompanion.mockResolvedValueOnce(plan)
        api.resolveCompanion.mockResolvedValueOnce({ text: '已回读。', receipt: { ...plan.receipt!, confirmation: undefined, outcome: 'verified' } })
        await submit('帮我创建任务，核对报告')
        await screen.findByText('需要确认。')
        expect(api.resolveCompanion).not.toHaveBeenCalled()
        click('确认提交')
        await screen.findByText('已回读。')
        expect(api.resolveCompanion).toHaveBeenCalledWith({ confirmation: 'one', decision: 'apply' }, expect.any(AbortSignal))
        expect(api.resolveCompanion).toHaveBeenCalledOnce()
        expect(screen.queryByRole('button', { name: '确认提交' })).toBeNull()
    })

    it('withdraws a proposal on a new question and never treats OK as permission', async () => {
        const { api } = setup()
        api.askCompanion.mockResolvedValueOnce(plan)
        const controller = new CompanionSession(api, { kind: 'overview' })
        await controller.run('帮我创建任务，核对报告')
        expect(controller.snapshot().turn?.receipt?.confirmation).toBe('one')
        await controller.run('好')
        expect(controller.snapshot().turn?.answer.text).toContain('没有执行操作')
        controller.reset()
        expect(api.resolveCompanion).toHaveBeenCalledWith({ confirmation: 'one', decision: 'cancel' }, expect.any(AbortSignal))
        expect(api.resolveCompanion).toHaveBeenCalledOnce()
    })

    it('reads checked results from a voice proposal and explains the same receipt without a second submission', async () => {
        const { api } = setup()
        api.transcribeAudio.mockResolvedValueOnce({ text: '创建任务：核对报告' })
        api.askCompanion.mockResolvedValueOnce(plan)
        api.resolveCompanion.mockResolvedValueOnce({ text: '已核对结果。', receipt: {
            ...plan.receipt!, confirmation: undefined, cursor: undefined, outcome: 'verified'
        } })
        click('开始说话')
        await screen.findByText('需要确认。')
        click('确认提交')
        await screen.findByText('已核对结果。')
        expect(vi.mocked(speak).mock.calls.map(args => args[0])).toEqual(['需要确认。', '已核对结果。'])
        await submit('依据呢？')
        await screen.findByText(/重新读取了同一条记录/)
        expect(api.askCompanion).toHaveBeenCalledOnce()
        expect(api.resolveCompanion).toHaveBeenCalledOnce()
    })

    it('preserves uncertainty on a lost decision response', async () => {
        const { api } = setup()
        api.askCompanion.mockResolvedValueOnce(plan)
        api.resolveCompanion.mockRejectedValueOnce(new Error('no response'))
        await submit('帮我创建任务，核对报告')
        await screen.findByText('需要确认。')
        click('确认提交')
        await screen.findByText(/未能核实提交结果/)
        expect(api.resolveCompanion).toHaveBeenCalledOnce()
        expect(screen.queryByRole('button', { name: '确认提交' })).toBeNull()
    })
})

describe('token refresh', () => {
    it('keeps the same room and its answer when the web app swaps its API client', async () => {
        const first = setup()
        await submit('你在什么环境上运行？')
        await screen.findByText('自然对话回答')
        const fresh = { ...first.api, askCompanion: vi.fn(async () => ({ text: '新客户端回答' })) }
        first.view.rerender(<I18nProvider><Dialog open><VoiceRoom legacy api={fresh} scope={{ kind: 'overview' }} close={vi.fn()} /></Dialog></I18nProvider>)
        expect(screen.getByText('自然对话回答')).toBeTruthy()
        await submit('再说一次你在哪里运行？')
        await screen.findByText('新客户端回答')
        expect(first.api.askCompanion).toHaveBeenCalledOnce()
    })
})

describe('brain room on every entry', () => {
    function brainSetup(open: boolean) {
        const voiceRoomFetch = vi.fn(async (path: string, _init: RequestInit) => path === '/api/voice/room'
            ? Response.json({ brain: open })
            : path === '/api/voice/live-token' ? Response.json({ name: 'auth_tokens/example' }) : new Response(null, { status: 404 }))
        const api = {
            resolveCompanion: vi.fn(), askCompanion: vi.fn(), getTasks: vi.fn(), getSessions: vi.fn(), getTask: vi.fn(),
            getSession: vi.fn(), getDictationStatus: vi.fn(), transcribeAudio: vi.fn(), voiceRoomFetch
        }
        render(<I18nProvider><Dialog open><VoiceRoom api={api as never} scope={{ kind: 'session', id: 's1' }} close={vi.fn()} /></Dialog></I18nProvider>)
        return { api, voiceRoomFetch }
    }

    it('opens the brain room by default: no typing, no single-turn model call', async () => {
        const startCall = vi.spyOn(CompanionSession.prototype, 'startCall').mockResolvedValue(undefined)
        const { api, voiceRoomFetch } = brainSetup(true)
        await waitFor(() => expect(voiceRoomFetch).toHaveBeenCalledWith('/api/voice/room', expect.anything()))
        expect(screen.queryByRole('button', { name: '打字' })).toBeNull()
        const start = screen.getByRole('button', { name: /同意并直连 Google/ })
        await waitFor(() => expect((start as HTMLButtonElement).disabled).toBe(false))
        await act(async () => { fireEvent.click(start) })
        expect(startCall).toHaveBeenCalledOnce()
        const options = startCall.mock.calls[0][0]
        expect(options.engine).toBe('brain')
        // The live token comes from this Hub, with the app login, not the preview marker.
        expect(await options.brain.ticket!(new AbortController().signal)).toBe('auth_tokens/example')
        expect(voiceRoomFetch).toHaveBeenCalledWith('/api/voice/live-token', expect.objectContaining({ method: 'POST' }))
        const init = voiceRoomFetch.mock.calls.find(c => c[0] === '/api/voice/live-token')![1]
        expect(new Headers(init.headers).get('x-companion-room')).toBe('brain')
        expect(new Headers(init.headers).get('authorization')).toBeNull()
        expect(api.askCompanion).not.toHaveBeenCalled()
        startCall.mockRestore()
    })

    it('says so when the Hub has no brain room, and does not start', async () => {
        const startCall = vi.spyOn(CompanionSession.prototype, 'startCall')
        const { api } = brainSetup(false)
        await screen.findByText('小哈的通话还没开通。')
        const start = screen.getByRole('button', { name: /同意并直连 Google/ }) as HTMLButtonElement
        expect(start.disabled).toBe(true)
        fireEvent.click(start)
        expect(startCall).not.toHaveBeenCalled()
        expect(api.askCompanion).not.toHaveBeenCalled()
        startCall.mockRestore()
    })
})
