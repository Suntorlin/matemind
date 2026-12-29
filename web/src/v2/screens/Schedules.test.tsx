import { describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { createHubSource } from '../api/hub'
import type { Schedule, ScheduleChange, ScheduleRun, ScheduleWas } from '../api/model'
import { SourceError, type DataSource } from '../api/source'
import { forgetKept } from '../kit'
import { renderAt } from '../testing/renderPage'
import { runParts } from './ScheduleDetail'

const plan = (id: string, over: Partial<Schedule> = {}): Schedule => ({ id, employeeId: 'qh', state: 'done', when: '每天 09:00', what: `任务 ${id}`, name: `12-19 · 任务 ${id}`, last: '还没做过', next: '明天 09:00', paused: false, section: 'later', kind: 'repeat', cron: '0 9 * * *', timezone: 'Asia/Tokyo', prompt: `完整内容 ${id}`, ...over })
/** A small hub: a change is in the list right after it. */
function hub(list: Schedule[], over: Partial<DataSource> = {}) {
    let rows = [...list], gone: Schedule[] = []
    const editSchedule = vi.fn(async (id: string, c: ScheduleChange) => { rows = rows.map((s) => (s.id === id ? { ...s, ...c, reports: c.reports ?? s.reports, what: c.name ?? s.what, employeeId: c.employeeId === undefined ? s.employeeId : c.employeeId ?? '' } : s)); return rows.find((s) => s.id === id)! })
    const deleteSchedule = vi.fn(async (id: string) => { gone = [...gone, ...rows.filter((s) => s.id === id)]; rows = rows.filter((s) => s.id !== id) })
    const restoreSchedule = vi.fn(async (id: string) => { const s = gone.find((x) => x.id === id)!; rows = [...rows, s]; return s })
    return { editSchedule, deleteSchedule, restoreSchedule, scheduleRuns: vi.fn(async () => [] as ScheduleRun[]), schedules: async () => ({ summary: '', failed: null, schedules: rows }), ...(over as object) }
}
const opened = async (id: string) => { fireEvent.click(await screen.findByText(`任务 ${id}`)); return screen.findByRole('dialog', { name: `任务 ${id}` }) }
const menuOf = async (id: string) => { fireEvent.contextMenu(await screen.findByText(`任务 ${id}`)); return screen.findByRole('menu') }
const undo = async () => fireEvent.click(await screen.findByRole('button', { name: '撤回' }))

describe('要汇报 or not', () => {
    it('one press on the line turns it, says what it means, and 撤回 turns it back; how many nobody chose for stands on top', async () => {
        const h = hub([plan('a', { reports: false }), plan('b', { reports: true, reportsChosen: true })])
        renderAt('/me/schedules', h)
        expect(await screen.findByText(/^1 个还没选要不要汇报/)).toBeInTheDocument()
        fireEvent.click(screen.getByRole('button', { name: '任务 a：还没选' }))
        await waitFor(() => expect(h.editSchedule).toHaveBeenLastCalledWith('a', { reports: true }, {}))
        await screen.findByText('要汇报：做完放进收件箱')
        await undo()
        // Back to not chosen: 不用汇报 would take its results off the home page.
        await waitFor(() => expect(h.editSchedule).toHaveBeenLastCalledWith('a', { reports: null }, {}))
    })
    it('several at once, and in the window of one', async () => {
        const h = hub([plan('a', { reports: true, reportsChosen: true }), plan('b', { reports: true, reportsChosen: true })])
        renderAt('/me/schedules', h)
        fireEvent.click(within(await opened('a')).getByRole('button', { name: /^做完后/ }))
        fireEvent.click(screen.getByRole('option', { name: /^不用汇报/ }))
        await waitFor(() => expect(h.editSchedule).toHaveBeenLastCalledWith('a', { reports: false }, {}))
        fireEvent.click(screen.getByRole('button', { name: '关上' }))
        fireEvent.click(within(await menuOf('b')).getByRole('menuitem', { name: '多选' }))
        fireEvent.click(screen.getByRole('checkbox', { name: /任务 a/ }))
        fireEvent.click(within(screen.getByRole('toolbar')).getByRole('button', { name: '不用汇报' }))
        await waitFor(() => expect(h.editSchedule).toHaveBeenLastCalledWith('b', { reports: false }, {}))
    })
    it('runs that went well one after the other are one line that opens; the others stand alone', async () => {
        const r = (id: string, fine: boolean, over: Partial<ScheduleRun> = {}): ScheduleRun => ({ id, state: 'done', when: `今天 0${id}:00`, words: '做完了', summary: `结果 ${id}`, byHand: false, fine, to: { kind: 'item', id: `l${id}` }, ...over })
        const list = [r('9', true), r('8', true), r('7', true), r('6', false, { state: 'stuck', words: '没做成：额度用完了', summary: undefined }), r('5', true), r('4', true)]
        expect(runParts(list).map((p) => p.map((x) => x.id).join(''))).toEqual(['987', '6', '5', '4'])
        renderAt('/me/schedules', hub([plan('a')], { scheduleRuns: vi.fn(async () => list) }))
        const box = await opened('a')
        expect(await within(box).findByText('连续 3 次正常')).toBeInTheDocument()
        expect(within(box).getByText('最近一次：结果 9')).toBeInTheDocument()
        expect(within(within(box).getByRole('list', { name: '连续 3 次正常', hidden: true })).getAllByRole('listitem', { hidden: true })).toHaveLength(3)
        expect(within(box).getByText('没做成：额度用完了')).toBeInTheDocument()
    })
})

describe('one schedule, changed where it stands', () => {
    it('name, words, time, clock and employee; each says when it runs next, and 撤回 puts the stored value back', async () => {
        const h = hub([plan('a', { targetLineId: 'line-key-a' })])
        renderAt('/me/schedules', h)
        const box = await opened('a')
        const step = async (act: () => void, sent: ScheduleChange, said: string, back: ScheduleChange) => {
            act()
            await waitFor(() => expect(h.editSchedule).toHaveBeenLastCalledWith('a', sent, expect.anything()))
            await screen.findByText(said)
            await undo()
            await waitFor(() => expect(h.editSchedule).toHaveBeenLastCalledWith('a', back, expect.anything()))
            await screen.findByText('撤回了')
        }
        const write = (label: string, value: string) => () => { const el = within(screen.getByRole('dialog')).getByLabelText(label); fireEvent.change(el, { target: { value } }); fireEvent.blur(el) }
        await step(write('什么时候做', '每周一、周四 9 点'), { cron: '0 9 * * 1,4' }, '改成每周一、周四 09:00 了，下次 明天 09:00', { cron: '0 9 * * *', timezone: 'Asia/Tokyo' })
        await step(write('要做什么', '第一行\n第二行'), { prompt: '第一行\n第二行' }, '内容改好了，下次 明天 09:00', { prompt: '完整内容 a' })
        fireEvent.click(within(box).getByRole('button', { name: '哪里的时间：东京时间' }))
        await step(() => fireEvent.click(screen.getByRole('option', { name: '纽约时间' })), { timezone: 'America/New_York' }, '改成纽约时间了，下次 明天 09:00', { cron: '0 9 * * *', timezone: 'Asia/Tokyo' })
        fireEvent.click(within(box).getByRole('button', { name: /^谁来做/ }))
        await step(() => fireEvent.click(screen.getByRole('option', { name: /^店面设计师/ })), { employeeId: 'ds' }, '交给店面设计师了，下次 明天 09:00', { employeeId: 'qh', targetLineId: 'line-key-a' })
        await step(write('名字', '看评论'), { name: '看评论' }, '名字改好了，下次 明天 09:00', { name: '12-19 · 任务 a' })
    })
    it('the text saves when the window is shut by a click outside; Esc puts it back and the window stays', async () => {
        const h = hub([plan('a')])
        renderAt('/me/schedules', h)
        const box = await opened('a'), text = within(box).getByLabelText<HTMLTextAreaElement>('要做什么')
        fireEvent.change(text, { target: { value: '写错了' } }); fireEvent.keyDown(text, { key: 'Escape' })
        expect(text.value).toBe('完整内容 a')
        expect(screen.getByRole('dialog')).toBeTruthy()
        text.focus(); fireEvent.change(text, { target: { value: '新的\n两行' } })
        fireEvent.pointerDown(box.parentElement!)
        await waitFor(() => expect(h.editSchedule).toHaveBeenCalledWith('a', { prompt: '新的\n两行' }, expect.anything()))
        await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    })
    it('when it was not saved the words stay, with the reason and a retry', async () => {
        const editSchedule = vi.fn(async (): Promise<Schedule> => { throw new Error('服务器没响应') })
        renderAt('/me/schedules', hub([plan('a')], { editSchedule }))
        const box = await opened('a'), text = within(box).getByLabelText<HTMLTextAreaElement>('要做什么')
        fireEvent.change(text, { target: { value: '很长的一段' } }); fireEvent.click(within(box).getByRole('button', { name: '保存' }))
        await within(box).findByText(/没改成/)
        expect(text.value).toBe('很长的一段')
        fireEvent.click(within(box).getByRole('button', { name: '重试' }))
        await waitFor(() => expect(editSchedule).toHaveBeenCalledTimes(2))
    })
    it('the files of a schedule stay with it when its words change', async () => {
        const h = hub([plan('a', { files: [{ name: '表.csv', size: '3 KB' }], filesText: '\n\nAttachments:\n- 表.csv' })])
        renderAt('/me/schedules', h)
        const box = await opened('a'), text = within(box).getByLabelText('要做什么')
        expect(within(box).getByRole('list', { name: '附件' }).textContent).toBe('表.csv 3 KB')
        fireEvent.change(text, { target: { value: '新的' } }); fireEvent.blur(text)
        await waitFor(() => expect(h.editSchedule).toHaveBeenCalledWith('a', { prompt: '新的\n\nAttachments:\n- 表.csv' }, expect.anything()))
    })
    it('one time only: over = no switch, and a new time offers to switch it on; a time that is over is refused', async () => {
        const h = hub([plan('o', { kind: 'once', past: true, paused: true, when: '12-19 18:00', cron: '@once 2026-12-19T09:00:00.000Z', state: 'done' })])
        h.editSchedule.mockImplementation(async (_, c) => plan('o', { kind: 'once', past: false, paused: c.paused ?? true, next: '后天 18:00' }))
        renderAt('/me/schedules?s=o', h)
        const box = await screen.findByRole('dialog', { name: '任务 o' }), time = within(box).getByLabelText('什么时候做')
        expect(within(box).queryByRole('switch')).toBeNull()
        expect(box.textContent).toContain('时间过了')
        fireEvent.change(time, { target: { value: '2020-01-01 9 点' } }); fireEvent.blur(time)
        expect((await within(box).findByRole('alert')).textContent).toContain('已经过了')
        expect(h.editSchedule).not.toHaveBeenCalled()
        fireEvent.change(time, { target: { value: '2099-01-01 9 点' } }); fireEvent.blur(time)
        await waitFor(() => expect(h.editSchedule).toHaveBeenCalledWith('o', { cron: '@once 2099-01-01T00:00:00.000Z' }, expect.anything()))
        await screen.findByText(/还暂停着/)
        fireEvent.click(screen.getByRole('button', { name: '打开' }))
        await waitFor(() => expect(h.editSchedule).toHaveBeenLastCalledWith('o', { paused: false }, expect.anything()))
    })
})

describe('what the runs came to', () => {
    it('time, result and reason; one opens its item or report, and back comes back to the schedule', async () => {
        const runs: ScheduleRun[] = [
            { id: 'r3', state: 'done', when: '今天 09:00', words: '做完了', summary: '回了 18 条', byHand: false, to: { kind: 'item', id: 'i-week', report: 'rep' } },
            { id: 'r2', state: 'stuck', when: '昨天 09:00', words: '没做成：额度用完了', byHand: true, to: null },
            { id: 'r1', state: 'skipped', when: '周一 09:00', words: '这次跳过：员工暂停着', byHand: false, to: null },
        ]
        const { router } = renderAt('/me/schedules', hub([plan('a')], { scheduleRuns: async () => runs }))
        const list = await within(await opened('a')).findByRole('list', { name: '做过的' })
        expect(within(list).getAllByRole('listitem').map((l) => l.textContent)).toEqual(['今天 09:00做完了：回了 18 条', '昨天 09:00没做成：额度用完了你点的', '周一 09:00这次跳过：员工暂停着'])
        fireEvent.click(within(list).getByRole('link'))
        await waitFor(() => expect(router.state.location.href).toBe('/items/i-week?r=rep'))
        router.history.back()
        await screen.findByRole('dialog', { name: '任务 a' })
    })
    it('none yet, and not read: it says which', async () => {
        renderAt('/me/schedules?s=a', hub([plan('a')], { scheduleRuns: async () => { throw new Error('服务器没响应') } }))
        const box = await screen.findByRole('dialog')
        await within(box).findByText(/没取到/)
        expect(box.textContent).not.toContain('还没做过')
    })
    it('from the hub: notes of the machine become words, and none of its words show', async () => {
        const run = (id: string, over: object) => ({ id, status: 'failed', byHand: false, plannedAt: 1, at: Date.now() - 60_000, endedAt: null, lineId: 'l1', reportId: null, note: null, summary: null, ...over })
        const items = [run('1', { note: 'LineRefusal: Employee x has no main line.' }), run('2', { note: 'closed' }), run('3', { status: 'skipped', note: 'paused' }), run('4', { note: 'TypeError: x is undefined' }), run('5', { note: '额度用完了' }), run('6', { status: 'done', summary: '**好了**', reportId: 'rep' })]
        vi.stubGlobal('fetch', async (url: string) => new Response(JSON.stringify(/\/runs\b/.test(url) ? { items } : { items: [{ id: 'm', mode: 'main' }] })))
        const src = createHubSource({ url: (p) => `http://hub${p}`, token: () => null })
        const got = await src.scheduleRuns('s')
        expect(got.map((r) => r.words)).toEqual(['没做成：那位员工已经不在了', '没做成：中途关了', '这次跳过：员工暂停着', '没做成：没能开工', '没做成：额度用完了', '做完了'])
        expect(got[5]).toMatchObject({ summary: '好了', to: { kind: 'item', id: 'l1', report: 'rep' } })
        expect((await src.scheduleRuns('m'))[5]!.to).toEqual({ kind: 'report', id: 'rep' })
        vi.unstubAllGlobals()
    })
})

describe('the menu, and several at once', () => {
    it('right click and 更多 open the same list; 暂停 and its 撤回', async () => {
        const h = hub([plan('a'), plan('b', { kind: 'manual', when: '不定时', cron: '@manual' })])
        renderAt('/me/schedules', h)
        const labels = (m: HTMLElement) => within(m).getAllByRole('menuitem').map((x) => x.textContent)
        expect(labels(await menuOf('a'))).toEqual(['现在做一次', '暂停', '改', '多选', '删除'])
        fireEvent.keyDown(screen.getByRole('menu'), { key: 'Escape' })
        fireEvent.click(within(screen.getByText('任务 b').closest('li')!).getByRole('button', { name: '更多' }))
        expect(labels(await screen.findByRole('menu'))).toEqual(['现在做一次', '改', '多选', '删除'])
        fireEvent.keyDown(screen.getByRole('menu'), { key: 'Escape' })
        fireEvent.click(within(await menuOf('a')).getByRole('menuitem', { name: '暂停' }))
        await waitFor(() => expect(h.editSchedule).toHaveBeenLastCalledWith('a', { paused: true }, expect.anything()))
        await undo()
        await waitFor(() => expect(h.editSchedule).toHaveBeenLastCalledWith('a', { paused: false }, expect.anything()))
    })
    it('a long press opens it too, and lifting the finger does not open the row', async () => {
        renderAt('/me/schedules', hub([plan('a')]))
        const row = await screen.findByText('任务 a')
        fireEvent.touchStart(row, { touches: [{ clientX: 5, clientY: 5 }] })
        await screen.findByRole('menu')
        fireEvent.click(row)
        expect(screen.queryByRole('dialog')).toBeNull()
    })
    it('删除 asks first; it is gone, and 撤回 brings it back', async () => {
        const h = hub([plan('a'), plan('b')])
        renderAt('/me/schedules?s=a', h)
        const box = await screen.findByRole('dialog', { name: '任务 a' })
        fireEvent.click(within(box).getByRole('button', { name: '更多' }))
        fireEvent.click(await screen.findByRole('menuitem', { name: '删除' }))
        const ask = await screen.findByRole('dialog', { name: '删除「任务 a」？' })
        expect(ask.textContent).toContain('报告都留着')
        expect(h.deleteSchedule).not.toHaveBeenCalled()
        fireEvent.click(within(ask).getByRole('button', { name: '删除' }))
        await screen.findByText('「任务 a」删掉了')
        await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
        await waitFor(() => expect(screen.queryByText('任务 a')).toBeNull())
        await undo()
        await screen.findByText('任务 a')
    })
    it('several: 暂停 and 删除 for the ticked ones; one that fails is said, and 撤回 is about the others', async () => {
        const h = hub([plan('a'), plan('b'), plan('c')])
        renderAt('/me/schedules', h)
        fireEvent.click(within(await menuOf('a')).getByRole('menuitem', { name: '多选' }))
        fireEvent.click(await screen.findByRole('checkbox', { name: /任务 b/ }))
        const bar = screen.getByRole('toolbar', { name: '选中的' })
        expect(bar.textContent).toContain('选了 2 个')
        expect(within(bar).getByRole<HTMLButtonElement>('button', { name: '打开' }).disabled).toBe(true)
        fireEvent.click(within(bar).getByRole('button', { name: '暂停' }))
        await screen.findByText('2 个定时暂停了')
        expect(h.editSchedule.mock.calls.map((c) => c[0])).toEqual(['a', 'b'])
        fireEvent.click(within(await menuOf('a')).getByRole('menuitem', { name: '多选' }))
        fireEvent.click(await screen.findByRole('button', { name: '全选' }))
        h.deleteSchedule.mockImplementationOnce(async () => { throw new Error('服务器没响应') })
        fireEvent.click(within(screen.getByRole('toolbar')).getByRole('button', { name: '删除' }))
        fireEvent.click(within(await screen.findByRole('dialog', { name: '删除这 3 个定时？' })).getByRole('button', { name: '删除' }))
        await screen.findByText('2 个定时删掉了，1 个没成：连不上服务器')
        await undo()
        await waitFor(() => expect(h.restoreSchedule.mock.calls.map((c) => c[0])).toEqual(h.deleteSchedule.mock.calls.slice(1).map((c) => c[0])))
    })
})

describe('a new one', () => {
    it('more lines are more of what to do; the clock is the one of the employee; the words stay when the window shuts', async () => {
        const createSchedule = vi.fn(async () => plan('new'))
        renderAt('/me/schedules', { ...hub([plan('a')]), createSchedule, employeeTimezone: async () => 'America/New_York' })
        fireEvent.click(await screen.findByRole('button', { name: '新建' }))
        const text = '每周一 9 点让橱窗编辑看评论\n1. 先看 18 点以后的\n2. 写三行'
        fireEvent.change(within(screen.getByRole('dialog')).getByRole('textbox'), { target: { value: text } })
        fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: '附件' })) // it is there; the file window is the browser's
        fireEvent.pointerDown(screen.getByRole('dialog').parentElement!)
        fireEvent.click(await screen.findByRole('button', { name: '新建' }))
        const box = screen.getByRole('dialog')
        expect(within(box).getByRole<HTMLTextAreaElement>('textbox').value).toBe(text)
        await within(box).findByText('每周一 09:00，纽约时间')
        await waitFor(() => expect(within(box).getByRole<HTMLButtonElement>('button', { name: '建好' }).disabled).toBe(false))
        fireEvent.click(within(box).getByRole('button', { name: '建好' }))
        await waitFor(() => expect(createSchedule).toHaveBeenCalledWith(expect.objectContaining({ employeeId: 'qh', cron: '0 9 * * 1', timezone: 'America/New_York', whoLine: '橱窗编辑：看评论', prompt: '看评论\n1. 先看 18 点以后的\n2. 写三行' }), expect.any(String)))
        // Made: the next one starts empty.
        fireEvent.click(await screen.findByRole('button', { name: '新建' }))
        expect(within(await screen.findByRole('dialog', { name: '新建定时' })).getByRole<HTMLTextAreaElement>('textbox').value).toBe('')
    })
})

