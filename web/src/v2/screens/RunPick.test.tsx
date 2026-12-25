import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react'
import type { PlanPart, PlanRun } from '../api/desk'
import { createMockSource } from '../api/mock'
import { renderAt } from '../testing/renderPage'
import { runWords } from './RunPick'

const base = createMockSource({ latency: 0 })
afterEach(() => { cleanup(); localStorage.clear() })
const part = (id: string, more: Partial<PlanPart> = {}): PlanPart => ({ id, kind: 'do', title: `事${id}`, points: [], employeeId: 'ds', reason: '', lineId: null, segments: [0], ...more })
const choose = async (at: HTMLElement, model: RegExp, effort?: string) => { fireEvent.click(at); fireEvent.click(await screen.findByRole('option', { name: model })); if (effort) fireEvent.click(screen.getByRole('radio', { name: effort })); fireEvent.keyDown(document.activeElement!, { key: 'Escape' }) }
const type = (t: string) => { const b = screen.getByLabelText('交代事情'); fireEvent.change(b, { target: { value: t } }); fireEvent.keyDown(b, { key: 'Enter' }) }

describe('model and thinking of one thing', () => {
    it('picked beside the box: goes with what is said, wins over the words, and is not kept for the next', async () => {
        const runPlan = vi.fn(async (..._: unknown[]): Promise<PlanRun> => ({ failed: [], started: [{ partId: 'a', lineId: 'n', memoryId: null }] }))
        renderAt('/', { plan: async () => ({ segments: ['x'], parts: [part('a', { with: { model: 'haiku', effort: 'low' } })] }), runPlan } as never)
        await choose(await screen.findByRole('button', { name: '模型和思考' }), /^Opus 5\.6/)
        expect(screen.getByRole('button', { name: '模型和思考：Opus 5.6' })).toBeTruthy()
        type('写一版')
        await waitFor(() => expect(runPlan).toHaveBeenCalled())
        expect((runPlan.mock.calls[0]![0] as PlanPart[])[0]!.with).toEqual({ model: 'claude-opus-5-6', effort: 'low' })
        expect(await screen.findByText(/用 Opus 5\.6，思考低/)).toBeTruthy()
        expect(await screen.findByRole('button', { name: '模型和思考' })).toBeTruthy()
    })
    it('on the plan each part has its own', async () => {
        const runPlan = vi.fn(async (..._: unknown[]): Promise<PlanRun> => ({ failed: [], started: [] }))
        renderAt('/', { plan: async () => ({ segments: ['x'], parts: [part('a'), part('b')] }), runPlan } as never)
        await screen.findByLabelText('交代事情'); type('两件')
        const d = within(await screen.findByRole('dialog', { name: '听到的事' }))
        await choose(within(d.getByRole('listitem', { name: '事b' })).getByRole('button', { name: '模型和思考' }), /^Haiku 5\.5/, '最高')
        fireEvent.click(d.getByRole('button', { name: '开工 2 件' }))
        await waitFor(() => expect(runPlan).toHaveBeenCalled())
        expect((runPlan.mock.calls[0]![0] as PlanPart[]).map((p) => p.with)).toEqual([undefined, { model: 'claude-haiku-5-5', effort: 'max' }])
    })
    it('on an item: says what it runs with, changes it, and says from when', async () => {
        const setRun = vi.fn(async () => {})
        renderAt('/items/i-x', { item: async (id) => ({ ...(await base.item(id)), runs: { model: 'sonnet', effort: null, own: { model: null, effort: null } } }), setRun })
        fireEvent.click(await screen.findByRole('button', { name: '更多' })); fireEvent.click(await screen.findByRole('menuitem', { name: '概览' }))
        await choose(await screen.findByRole('button', { name: '模型和思考：跟橱窗编辑一样，Sonnet 5.5' }), /^Opus 5\.6/)
        await waitFor(() => expect(setRun).toHaveBeenCalledWith('i-x', { model: 'claude-opus-5-6', effort: null }))
        expect(await screen.findByText('换成 Opus 5.6，从你下一句话开始')).toBeTruthy()
    })
    it('no 最新: every model by its number, what 默认 is now, and a new one from the hub on top', async () => {
        renderAt('/', { modelList: async () => ({ items: [{ id: 'claude-opus-5-7' }, { id: 'claude-opus-5-6' }, { id: 'claude-opus-4-6', old: true }], default: 'claude-opus-5-5' }) } as never)
        fireEvent.click(await screen.findByRole('button', { name: '模型和思考' }))
        await screen.findByRole('option', { name: /^Opus 5\.7/ })
        const list = screen.getByRole('listbox', { name: '模型' })
        expect(within(list).getAllByRole('option').map((o) => o.textContent)).toEqual(['默认跟员工走，现在是 Opus 5.5', 'Opus 5.7难的事', 'Opus 5.6'])
        expect(list.textContent).not.toContain('最新')
        fireEvent.click(within(list).getByText('更早的版本')); expect(within(list).getByRole('option', { name: /^Opus 4\.6/ })).toBeTruthy()
    })
    it('Codex and Gemini: one press to their models, where they can be used, and the same levels of thinking', async () => {
        const runPlan = vi.fn(async (..._: unknown[]): Promise<PlanRun> => ({ failed: [], started: [{ partId: 'a', lineId: 'n', memoryId: null }] }))
        renderAt('/', { plan: async () => ({ segments: ['x'], parts: [part('a')] }), runPlan } as never)
        fireEvent.click(await screen.findByRole('button', { name: '模型和思考' }))
        const list = () => within(screen.getByRole('listbox', { name: '模型' })).getAllByRole('option').map((o) => o.textContent)
        await screen.findByRole('radio', { name: 'Codex' })
        expect(list()[0]).toMatch(/^默认/); expect(list().join()).not.toMatch(/GPT|Gemini/)
        fireEvent.click(screen.getByRole('radio', { name: 'Codex' }))
        expect(list()).toEqual(['GPT-6.3 Astra', 'GPT-6.2 Astra', 'GPT-6.2 Sol', 'GPT-6.1 Terra', 'GPT-6.1 Sol']); expect(screen.getByText('在 Mac mini、vm-1 上能用')).toBeTruthy()
        fireEvent.click(screen.getByRole('radio', { name: 'Gemini' })); expect(screen.getByText('在 Mac mini 上能用')).toBeTruthy()
        fireEvent.click(screen.getByRole('option', { name: 'Gemini 4 Neon' })); fireEvent.click(screen.getByRole('radio', { name: '低' })); fireEvent.keyDown(document.activeElement!, { key: 'Escape' })
        expect(screen.getByRole('button', { name: '模型和思考：Gemini 4 Neon，思考低' })).toBeTruthy()
        // Open again: on the tab of what is picked.
        fireEvent.click(screen.getByRole('button', { name: '模型和思考：Gemini 4 Neon，思考低' })); expect(screen.getByRole('radio', { name: 'Gemini' })).toHaveAttribute('aria-checked', 'true'); fireEvent.keyDown(document.activeElement!, { key: 'Escape' })
        type('查一下')
        await waitFor(() => expect(runPlan).toHaveBeenCalled())
        expect((runPlan.mock.calls[0]![0] as PlanPart[])[0]!.with).toEqual({ model: 'gemini-4-neon', effort: 'low' })
    })
    it('a question with a model or an employee picked is an item for them and starts at once; without a pick it is still for 小哈, at once too', async () => {
        const runPlan = vi.fn(async (parts: PlanPart[]): Promise<PlanRun> => ({ failed: [], started: [{ partId: parts[0]!.id, lineId: parts[0]!.kind === 'question' ? 'c-qh' : 'i-x', memoryId: null }] }))
        const q = part('q', { kind: 'question', title: '你是什么模型', employeeId: 'xh', reason: '小哈来答' })
        renderAt('/', { plan: async () => ({ segments: ['你是什么模型？'], parts: [q] }), runPlan } as never)
        const sent = () => runPlan.mock.calls.at(-1)![0][0]!, box = () => screen.findByLabelText<HTMLTextAreaElement>('交代事情')
        fireEvent.click(await screen.findByRole('button', { name: '模型和思考' })); fireEvent.click(await screen.findByRole('radio', { name: 'Codex' })); fireEvent.click(screen.getByRole('option', { name: 'GPT-6.3 Astra' })); fireEvent.keyDown(document.activeElement!, { key: 'Escape' })
        type('你是什么模型？')
        await waitFor(() => expect(runPlan).toHaveBeenCalledTimes(1))
        expect(sent()).toMatchObject({ kind: 'do', employeeId: null, with: { model: 'gpt-6.3-astra' } })
        expect(await screen.findByText(/交给主管了，用 GPT-6\.3 Astra/)).toBeTruthy(); expect(screen.getByRole('button', { name: '打开' })).toBeTruthy()
        await waitFor(async () => expect((await box()).value).toBe('')); expect(screen.queryByRole('dialog', { name: '听到的事' })).toBeNull()
        fireEvent.click(screen.getByRole('button', { name: /^交给谁/ })); fireEvent.click(await screen.findByRole('option', { name: /店面设计师/ })); type('首页到哪一步了？')
        await waitFor(() => expect(runPlan).toHaveBeenCalledTimes(2)); expect(sent()).toMatchObject({ kind: 'do', employeeId: 'ds' })
        await waitFor(async () => expect((await box()).value).toBe('')); type('你是什么模型？')
        expect(await screen.findByText('问小哈了。答案会出现在事项里')).toBeTruthy(); expect(sent()).toMatchObject({ kind: 'question' }); await waitFor(async () => expect((await box()).value).toBe(''))
    })
    it('a tab takes its first model with it; on an item one look at the tabs is one change at most, when the menu closes', async () => {
        const setRun = vi.fn(async () => {})
        renderAt('/items/i-x', { item: async (id) => ({ ...(await base.item(id)), runs: { model: 'claude-opus-5-6', effort: null, own: { model: null, effort: null } } }), setRun })
        fireEvent.click(await screen.findByRole('button', { name: '更多' })); fireEvent.click(await screen.findByRole('menuitem', { name: '概览' }))
        const open = async () => fireEvent.click(await screen.findByRole('button', { name: /^模型和思考：/ })), tab = (name: string) => fireEvent.click(screen.getByRole('radio', { name })), on = () => screen.getAllByRole('option').find((o) => o.getAttribute('aria-selected') === 'true')?.textContent
        await open(); await screen.findByRole('radio', { name: 'Codex' })
        tab('Codex'); expect(on()).toBe('GPT-6.3 Astra'); tab('Gemini'); expect(on()).toBe('Gemini 4 Neon'); tab('Claude'); expect(on()).toMatch(/^默认/)
        fireEvent.keyDown(document.activeElement!, { key: 'Escape' }); expect(setRun).not.toHaveBeenCalled()
        await open(); tab('Codex'); expect(setRun).not.toHaveBeenCalled(); fireEvent.keyDown(document.activeElement!, { key: 'Escape' })
        await waitFor(() => expect(setRun.mock.calls).toEqual([['i-x', { model: 'gpt-6.3-astra', effort: null }]]))
    })
    it('no machine has them: no tabs, Claude as before', async () => {
        renderAt('/', { modelList: async () => ({ items: [{ id: 'claude-opus-5-6' }], default: 'claude-opus-5-6', machines: {} }) } as never)
        fireEvent.click(await screen.findByRole('button', { name: '模型和思考' }))
        await screen.findByRole('option', { name: /^Opus 5\.6/ })
        await waitFor(() => expect(screen.queryByRole('radiogroup', { name: '用哪家的' })).toBeNull())
    })
    it('runWords', () => { expect([runWords({}), runWords({ model: 'claude-opus-5-5' }), runWords({ effort: 'xhigh' }), runWords({ model: 'some-new-model' })]).toEqual(['', 'Opus 5.5', '思考很高', 'some-new-model']) })
})
