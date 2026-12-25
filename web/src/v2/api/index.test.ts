import { afterEach, describe, expect, it, vi } from 'vitest'
import { createSource } from './index'

afterEach(() => { vi.unstubAllGlobals(); localStorage.clear() })

describe('createSource', () => {
    it('production: a failing hub never falls back to demo data; the page gets the hub error', async () => {
        vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('Failed to fetch') }))
        localStorage.setItem('v2.source', 'mock') // even a remembered demo choice is ignored
        const s = createSource({ url: (p) => `http://hub${p}`, token: () => 't' }, { allowDemo: false })
        expect(await s.ready).toBe('hub')
        expect(s.kind).toBe('hub')
        await expect(s.home()).rejects.toThrow()
    })

    it('dev server: no v2 hub (no answer) falls back to demo data', async () => {
        vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('Failed to fetch') }))
        const s = createSource({ url: (p) => `http://hub${p}`, token: () => 't' }, { allowDemo: true })
        expect(await s.ready).toBe('mock')
    })
})

describe('counts read 「3 件在做 · 1 件暂停」', () => {
    it('paused lines are counted apart; no paused part when none is paused', async () => {
        const { counted } = await import('./model')
        expect(counted([{ paused: false }, { paused: true }, { paused: true }])).toBe('1 件在做 · 2 件暂停')
        expect(counted([{ paused: false }])).toBe('1 件在做')
    })
})

describe('an item as rounds, one question a round', () => {
    it('each thing you said opens a round; answers join it; answers before you spoke make their own; report links and blocks are its reports', async () => {
        const { roundsOf, reportsOf } = await import('./rounds')
        const a = (id: string, text: string, blocks: never[] = []) => ({ id, role: 'agent' as const, employeeId: 'e', when: '10:12', text, blocks, memories: 0 })
        const rounds = roundsOf([
            a('a0', '我先说一句'),
            { id: 'm1', role: 'me', text: '做个对比' }, a('a1', '好'), a('a2', '见 [对比报告](https://mate.example/share/r/AbCdEfGhIjKlMnOpQrSt)'),
            { id: 'm2', role: 'me', text: '再改改' }, { ...a('t', ''), thinking: true },
        ])
        expect(rounds.map((r) => [r.q?.text ?? null, r.a.map((x) => x.id)])).toEqual([[null, ['a0']], ['做个对比', ['a1', 'a2']], ['再改改', []]])
        expect(reportsOf(rounds[1]!)).toEqual([{ key: 'AbCdEfGhIjKlMnOpQrSt', title: '对比报告' }])
        expect(reportsOf(roundsOf([{ id: 'm', role: 'me', text: 'q' }, a('x', 'https://mate.example/share/r/ZZZZZZZZZZZZZZZZZZZZ')])[0]!)[0]!.title).toBe('')
    })
})

describe('a pause reads 暂停, whatever the reason', () => {
    it('trial, user or no reason: 暂停', async () => {
        const { pauseText } = await import('./model')
        expect(pauseText('trial')).toBe('暂停')
        expect(pauseText('user')).toBe('暂停')
        expect(pauseText(undefined)).toBe('暂停')
    })
})

describe('one set of states and real domain names (second walk)', () => {
    it('a domain shows its registry label (by key or alias), else the key with a capital', async () => {
        const { domainName, setDomainLabels } = await import('./hub')
        expect(domainName('qihao')).toBe('Qihao')
        setDomainLabels([{ key: 'market-room', label: '市场周会', aliases: ['growth'] }])
        expect(domainName('market-room')).toBe('市场周会')
        expect(domainName('Growth')).toBe('市场周会')
    })
})