const HELD = '试用期都先不做，放开后才开始'
describe('while nothing is done (the trial)', () => {
    it('the page, the toast and the window say so, never a time; 现在做一次 is not offered', async () => {
        const h = hub([plan('a', { held: true, paused: true, next: '打开后才排' }), plan('b', { held: true, paused: true })])
        h.editSchedule.mockImplementation(async (id, c) => plan(id, { held: true, paused: !!c.paused, next: '马上' }))
        renderAt('/me/schedules?s=a', h)
        const box = await screen.findByRole('dialog', { name: '任务 a' })
        expect(document.querySelector('.m-barhead')!.textContent).toContain('试用期，全部先暂停')
        expect(box.textContent).toContain('暂停着。试用期都先不做，打开了也要等放开后才开始')
        expect(within(box).queryByRole('button', { name: '现在做一次' })).toBeNull()
        fireEvent.click(within(box).getByRole('switch'))
        await screen.findByText(`打开了，${HELD}`)
        fireEvent.click(within(box).getByRole('button', { name: '更多' }))
        expect(within(await screen.findByRole('menu')).queryByRole('menuitem', { name: '现在做一次' })).toBeNull()
    })
    it('one that is on says it too; after the release the usual words are back', async () => {
        renderAt('/me/schedules?s=a', hub([plan('a', { held: true, next: '马上' })]))
        expect((await screen.findByRole('dialog', { name: '任务 a' })).textContent).toContain(`下一次${HELD}`)
        cleanup()
        renderAt('/me/schedules?s=a', hub([plan('a', { held: false })]))
        const box = await screen.findByRole('dialog', { name: '任务 a' })
        expect(box.textContent).toContain('下一次明天 09:00')
        expect(document.body.textContent).not.toContain('试用期')
        within(box).getByRole('button', { name: '现在做一次' })
    })
    it('the state comes from the hub: held, and then not in 今天', async () => {
        const row = (held: boolean) => ({ id: 'a', name: 'a', cron: '0 9 * * *', timezone: 'Asia/Tokyo', enabled: true, held, mode: 'isolated', ownerLineId: null, targetLineId: null, employeeId: 'e', prompt: 'x', nextRunAt: Date.now() + 1000, lastRun: null })
        for (const held of [true, false]) {
            vi.stubGlobal('fetch', async () => new Response(JSON.stringify({ items: [row(held)], held })))
            const r = await createHubSource({ url: (p) => `http://hub${p}`, token: () => null }).schedules()
            expect([r.held, r.schedules[0]!.held]).toEqual([held, held])
            if (held) expect(r.schedules[0]!.section).toBe('later')
        }
        vi.unstubAllGlobals()
    })
    it('a no from the hub has no 重试', async () => {
        const rerunSchedule = vi.fn(async () => { throw new SourceError('试用期间，定时都先不做', 'paused') })
        renderAt('/me/schedules?s=a', hub([plan('a')], { rerunSchedule }))
        const box = await screen.findByRole('dialog', { name: '任务 a' })
        fireEvent.click(within(box).getByRole('button', { name: '现在做一次' }))
        await within(box).findByText(/没开始：试用期间，定时都先不做/)
        expect(within(box).queryByRole('button', { name: '重试' })).toBeNull()
    })
})

