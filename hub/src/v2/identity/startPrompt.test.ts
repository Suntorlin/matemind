/** What a session is told about itself when it starts. */
import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Store } from '../../store'
import { bootV2 } from '../boot'
import { VirtualClock } from '../kernel/clock'
import { readInstanceFlags } from '../kernel/flags'
import { getLinesRuntime } from '../lines/module'
import { FakeRunner } from '../lines/testkit'
import { setPosition } from './roles'
import { BEFORE_ASKING, FILES_ELSEWHERE, TO_THE_OWNER, WHO_DOES_WHAT, WRITE_DOWN } from './startPrompt'

const VAULT = mkdtempSync(join(tmpdir(), 'matemind-start-')), old = process.env.MATEMIND_VAULT_DIR
beforeAll(() => { process.env.MATEMIND_VAULT_DIR = VAULT })
afterAll(() => { if (old === undefined) delete process.env.MATEMIND_VAULT_DIR; else process.env.MATEMIND_VAULT_DIR = old; rmSync(VAULT, { recursive: true, force: true }) })

async function app() {
    const store = new Store(':memory:')
    store.employees.insert({ id: 'a', namespace: 'default', name: '小秘书', emoji: null, status: 'active', homePath: 'Matemind/员工/小秘书', machineId: 'mac', directory: '/w/a', agent: 'claude', model: null, permissionMode: null, accountGroup: null, timezone: 'Asia/Tokyo', dailyResetHour: 4, compactThreshold: 0.75, webhookSlug: null })
    const home = join(VAULT, 'Matemind/员工/小秘书')
    mkdirSync(home, { recursive: true })
    writeFileSync(join(home, 'SOUL.md'), '# 小秘书\n- 我是谁：我是秘书\n'); writeFileSync(join(home, 'AGENTS.md'), '每天归档。交给分身做。\n')
    const v2 = await bootV2({ db: store.database, clock: new VirtualClock(Date.UTC(2026, 11, 23, 1)), flags: readInstanceFlags({}) })
    const runner = new FakeRunner(), rt = getLinesRuntime(v2.kernel)
    v2.kernel.executors.register('claude', runner)
    runner.presence = (id: string) => rt.presence.presence(id)
    rt.employeeSource = () => [{ id: 'a', createdAt: 1 }]
    await rt.scheduler.ensureEmployeeMainLines(rt.employeeSource())
    return { store, v2, runner, s: rt.scheduler, main: rt.scheduler.store.slotLine('default', 'a', 'main')! }
}

