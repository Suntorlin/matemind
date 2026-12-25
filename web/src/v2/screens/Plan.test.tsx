import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { PlanPart } from '../api/desk'
import { createMockSource } from '../api/mock'
import { SourceError } from '../api/source'
import { renderAt } from '../testing/renderPage'

afterEach(() => { vi.unstubAllGlobals() })

const WORDS = '圣诞封面再亮一点。云朵桌面版的分享图改成竖版。以后去掉东西要重新排。整体不错。昨晚的数据全不全？'
const open = async (over: Parameters<typeof renderAt>[1] = {}) => {
    renderAt('/', over)
    const box = await screen.findByLabelText('交代事情')
    fireEvent.change(box, { target: { value: WORDS } })
    fireEvent.keyDown(box, { key: 'Enter' })
    return within(await screen.findByRole('dialog', { name: '听到的事' }))
}
const box = () => screen.getByLabelText('交代事情') as HTMLTextAreaElement

describe('拆单', () => {
    it('says what it heard; praise is not listed; a sentence and its row light each other', async () => {
        const d = await open()
        expect(d.getByText('听到 2 件事、1 条规矩、1 个问题')).toBeTruthy()
        expect(d.getAllByRole('listitem')).toHaveLength(4)
        expect(d.getByText('记成规矩')).toBeTruthy()
        expect(d.getByText(/^小哈来答/)).toBeTruthy()
        fireEvent.click(d.getByRole('button', { name: '圣诞封面再亮一点。' }))
        expect(d.getByRole('listitem', { name: '圣诞封面再亮一点' }).hasAttribute('data-on')).toBe(true)
        fireEvent.click(d.getByRole('listitem', { name: '云朵桌面版的分享图改成竖版' }))
        expect(d.getByRole('button', { name: '云朵桌面版的分享图改成竖版。' }).getAttribute('aria-pressed')).toBe('true')
        expect(d.getByRole('button', { name: '圣诞封面再亮一点。' }).getAttribute('aria-pressed')).toBe('false')
    })

    it('starts the plan as the user left it: one removed, one renamed, one given to someone else', async () => {
        const runPlan = vi.fn(async (parts: PlanPart[]) => ({ failed: [], started: parts.map((p) => ({ partId: p.id, lineId: p.kind === 'do' ? `line-${p.id}` : p.kind === 'question' ? 'line-asked' : null, memoryId: p.kind === 'rule' ? 'mem' : null })) }))
        const discardNote = vi.fn(async () => {}), archiveMemory = vi.fn(async () => {}), closeItem = vi.fn(async (_: string) => {})
        const d = await open({ runPlan, discardNote, archiveMemory, closeItem })
        fireEvent.click(d.getByRole('button', { name: '去掉「云朵桌面版的分享图改成竖版」' }))
        const title = d.getAllByLabelText('标题')[0]
        fireEvent.change(title, { target: { value: '封面换个亮色' } }); fireEvent.blur(title)
        fireEvent.click(d.getByRole('button', { name: /^交给谁/ }))
        fireEvent.click(await screen.findByRole('option', { name: /店面设计师/ }))
        fireEvent.click(d.getByRole('button', { name: '开工 1 件' }))
        await waitFor(() => expect(runPlan).toHaveBeenCalled())
        const sent = runPlan.mock.calls[0][0]
        expect(sent.map((p) => p.kind)).toEqual(['do', 'rule', 'question'])
        expect(sent[0]).toMatchObject({ title: '封面换个亮色', employeeId: 'ds', reason: '你指定的' })
        expect(await screen.findByText('1 件开工了。记下 1 条规矩。小哈来答，答案会出现在事项里')).toBeTruthy()
        expect(screen.queryByRole('dialog')).toBeNull()
        await waitFor(() => expect(box().value).toBe(''))
        // 撤回 takes the new work away, drops the rule, and closes the item that 小哈 was asked in.
        fireEvent.click(screen.getByText('撤回'))
        await waitFor(() => expect(archiveMemory).toHaveBeenCalledWith('mem'))
        await waitFor(() => expect(closeItem.mock.calls).toEqual([['line-asked']]))
        expect(discardNote.mock.calls).toEqual([['line-p0']])
    })

    it('small points are a number until they are opened', async () => {
        const d = await open({ plan: async (t) => ({ segments: [t], parts: [
            { id: 'a', kind: 'do', title: '修收件箱', points: ['菜单不跳', '不能左右滑', '点一下就到'], employeeId: 'ds', reason: '页面归它', lineId: null, segments: [0] },
            { id: 'b', kind: 'do', title: '封面换一版', points: [], employeeId: 'cr', reason: '', lineId: null, segments: [0] }] }) })
        expect(d.queryByText('菜单不跳')).toBeNull()
        const count = d.getByRole('button', { name: '里面有 3 处' })
        expect(count.textContent).toBe('3')
        fireEvent.click(count)
        expect(d.getByText('菜单不跳')).toBeTruthy()
        fireEvent.click(count)
        expect(d.queryByText('菜单不跳')).toBeNull()
    })

    it('a rule says once that it is kept', async () => {
        const d = await open({ plan: async () => ({ segments: ['以后都先写结论。', '封面换一版'], parts: [{ id: 'r', kind: 'rule', title: '以后都先写结论', points: [], employeeId: null, reason: '记成规矩，大家都照做', lineId: null, segments: [0] }, { id: 'd', kind: 'do', title: '封面换一版', points: [], employeeId: 'ds', reason: '', lineId: null, segments: [1] }] }) })
        expect(d.getAllByText(/记成规矩/)).toHaveLength(1)
    })

    it('leaving keeps the words in the box', async () => {
        const d = await open()
        fireEvent.click(d.getByText('退出'))
        expect(await screen.findByText('还没交代出去，字还在框里')).toBeTruthy()
        await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
        expect(box().value).toBe(WORDS)
    })

    it('some start and some do not: the failed one stays with its reason, is tried alone, and the words stay until then', async () => {
        const runs: string[][] = []
        const d = await open({
            runPlan: async (parts) => {
                runs.push(parts.map((p) => p.id))
                const bad = runs.length === 1 ? parts.filter((p) => p.title.includes('分享图')) : []
                return { failed: bad.map((p) => ({ partId: p.id, message: '找不到这位员工，或者它还没准备好接活' })), started: parts.filter((p) => !bad.includes(p)).map((p) => ({ partId: p.id, lineId: p.kind === 'do' ? 'n1' : null, memoryId: null })) }
            },
        })
        fireEvent.click(d.getByRole('button', { name: '开工 2 件' }))
        expect(await d.findByText('还有 1 件没成')).toBeTruthy()
        expect(d.getAllByRole('listitem')).toHaveLength(1)
        expect(d.getByText('没成：找不到这位员工，或者它还没准备好接活。')).toBeTruthy()
        expect(screen.getByText(/^1 件开工了。.*1 件没成$/)).toBeTruthy()
        expect(box().value).toBe(WORDS)
        // Leaving and sending the same words again goes on with what is left, not with the whole plan.
        fireEvent.click(d.getByText('退出'))
        await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
        expect(box().value).toBe(WORDS)
        fireEvent.keyDown(box(), { key: 'Enter' })
        await waitFor(() => expect(runs).toHaveLength(2))
        expect(runs[1]).toHaveLength(1)
        expect(runs[0]).toContain(runs[1][0])
        await waitFor(() => expect(box().value).toBe(''))
    })

    it('two failed: each can be tried alone, with its own reason', async () => {
        let n = 0
        const d = await open({ runPlan: async (parts) => (++n === 1
            ? { failed: parts.filter((p) => p.kind === 'do').map((p) => ({ partId: p.id, message: '这件没建成' })), started: parts.filter((p) => p.kind !== 'do').map((p) => ({ partId: p.id, lineId: null, memoryId: null })) }
            : { failed: [], started: parts.map((p) => ({ partId: p.id, lineId: 'n', memoryId: null })) }) })
        fireEvent.click(d.getByRole('button', { name: '开工 2 件' }))
        await d.findByText('还有 2 件没成')
        fireEvent.click(d.getAllByText('只试这件')[0])
        expect(await d.findByText('还有 1 件没成')).toBeTruthy()
        expect(d.getByRole('button', { name: '再试 1 件' })).toBeTruthy()
    })

    it('撤回 with a hub that still sends the question as a message: the message comes back, and the line of 小哈 is not closed', async () => {
        const takeBackMessage = vi.fn(async (_: string) => {}), closeItem = vi.fn(async (_: string) => {})
        const d = await open({ takeBackMessage, closeItem, discardNote: async () => {}, archiveMemory: async () => {}, runPlan: async (parts) => ({ failed: [], started: parts.map((p) => ({ partId: p.id, lineId: p.kind === 'question' ? 'xiaoha' : p.kind === 'do' ? `line-${p.id}` : null, memoryId: p.kind === 'rule' ? 'mem' : null, ...(p.kind === 'question' ? { messageId: 'q-1' } : {}) })) }) })
        fireEvent.click(d.getByRole('button', { name: '开工 2 件' }))
        fireEvent.click(await screen.findByText('撤回'))
        await screen.findByText('撤回了，字放回框里了')
        expect(takeBackMessage).toHaveBeenCalledWith('q-1'); expect(closeItem).not.toHaveBeenCalled()
    })

    it('撤回 leaves a rule the user already had, and says it was there', async () => {
        const archiveMemory = vi.fn(async () => {}), discardNote = vi.fn(async () => {})
        const d = await open({ archiveMemory, discardNote, runPlan: async (parts) => ({ failed: [], started: parts.map((p) => ({ partId: p.id, lineId: p.kind === 'do' ? `line-${p.id}` : null, memoryId: p.kind === 'rule' ? 'older' : null, ...(p.kind === 'rule' ? { merged: true, note: '这条规矩早就有了' } : {}) })) }) })
        fireEvent.click(d.getByRole('button', { name: '开工 2 件' }))
        expect(await screen.findByText(/这条规矩早就有了/)).toBeTruthy()
        fireEvent.click(screen.getByText('撤回'))
        await screen.findByText('撤回了，字放回框里了')
        expect(box().value).toBe(WORDS)
        expect(discardNote).toHaveBeenCalledTimes(2)
        expect(archiveMemory).not.toHaveBeenCalled()
    })

    it('a failed start stays on the plan and can be tried again', async () => {
        const d = await open({ runPlan: async () => { throw new SourceError('员工都在忙') } })
        fireEvent.click(d.getByRole('button', { name: '开工 2 件' }))
        expect(await d.findByText('没开工：员工都在忙。')).toBeTruthy()
        expect(box().value).toBe(WORDS)
    })

    it('changes stay when the user leaves and sends the same words again; other words are planned anew', async () => {
        const plan = vi.fn(createMockSource({ latency: 0 }).plan), runPlan = vi.fn(async (_: PlanPart[]) => ({ failed: [], started: [] }))
        const d = await open({ plan, runPlan })
        fireEvent.click(d.getByRole('button', { name: '去掉「云朵桌面版的分享图改成竖版」' }))
        const title = d.getAllByLabelText('标题')[0]
        fireEvent.change(title, { target: { value: '封面换个亮色' } }); fireEvent.blur(title)
        fireEvent.click(d.getByRole('button', { name: /^交给谁/ }))
        fireEvent.click(await screen.findByRole('option', { name: /店面设计师/ }))
        fireEvent.click(d.getByText('退出'))
        await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
        fireEvent.keyDown(box(), { key: 'Enter' })
        const again = within(await screen.findByRole('dialog', { name: '听到的事' }))
        expect(again.getByText('听到 1 件事、1 条规矩、1 个问题')).toBeTruthy()
        expect((again.getAllByLabelText('标题')[0] as HTMLInputElement).value).toBe('封面换个亮色')
        expect(again.getByRole('button', { name: '交给谁：店面设计师' })).toBeTruthy()
        expect(plan).toHaveBeenCalledTimes(1)
        // Only one thing is left: it is shown again, it does not start by itself.
        fireEvent.click(again.getByRole('button', { name: /^去掉「以后/ })); fireEvent.click(again.getByRole('button', { name: /^去掉「昨晚/ }))
        fireEvent.click(again.getByText('退出'))
        await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
        fireEvent.keyDown(box(), { key: 'Enter' })
        expect(within(await screen.findByRole('dialog', { name: '听到的事' })).getByText('听到 1 件事')).toBeTruthy()
        expect(runPlan).not.toHaveBeenCalled()
        fireEvent.click(screen.getByText('退出'))
        await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
        fireEvent.change(box(), { target: { value: `${WORDS}封面字大一点` } })
        fireEvent.keyDown(box(), { key: 'Enter' })
        await waitFor(() => expect(plan).toHaveBeenCalledTimes(2))
    })

    it('all taken out, then left: the same words are planned anew', async () => {
        const plan = vi.fn(createMockSource({ latency: 0 }).plan), d = await open({ plan })
        while (d.queryAllByRole('listitem').length) fireEvent.click(within(d.getAllByRole('listitem')[0]!).getByRole('button', { name: /^去掉/ }))
        fireEvent.click(d.getByText('退出'))
        await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
        fireEvent.keyDown(box(), { key: 'Enter' })
        expect(within(await screen.findByRole('dialog', { name: '听到的事' })).getAllByRole('listitem')).toHaveLength(4)
        expect(plan).toHaveBeenCalledTimes(2)
    })

    it('after a try of what was left, 撤回 takes back what the first start opened too', async () => {
        let n = 0
        const discardNote = vi.fn(async (_: string) => {})
        const d = await open({ discardNote, runPlan: async (parts) => {
            const bad = n++ === 0 ? parts.filter((p) => p.title.includes('分享图')) : []
            return { failed: bad.map((p) => ({ partId: p.id, message: '这件没建成' })), started: parts.filter((p) => !bad.includes(p)).map((p) => ({ partId: p.id, lineId: `line-${p.id}`, memoryId: null })) }
        } })
        fireEvent.click(d.getByRole('button', { name: '开工 2 件' }))
        await d.findByText('还有 1 件没成')
        fireEvent.click(d.getByRole('button', { name: '再试 1 件' }))
        expect(await screen.findByText(/^2 件开工了/)).toBeTruthy()
        fireEvent.click(screen.getByText('撤回'))
        await screen.findByText('撤回了，字放回框里了')
        expect(discardNote.mock.calls.map(([id]) => id).sort()).toEqual(['line-p0', 'line-p1'])
    })

    it('a part that goes into an open item names it, and can be made an item of its own', async () => {
        const runPlan = vi.fn(async (_: PlanPart[]) => ({ failed: [], started: [] }))
        const d = await open({ runPlan, plan: async (t) => ({ segments: [t], parts: [
            { id: 'a', kind: 'do', title: '首页再改一版', points: [], employeeId: 'ds', reason: '它手上正在做「首页改版」', lineId: 'old', lineTitle: '首页改版', segments: [0] },
            { id: 'b', kind: 'do', title: '封面换一版', points: [], employeeId: 'cr', reason: '画面归它', lineId: null, segments: [0] }] }) })
        expect(d.getByText('并进「首页改版」，不另开')).toBeTruthy()
        fireEvent.click(d.getByRole('button', { name: '「首页再改一版」另开一件' }))
        expect(d.queryByText(/并进/)).toBeNull()
        fireEvent.click(d.getByRole('button', { name: '开工 2 件' }))
        await waitFor(() => expect(runPlan).toHaveBeenCalled())
        expect(runPlan.mock.calls[0]![0][0]).toMatchObject({ id: 'a', employeeId: 'ds', lineId: null })
    })
})