describe('one of nobody', () => {
    it('is not switched on: the toast says why and leads to the place to pick', async () => {
        const h = hub([plan('a', { employeeId: '', paused: true })])
        renderAt('/me/schedules', h)
        fireEvent.click(await screen.findByRole('switch', { name: '任务 a，暂停' }))
        await screen.findByText('没打开：还没指定谁来做')
        expect(h.editSchedule).not.toHaveBeenCalled()
        fireEvent.click(screen.getByRole('button', { name: '去选一位' }))
        const box = await screen.findByRole('dialog', { name: '任务 a' })
        fireEvent.click(within(box).getByRole('button', { name: /^谁来做/ }))
        fireEvent.click(screen.getByRole('option', { name: /^店面设计师/ }))
        await screen.findByText(/^交给店面设计师了/)
        fireEvent.click(within(box).getByRole('switch'))
        await waitFor(() => expect(h.editSchedule).toHaveBeenLastCalledWith('a', { paused: false }, {}))
    })
    it('several at once: those that can go on, the others are counted with the reason', async () => {
        const h = hub([plan('a', { paused: true }), plan('b', { paused: true, employeeId: '' }), plan('c', { paused: true, prompt: '' }), plan('d', { paused: true, employeeId: 'left' })])
        renderAt('/me/schedules', h)
        fireEvent.click(within(await menuOf('a')).getByRole('menuitem', { name: '多选' }))
        fireEvent.click(await screen.findByRole('button', { name: '全选' }))
        fireEvent.click(within(screen.getByRole('toolbar', { name: '选中的' })).getByRole('button', { name: '打开' }))
        await screen.findByText('1 个定时打开了。3 个没打开：1 个没写要做什么，2 个没指定员工')
        expect(h.editSchedule.mock.calls.map((c) => c[0])).toEqual(['a'])
    })
})