describe('the start of a session', () => {
    test('main line and item both know who they are; neither is told of the other things of the employee', async () => {
        const t = await app(), user = { kind: 'user' } as const
        await t.s.post(user, { requestId: 'm', to: [t.main], kind: 'message', text: '在吗', workLineId: t.main })
        const item = await t.s.open(user, { kind: 'clone', requestId: 'i', parentId: t.main, upstream: 'user', employeeId: 'a', title: '整理会议纪要', brief: '整理会议纪要', message: { text: '整理会议纪要' } })
        await t.s.tick(); await t.s.drain()
        expect(t.runner.spawns).toHaveLength(2)
        const of = (id: string) => t.runner.spawns.find((x) => x.lineId === (id as never))!.systemPrompt!
        for (const id of [t.main, item.lineId]) {
            expect(of(id)).toContain('你是数字员工「小秘书」（employee/a）')
            expect(of(id)).toContain('我是秘书')
            expect(of(id)).toContain('每天归档')
            expect(of(id)).toContain(BEFORE_ASKING)
            expect(of(id)).toContain(WRITE_DOWN)
        }
        expect(of(t.main)).toContain('这是你和用户的主对话')
        expect(of(t.main)).not.toContain('整理会议纪要')
        expect(of(item.lineId)).toContain('这个对话只做一件事')
        // Only an item stands on the list of the user.
        expect([of(t.main), of(item.lineId)].map((p) => p.includes('waiting_on'))).toEqual([false, true])
    })

    test('before asking: a go-ahead for the same step is enough, a small change of Matemind goes live, the order of things is not theirs to settle', () => {
        expect(BEFORE_ASKING).toContain('说的是同一个动作、同一个东西，就照做，不发卡')
        expect(BEFORE_ASKING).toContain('按规程直接上线')
        expect(BEFORE_ASKING).toContain('线索，不算同意')
        expect(BEFORE_ASKING).not.toContain('先后自己定'); expect(BEFORE_ASKING).not.toContain('先修哪个')
    })

    test('what to recommend: four short lines after how to ask, and none of them loosens what is always asked first', () => {
        const lines = BEFORE_ASKING.split('\n'), from = lines.findIndex((l) => l.startsWith('怎么推荐：')), four = lines.slice(from, from + 4)
        expect(lines[from - 1]).toStartWith('怎么问：')
        expect(lines[from + 4]).toStartWith('旁支问题')
        for (const [i, part] of ['推荐做完整版，不推荐「先做一小步」', '推荐不动，最好不问', '给成品和图', '自己做完再说'].entries()) expect(four[i]).toContain(part)
        expect(four[3]).toContain('这四行不放宽花钱、删除、推送、对外发送、生产数据：照旧先问')
        expect(four.every((l) => l.length <= 80)).toBe(true)
        expect(lines.some((l) => l.startsWith('一定要问：生产环境写数据、花钱、对外发送'))).toBe(true)
    })

    test('who talks with the user hands long work out and knows whose it is; a clone it sent does the work itself', async () => {
        const t = await app(), user = { kind: 'user' } as const
        const staff = (id: string, name: string, soul: string) => {
            t.store.employees.insert({ id, namespace: 'default', name, emoji: null, status: 'active', homePath: `Matemind/员工/${name}`, machineId: 'mac', directory: `/w/${id}`, agent: 'claude', model: null, permissionMode: null, accountGroup: null, timezone: 'Asia/Tokyo', dailyResetHour: 4, compactThreshold: 0.75, webhookSlug: null })
            mkdirSync(join(VAULT, 'Matemind/员工', name), { recursive: true }); writeFileSync(join(VAULT, 'Matemind/员工', name, 'SOUL.md'), soul)
        }
        staff('d', '店面设计师', '- 我是谁：我管两件事。\n  1. 界面和视觉方向。\n- 我的语气：短\n')
        staff('o', '小哈', '- 我是谁：替用户盯着所有员工。\n'); setPosition(t.v2.kernel.db, 'default', 'o', 'overseer', 1)
        const item = await t.s.open(user, { kind: 'clone', requestId: 'i', parentId: t.main, upstream: 'user', employeeId: 'a', title: '汇总', brief: '汇总', message: { text: '汇总' } })
        await t.s.tick(); await t.s.drain()
        const by = t.s.actorForSession(t.s.line(item.lineId)!.current_session_id!)!
        const clone = await t.s.open(by, { kind: 'clone', requestId: 'c', parentId: item.lineId, title: '出图', brief: '出图', message: { text: '出图' } })
        await t.s.tick(); await t.s.drain()
        const of = (id: string) => t.runner.spawns.find((x) => x.lineId === (id as never))!.systemPrompt!
        expect(of(item.lineId)).toContain('你是这里的负责人')
        expect(of(item.lineId)).not.toContain('直接做完')
        // Nobody carries what the others do: one line says where to look it up.
        for (const id of [item.lineId, clone.lineId]) { expect(of(id).split('find kind=employee')).toHaveLength(2); expect(of(id)).not.toContain('界面和视觉方向') }
        expect(of(clone.lineId)).toContain(WHO_DOES_WHAT)
        expect(of(item.lineId)).not.toContain('同事和他们管的事')
        const found = (await t.v2.mcp.call('find', by, { kind: 'employee', query: '视觉' })).body as { items: { ref: string; title: string }[] }
        expect(found.items).toMatchObject([{ ref: 'employee/d', title: '店面设计师：界面和视觉方向' }])
        expect(of(clone.lineId)).toContain('平常在这个对话里直接做完')
        expect(of(clone.lineId)).not.toContain('你是这里的负责人')
    })

    test('a clone is told that its owner reads what it says, and sends no report; one on another machine sends its pictures; who talks with the user hears nothing of it', async () => {
        const t = await app(), user = { kind: 'user' } as const
        const item = await t.s.open(user, { kind: 'clone', requestId: 'i', parentId: t.main, upstream: 'user', employeeId: 'a', title: '汇总', brief: '汇总', message: { text: '汇总' } })
        await t.s.post(user, { requestId: 'm', to: [t.main], kind: 'message', text: '在吗', workLineId: t.main })
        await t.s.tick(); await t.s.drain()
        const by = t.s.actorForSession(t.s.line(item.lineId)!.current_session_id!)!
        const here = await t.s.open(by, { kind: 'clone', requestId: 'c1', parentId: item.lineId, title: '出图', brief: '出图', message: { text: '出图' } })
        const there = await t.s.open(by, { kind: 'clone', requestId: 'c2', parentId: item.lineId, title: '出图', brief: '出图', placement: { machineId: 'vm', directory: '/w/a' } as never, message: { text: '出图' } })
        await t.s.tick(); await t.s.drain()
        const of = (id: string) => t.runner.spawns.find((x) => x.lineId === (id as never))!.systemPrompt!
        const says = (id: string) => [TO_THE_OWNER, FILES_ELSEWHERE, '要写报告就用 report_create'].map((text) => of(id).includes(text))
        expect(says(here.lineId)).toEqual([true, false, false])
        expect(says(there.lineId)).toEqual([true, true, false])
        for (const id of [t.main, item.lineId]) expect(says(id)).toEqual([false, false, true])
        // Above the rules, which stay as the user wrote them.
        expect(of(here.lineId).indexOf(TO_THE_OWNER)).toBeLessThan(of(here.lineId).indexOf('<employee-soul>'))
    })
})
