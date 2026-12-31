/** Tests only: a hub with two employees the user writes to, and rounds that end when the test says so. */
import { Hono } from 'hono'
import type { ItemSummary, Overview } from '@matemind/protocol/v2'
import { Store } from '../../store'
import { bootV2 } from '../boot'
import { VirtualClock } from '../kernel/clock'
import { getLinesRuntime } from './runtime'
import { FakeRunner } from './testkit'

export const HOUR = 3_600_000, MAIN = 'line-main-V'
export async function app() {
    const store = new Store(':memory:'), db = store.database, clock = new VirtualClock(Date.UTC(2026, 0, 3, 1))
    for (const [id, name] of [['V', '橱窗编辑'], ['W', 'Cake Owner']] as const) store.employees.insert({ id, namespace: 'default', name, emoji: null, status: 'active', homePath: name, machineId: 'm1', directory: '/tmp', agent: 'claude', model: null, permissionMode: null, accountGroup: null, timezone: 'UTC', dailyResetHour: 4, compactThreshold: 0.75, webhookSlug: null })
    const v2 = await bootV2({ db, clock }), runner = new FakeRunner(), s = getLinesRuntime(v2.kernel).scheduler
    v2.kernel.executors.register('claude', runner)
    v2.kernel.liveness = runner as never
    await s.ensureEmployeeMainLines([{ id: 'V', createdAt: 1 }, { id: 'W', createdAt: 2 }])
    clock.advance(10 * 24 * HOUR)
    const hono = new Hono(); v2.router.mount(hono)
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const http = async (method: string, path: string, body?: unknown): Promise<any> => (await hono.request(`/api/v2${path}`, { method, ...(body ? { body: JSON.stringify(body), headers: { 'content-type': 'application/json' } } : {}) })).json()
    let n = 0
    const rid = () => `r${n++}`
    const settle = async () => { await s.drain(); await s.tick(); await s.drain() }
    const say = async (text: string, employeeId = 'V') => { clock.advance(1000); const r = await http('POST', '/compose', { text, attachmentIds: [], to: { kind: 'employee', employeeId }, requestId: rid() }); await settle(); return r }
    /** The round that runs there ends with an answer. */
    const answer = async (lineId = MAIN) => {
        clock.advance(1000)
        const sid = s.line(lineId)!.current_session_id!, round = runner.lastRound(sid)
        runner.session(sid).presence = 'idle'
        await s.onReady({ sessionId: sid as never, roundId: round.roundId, bindingVersion: round.bindingVersion, outcome: 'success', turnMessageId: 'x' } as never); await s.drain()
    }
    const items = async () => (await http('GET', '/items?status=active')).items as ItemSummary[]
    const row = async (id = MAIN) => (await items()).find((i) => i.line.id === id)
    const update = (op: object, id = MAIN) => http('POST', `/lines/${id}/update`, { ...op, requestId: rid() })
    const counts = async (id = 'V') => ((await http('GET', '/overview')) as Overview).employees.find((e) => e.employeeId === id)
    return { v2, db, s, clock, settle, runner, http, rid, say, answer, items, row, update, counts }
}