describe('changed on another page meanwhile', () => {
    /** The hub refuses an edit that began from something else than what is there. elsewhere: somebody else writes. */
    function two(first: Partial<Schedule> = {}) {
        let now = plan('a', first)
        const editSchedule = vi.fn(async (_: string, c: ScheduleChange, was: ScheduleWas = {}) => {
            const cur = { name: now.name, prompt: now.prompt, cron: now.cron, timezone: now.timezone, employeeId: now.employeeId }
            if (Object.entries(was).some(([k, v]) => cur[k as keyof typeof cur] !== v)) throw new SourceError('内容刚在别处改过', 'conflict')
            return (now = { ...now, ...c, reports: c.reports ?? now.reports, what: c.name ?? now.what, employeeId: c.employeeId ?? now.employeeId })
        })
        return { h: { ...hub([]), editSchedule, schedules: async () => ({ summary: '', failed: null, schedules: [now] }) }, elsewhere: (o: Partial<Schedule>) => { now = { ...now, ...o } }, get now() { return now } }
    }
    for (const mine of [true, false]) it(`the text: both can be read, and the user keeps ${mine ? 'his own' : 'the other'}`, async () => {
        const x = two()
        renderAt('/me/schedules?s=a', x.h)
        const box = await screen.findByRole('dialog', { name: '任务 a' }), text = within(box).getByLabelText<HTMLTextAreaElement>('要做什么')
        fireEvent.change(text, { target: { value: '甲写的' } })
        x.elsewhere({ prompt: '乙写的' })
        // The other page saved, and cleared the copy both keep on this device.
        localStorage.removeItem('matemind.schedule.a')
        fireEvent.click(within(box).getByRole('button', { name: '保存' }))
        await within(box).findByText(/这段刚在别处改过。下面是你写的，还没存/)
        expect(x.now.prompt).toBe('乙写的')
        expect(text.value).toBe('甲写的')
        fireEvent.click(within(box).getByRole('button', { name: '看那边的' }))
        expect(within(box).getByLabelText('现在的内容').textContent).toBe('乙写的')
        fireEvent.blur(text) // leaving does not decide it
        // Also after a reload: only the device remembers.
        cleanup(); forgetKept(); renderAt('/me/schedules?s=a', x.h)
        const again = await screen.findByRole('dialog', { name: '任务 a' })
        expect(within(again).getByLabelText<HTMLTextAreaElement>('要做什么').value).toBe('甲写的')
        expect(x.h.editSchedule).toHaveBeenCalledTimes(1)
        fireEvent.click(within(again).getByRole('button', { name: mine ? '存我的，盖掉那边的' : '留那边的' }))
        await waitFor(() => expect(within(again).queryByText(/刚在别处改过/)).toBeNull())
        expect([x.now.prompt, within(again).getByLabelText<HTMLTextAreaElement>('要做什么').value]).toEqual(mine ? ['甲写的', '甲写的'] : ['乙写的', '乙写的'])
        expect(localStorage.getItem('matemind.schedule.a')).toBeNull()
    })
    it('the name: refused, and 还是改成我的 is one click', async () => {
        const x = two({ name: '任务 a' })
        renderAt('/me/schedules?s=a', x.h)
        const box = await screen.findByRole('dialog', { name: '任务 a' }), name = within(box).getByLabelText('名字')
        x.elsewhere({ name: '乙的', what: '乙的' })
        fireEvent.change(name, { target: { value: '甲的' } }); fireEvent.blur(name)
        const mine = await screen.findByRole('button', { name: '还是改成我的' })
        expect(x.now.name).toBe('乙的')
        await screen.findByRole('dialog', { name: '乙的' })
        fireEvent.click(mine)
        await waitFor(() => expect(x.now.name).toBe('甲的'))
    })
    it('撤回 does not take back what somebody else wrote after it', async () => {
        const x = two()
        renderAt('/me/schedules?s=a', x.h)
        const box = await screen.findByRole('dialog', { name: '任务 a' }), text = within(box).getByLabelText('要做什么')
        fireEvent.change(text, { target: { value: '甲写的' } }); fireEvent.blur(text)
        await screen.findByText(/^内容改好了/)
        x.elsewhere({ prompt: '乙写的' })
        await undo()
        await screen.findByText('没撤回：内容刚在别处改过')
        expect(x.now.prompt).toBe('乙写的')
    })
})