describe('a migrated question keeps only its words (v1 session envelopes)', () => {
    it('a message from another session says who wrote it, and nothing that only sessions need', async () => {
        const { cleanQuestion } = await import('./rounds')
        const head = (who: string, kind = 'tell') => `[Matemind 消息 · from=${who} · kind=${kind} · thread=t1]\n`
        expect(cleanQuestion(`${head('session/0000aa01（🛠️ Matemind · v2 界面：按店面设计师风格实现（A 机））')}记忆树的接口合进去了`)).toEqual({ from: 'Matemind', text: '记忆树的接口合进去了' })
        expect(cleanQuestion(`[Matemind 消息 · from=session/1（🎨 店面设计师 · 领域 · Web） · kind=ask · thread=t1 · deadline=2026-12-21T01:02:03.456Z]\n选哪个？`)).toEqual({ from: '店面设计师', text: '选哪个？' })
        expect(cleanQuestion(`[Matemind 转交] 这条消息原本发给 「返工 1」（session/0000aa02），它已结束，由你接手。\n\n${head('session/1（🛠️ Matemind）')}请不要做这次返工`)).toEqual({ from: 'Matemind', text: '请不要做这次返工' })
        expect(cleanQuestion(`[Matemind 合并消息] 你忙的时候排进来 2 条群消息。一起读完。\n\n--- 第 1 条 ---\n${head('session/1（🎨 店面设计师）')}第一句\n\n--- 第 2 条 ---\n${head('session/2（🚀 橱窗编辑）')}第二句`)).toEqual({ from: '店面设计师、橱窗编辑', text: '店面设计师：第一句\n\n橱窗编辑：第二句' })
        expect(cleanQuestion('[分身「领域 · 规范（免费 skill）」（00000000-0000-4000-8000-0000000ff257）发来] 做完了')).toEqual({ from: '规范', text: '做完了' })
        expect(cleanQuestion('[MATEMIND_TASK_WORK] 任务 d2a3a39e74a0：请拆成子任务。')).toEqual({ from: '任务', text: '请拆成子任务。' })
        expect(cleanQuestion(`${head('hub')}No answer to your ask (thread=t1) came before the deadline`).from).toBe('系统')
        expect(cleanQuestion(`${head('session/1')}x`).from).toBe('另一位员工')
        expect(cleanQuestion('做个对比')).toEqual({ from: null, text: '做个对比' })
        expect(cleanQuestion('[急] 做个对比')).toEqual({ from: null, text: '[急] 做个对比' })
    })
})

describe('a schedule run in words, no 跑', () => {
    it('在做 / 做完了 / 没做成：<reason> / 这次跳过', async () => {
        const { runWords } = await import('./hub')
        expect(runWords({ status: 'started' })).toBe('在做')
        expect(runWords({ status: 'done' })).toBe('做完了')
        expect(runWords({ status: 'failed', note: '额度用完了' })).toBe('没做成：额度用完了')
        expect(runWords({ status: 'failed' })).toBe('没做成')
        expect(runWords({ status: 'skipped' })).toBe('这次跳过')
        expect(runWords({ status: 'skipped', note: '上一次还没做完' })).toBe('这次跳过：上一次还没做完')
    })
})

describe('one pause line everywhere', () => {
    it('暂停：<reason>; 暂停 when the hub gives none', async () => {
        const { pauseLine } = await import('./model')
        expect(pauseLine('trial')).toBe('暂停：还在试用期，等你放开')
        expect(pauseLine('draft')).toBe('暂停：先记下了，还没交给员工开工')
        expect(pauseLine('migrated')).toBe('暂停：从旧系统迁来，还没继续')
        expect(pauseLine('user')).toBe('暂停：你暂停的')
        expect(pauseLine('manual')).toBe('暂停：维护的时候暂停的，还没放开')
        expect(pauseLine('spawn_failed')).toBe('暂停：连着几次没能开工，系统暂停了')
        expect(pauseLine(undefined)).toBe('暂停')
    })
    it('a reason the page does not know is never shown', async () => {
        const { pauseLine, pauseWhy } = await import('./model')
        for (const r of ['quota_guard', 'flood of wakes', '同一分钟唤起 30 次：line-1', 'toString']) {
            expect(pauseLine(r)).toBe('暂停')
            expect(pauseWhy(r)).toBeNull()
        }
    })
})

describe('a line moved from v1 under a draft hold is not 先记下', () => {
    it('draft + legacyRef → 暂停：从旧系统迁来，还没继续; a plain draft stays 先记下', async () => {
        const { pauseLine } = await import('./model')
        expect(pauseLine('draft', true)).toBe('暂停：从旧系统迁来，还没继续')
        expect(pauseLine('draft', false)).toBe('暂停：先记下了，还没交给员工开工')
        expect(pauseLine('trial', true)).toBe('暂停：还在试用期，等你放开')
    })
})

describe('a cron in words, never raw (「每天 10 */3 * * *」 was on screen)', () => {
    it('steps, lists, weekdays; unreadable says so in words', async () => {
        const { scheduleWhen, runWords } = await import('./hub')
        expect(scheduleWhen('10 */3 * * *')).toBe('每 3 小时一次，10 分开始')
        expect(scheduleWhen('0 */2 * * *')).toBe('每 2 小时一次，整点开始')
        expect(scheduleWhen('*/15 * * * *')).toBe('每 15 分钟一次')
        expect(scheduleWhen('0 9,18 * * *')).toBe('每天 09:00、18:00')
        expect(scheduleWhen('30 9 * * 1-5')).toBe('工作日 09:30')
        expect(scheduleWhen('5 * * * 1')).toBe('每周一，每小时 5 分')
        expect(scheduleWhen('0 9 * 1 *')).toBe('每年 1 月每天 09:00')
        expect(scheduleWhen('0 9 * *')).toBe('时间没看懂，重新写一个')
        expect(scheduleWhen('0 9 * * *')).not.toMatch(/\*/)
        expect(runWords({ status: 'succeeded' })).toBe('做完了')
        expect(runWords({ status: 'prepared' })).toBe('在做')
    })
})
