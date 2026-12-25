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
    return { v2, runner, s: rt.scheduler, main: rt.scheduler.store.slotLine('default', 'a', 'main')! }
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
        }
        expect(of(t.main)).toContain('这是你和用户的主对话')
        expect(of(t.main)).not.toContain('整理会议纪要')
        expect(of(item.lineId)).toContain('这个对话只做一件事')
    })
})