describe('拆单: several parts of one thing', () => {
    const part = (id: string, title: string, employeeId: string, more: Partial<PlanPart> = {}): PlanPart => ({ id, kind: 'do', title, points: [], employeeId, reason: '', lineId: null, segments: [0], ...more })
    const PARTS = [part('a', '官网首页', 'ds', { related: [{ lineId: 'old', title: '落地页体检' }] }), part('b', '官网文案', 'mk'), part('c', '订蛋糕', 'zg')]
    const plan = (parts = PARTS, groups: { title: string; partIds: string[] }[] | null = [{ title: '官网改版', partIds: ['a', 'b'] }]) => async (t: string) => ({ segments: [t], parts, ...(groups ? { groups } : {}) })
    type Run = NonNullable<NonNullable<Parameters<typeof renderAt>[1]>['runPlan']>
    const ran = () => vi.fn<Run>(async () => ({ failed: [], started: [] }))
    const go = (d: Awaited<ReturnType<typeof open>>, n: number) => fireEvent.click(d.getByRole('button', { name: `开工 ${n} 件` }))
    const again = async () => { fireEvent.click(screen.getByText('退出')); await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull()); fireEvent.keyDown(box(), { key: 'Enter' }); return within(await screen.findByRole('dialog', { name: '听到的事' })) }

    it('stands under its name, each says who has the other half; the name changes in place, and it goes out with the start', async () => {
        const runPlan = ran(), d = await open({ plan: plan(), runPlan })
        const whole = within(d.getByRole('listitem', { name: '一件事：官网改版' }))
        expect(whole.getByText('带上：另一半是推广策划在做「官网文案」')).toBeTruthy()
        expect(whole.getByText('带上：另一半是店面设计师在做「官网首页」')).toBeTruthy()
        expect(whole.queryByText(/订蛋糕/)).toBeNull()
        const name = whole.getByLabelText('这件事的名字')
        fireEvent.change(name, { target: { value: '新官网' } }); fireEvent.blur(name)
        go(d, 3)
        await waitFor(() => expect(runPlan).toHaveBeenCalled())
        expect(runPlan.mock.calls[0]![3]).toEqual([{ title: '新官网', partIds: ['a', 'b'] }])
    })

    it('like a finished thing: it is asked also for one part alone; 接着那件做 goes on there, and 撤回 closes it again', async () => {
        const past = { lineId: 'old', title: '落地页体检', employeeId: 'ds', closedAt: 1 }
        const runPlan = vi.fn<Run>(async () => ({ failed: [], started: [{ partId: 'a', lineId: 'old', memoryId: null, messageId: 'q1', note: '原来那件重新打开了，在原来的对话里接着做' }] })), takeBackMessage = vi.fn(async () => {}), closeItem = vi.fn(async () => {})
        const d = await open({ plan: plan([part('a', '落地页再查一遍', 'mk', { past })], null), runPlan, takeBackMessage, closeItem })
        expect(runPlan).not.toHaveBeenCalled()
        expect(d.getByText('要接着做完的「落地页体检」吗？不选就是新的一件')).toBeTruthy()
        fireEvent.click(d.getByText('接着那件做'))
        expect(d.getByText('重启「落地页体检」，在原来的对话里接着做')).toBeTruthy()
        fireEvent.click(d.getByText('另开'))
        expect(d.getByText('接着那件做')).toBeTruthy()
        fireEvent.click(d.getByText('接着那件做'))
        go(d, 1)
        await waitFor(() => expect(runPlan.mock.calls[0]![0]).toMatchObject([{ lineId: 'old', employeeId: 'ds' }]))
        fireEvent.click(await screen.findByText('撤回'))
        await waitFor(() => expect(closeItem).toHaveBeenCalledWith('old'))
        expect(takeBackMessage).toHaveBeenCalledWith('q1')
    })

    it('an older item goes along only when it is ticked, and not any more when it is ticked off', async () => {
        const runPlan = ran(), d = await open({ plan: plan(PARTS, null), runPlan })
        expect(d.getByText('可以带上：')).toBeTruthy()
        const tag = () => d.getByRole('button', { name: '落地页体检' })
        fireEvent.click(tag()); expect(tag().getAttribute('aria-pressed')).toBe('true')
        expect(d.getByText('带上：')).toBeTruthy()
        fireEvent.click(tag()); expect(tag().getAttribute('aria-pressed')).toBe('false')
        fireEvent.click(tag()); go(d, 3)
        await waitFor(() => expect(runPlan).toHaveBeenCalled())
        expect(runPlan.mock.calls[0]![0].map((p) => p.carry)).toEqual([['old'], undefined, undefined])
        expect(runPlan.mock.calls[0]![3]).toBeUndefined()
    })

    it('拆开 and 合成一件事: both ways, and it is as it was left after a look elsewhere', async () => {
        const d = await open({ plan: plan(PARTS.slice(0, 2)) })
        fireEvent.click(d.getByRole('button', { name: '拆开「官网改版」' }))
        expect(d.queryByRole('listitem', { name: /^一件事/ })).toBeNull()
        let e = await again()
        expect(e.queryByRole('listitem', { name: /^一件事/ })).toBeNull()
        fireEvent.click(await e.findByRole('button', { name: '合成一件事' }))
        expect(e.getByRole('listitem', { name: '一件事：官网' })).toBeTruthy()
        e = await again()
        expect(e.getByRole('listitem', { name: '一件事：官网' })).toBeTruthy()
        fireEvent.click(e.getByRole('button', { name: '拆开「官网」' })); fireEvent.click(screen.getByText('撤回'))
        expect(e.getByRole('listitem', { name: '一件事：官网' })).toBeTruthy()
    })

    it('of three the user says which ones; two for the same employee can be one too', async () => {
        const d = await open({ plan: plan([PARTS[0]!, part('d', '官网图标', 'ds'), PARTS[1]!], null) })
        fireEvent.click(await d.findByRole('button', { name: '合成一件事' }))
        const s = within(await screen.findByRole('dialog', { name: '哪几件是一件事' })), yes = () => s.getByRole<HTMLButtonElement>('button', { name: '合成一件事' })
        fireEvent.click(s.getByRole('checkbox', { name: /官网文案/ }))
        expect(yes().disabled).toBe(false)
        fireEvent.click(s.getByRole('checkbox', { name: /官网图标/ }))
        expect(yes().disabled).toBe(true) // one alone is nothing to join
        fireEvent.click(s.getByRole('checkbox', { name: /官网图标/ })); fireEvent.click(yes())
        const whole = within(d.getByRole('listitem', { name: /^一件事/ }))
        expect(whole.getByText('官网图标')).toBeTruthy()
        expect(whole.queryByText(/另一半/)).toBeNull()
        expect(d.getByRole('button', { name: '开工 2 件' })).toBeTruthy()
    })

    it('one taken out or added to older work does not count: with one left nothing is joined; 撤回 brings it back', async () => {
        const runPlan = ran(), d = await open({ plan: plan(), runPlan })
        fireEvent.click(d.getByRole('button', { name: '去掉「官网文案」' }))
        expect(d.queryByRole('listitem', { name: /^一件事/ })).toBeNull()
        fireEvent.click(screen.getByText('撤回'))
        expect(d.getByRole('listitem', { name: '一件事：官网改版' })).toBeTruthy()
        fireEvent.click(d.getByRole('button', { name: '去掉「官网文案」' })); go(d, 2)
        await waitFor(() => expect(runPlan).toHaveBeenCalled())
        expect(runPlan.mock.calls[0]![3]).toBeUndefined()
    })
    it('a part that goes on with older work is not in it', async () => {
        const d = await open({ plan: plan([PARTS[0]!, { ...PARTS[1]!, lineId: 'old', lineTitle: '旧文案' }]) })
        expect(d.queryByRole('listitem', { name: /^一件事/ })).toBeNull()
        expect(d.queryByRole('button', { name: '合成一件事' })).toBeNull()
    })

    it('one half did not start: it joins the other when it does', async () => {
        const createGroup = vi.fn(async (title: string, lineIds: string[]) => ({ id: 'g', title, lineIds, summaryLineId: null, createdAt: 1, closedAt: null }))
        const start = (l: PlanPart[]) => l.map((p) => ({ partId: p.id, lineId: `line-${p.id}`, memoryId: null }))
        let n = 0
        const runPlan = vi.fn<Run>(async (l) => (n++ === 0 ? { started: start(l.filter((p) => p.id !== 'b')), failed: [{ partId: 'b', message: '这件没建成' }] } : { started: start(l), failed: [] }))
        const d = await open({ plan: plan(), runPlan, createGroup })
        go(d, 3)
        fireEvent.click(await d.findByRole('button', { name: '再试 1 件' }))
        await screen.findByText('3 件开工了')
        expect(createGroup.mock.calls[0]!.slice(0, 2)).toEqual(['官网改版', ['line-a', 'line-b']])
        // The hub hears which thing it belongs to, also when the other half is not in this start.
        expect(runPlan.mock.calls[1]![3]).toEqual([{ title: '官网改版', partIds: ['a', 'b'] }])
    })

    describe('one thing that one employee has is one line', () => {
        const FOUR = ['ds', 'mk', 'zg', 'dev'].map((e, i) => part(`q${i}`, ['看客人口味', '列新口味', '找面粉供应', '写菜单介绍'][i]!, e))
        const opened = (l: PlanPart[]) => l.map((p) => ({ partId: p.id, lineId: 'line-one', memoryId: null }))
        const joinAndGive = async (runPlan: ReturnType<typeof ran>, more: object = {}) => {
            const d = await open({ plan: plan(FOUR, null), runPlan, ...more })
            fireEvent.click(await d.findByRole('button', { name: '合成一件事' }))
            fireEvent.click(within(await screen.findByRole('dialog', { name: '哪几件是一件事' })).getByRole('button', { name: '合成一件事' }))
            expect(d.getByRole('button', { name: '开工 4 件' })).toBeTruthy()
            for (const i of [1, 2, 3]) { fireEvent.click(d.getAllByRole('button', { name: /^交给谁/ })[i]!); fireEvent.click(await screen.findByRole('option', { name: /店面设计师/ })) }
            return d
        }
        it('joined, then all given to one: it says 1 件, starts once with the thing, and 撤回 takes the one line back', async () => {
            const runPlan = vi.fn<Run>(async (l) => ({ failed: [], started: opened(l) })), createGroup = vi.fn(), discardNote = vi.fn(async () => {})
            const d = await joinAndGive(runPlan, { createGroup, discardNote })
            expect(d.queryByText(/另一半/)).toBeNull()
            go(d, 1)
            expect(await screen.findByText('1 件开工了')).toBeTruthy()
            expect(runPlan).toHaveBeenCalledTimes(1)
            expect(runPlan.mock.calls[0]![0].map((p) => p.employeeId)).toEqual(['ds', 'ds', 'ds', 'ds'])
            expect(runPlan.mock.calls[0]![3]).toEqual([{ title: '看客人口味', partIds: ['q0', 'q1', 'q2', 'q3'] }])
            expect(createGroup).not.toHaveBeenCalled()
            fireEvent.click(screen.getByText('撤回'))
            await screen.findByText('撤回了，字放回框里了')
            expect(discardNote.mock.calls).toEqual([['line-one']])
        })
        it('it failed: that is one 件, and a try of one row is a try of all of it', async () => {
            const other = part('z', '订蛋糕', 'zg'), both = [part('a', '甲', 'ds'), part('b', '乙', 'ds'), other]
            let n = 0
            const runPlan = vi.fn<Run>(async (l) => (n++ ? { failed: [], started: opened(l) } : { started: [], failed: l.map((p) => ({ partId: p.id, message: '这件没建成' })) }))
            const d = await open({ plan: plan(both, [{ title: '改版', partIds: ['a', 'b'] }]), runPlan })
            go(d, 2)
            await d.findByText('还有 2 件没成')
            fireEvent.click(d.getAllByRole('button', { name: '只试这件' })[1]!)
            await waitFor(() => expect(runPlan).toHaveBeenCalledTimes(2))
            expect(runPlan.mock.calls[1]![0].map((p) => p.id)).toEqual(['a', 'b'])
        })
    })

    it('a hub that cannot do it does not offer it', async () => {
        const d = await open({ plan: plan(PARTS, null), groups: async () => null })
        expect(d.queryByRole('button', { name: '合成一件事' })).toBeNull()
    })
})