describe('what it does not take without a word', () => {
    it('a name over 120: said with the number, not cut, and the words stay', async () => {
        const h = hub([plan('a')])
        renderAt('/me/schedules?s=a', h)
        const box = await screen.findByRole('dialog', { name: '任务 a' }), name = within(box).getByLabelText<HTMLTextAreaElement>('名字')
        fireEvent.change(name, { target: { value: '长'.repeat(121) } }); fireEvent.blur(name)
        await within(box).findByText(/名字没改成：太长了，最多 120 个字，现在 121 个/)
        expect(h.editSchedule).not.toHaveBeenCalled()
        expect(name.value).toHaveLength(121)
        expect(within(box).queryByRole('button', { name: '重试' })).toBeNull()
    })
    it('the link of one that is deleted says so; deleting it here does not', async () => {
        const h = hub([plan('a'), plan('b')])
        const { router } = renderAt('/me/schedules?s=gone', h)
        const box = await screen.findByRole('dialog', { name: '这个定时不在了' })
        fireEvent.click(within(box).getByRole('button', { name: '知道了' }))
        await waitFor(() => expect(router.state.location.href).toBe('/me/schedules'))
        expect(screen.queryByRole('dialog')).toBeNull()
    })
    it('没写要做什么 has a place of its own in the line, which a long name does not take', async () => {
        renderAt('/me/schedules', hub([plan('a', { prompt: '', what: '很长的名字'.repeat(20) })]))
        expect((await screen.findByText('还没写要做什么')).parentElement!.className).toContain('m-crow__flag')
        const css = Object.values(import.meta.glob('../kit/parts/me.css', { query: '?raw', import: 'default', eager: true }) as Record<string, string>)[0]!
        expect(css).toMatch(/\.m-crow__flag \{ flex: none;/)
        expect(css).toMatch(/\.m-crow__open \.m-row__t \{ flex-shrink: 1; \}/)
    })
})

describe('one without words', () => {
    it('says so, and is not switched on or started until they are written', async () => {
        const rerunSchedule = vi.fn(async () => {}), h = hub([plan('a', { prompt: '', paused: true }), plan('b', { paused: true })], { rerunSchedule })
        renderAt('/me/schedules', h)
        expect((await screen.findByText('任务 a')).closest('li')!.textContent).toContain('还没写要做什么')
        fireEvent.click(screen.getByRole('switch', { name: '任务 a，暂停' }))
        await screen.findByText(/^没打开：还没写要做什么/)
        fireEvent.click(within(await opened('a')).getByRole('button', { name: '现在做一次' }))
        await within(screen.getByRole('dialog')).findByText(/没开始/)
        expect(h.editSchedule).not.toHaveBeenCalled()
        expect(rerunSchedule).not.toHaveBeenCalled()
    })
})
