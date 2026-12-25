import type { Database } from 'bun:sqlite'
import { describe, expect, it } from 'bun:test'
import { Hono } from 'hono'

import { EmployeeOverviewSchema } from '@matemind/protocol/schemas'

import { Store } from '../store'
import { createEmployeeRoutes } from '../web/routes/employees'
import { startOfDayInZone } from './employeeMemoryView'
import { EmployeeService, type EmployeeHost } from './employeeService'

/**
 * GET /api/employees/overview: one row per employee from a fixed number of queries.
 * Covers an employee with no run log, an empty inbox, and "new today" at the timezone's midnight.
 */

// 2026-12-09 01:00 in Shanghai (UTC+8) = 2026-12-08 17:00 UTC.
const NOW = Date.UTC(2026, 11, 8, 17, 0, 0)
const SHANGHAI_MIDNIGHT = Date.UTC(2026, 11, 8, 16, 0, 0)

function setup() {
    const store = new Store(':memory:')
    const db = (store as unknown as { db: Database }).db
    let sessionEmployee: string | null = null
    const host = {
        now: () => NOW,
        machineOnline: () => true,
        sessionEmployeeId: () => sessionEmployee,
        changed: () => {},
        timezone: () => 'UTC',
        fs: {
            stat: async () => ({ exists: false, mtimeMs: 0 }),
            write: async () => ({ mtimeMs: NOW })
        }
    } as unknown as EmployeeHost
    const service = new EmployeeService(store, host)
    const employee = (name: string, timezone: string) => store.employees.insert({
        namespace: 'default', name, emoji: null, status: 'active', homePath: `Matemind/员工/${name}`, machineId: 'm1',
        directory: '/tmp', agent: 'claude', model: null, permissionMode: null, accountGroup: null, timezone,
        dailyResetHour: 4, compactThreshold: 0.75, webhookSlug: null
    })
    const memory = (employeeId: string, text: string, createdAt: number, status: 'active' | 'archived' = 'active') => {
        const row = store.memories.insert({
            namespace: 'default', text, level: 'experience', scope: '', status, reason: null, source: 'employee_curator',
            sourceLabel: null, sessionId: null, said: false, support: 1, jev: null, overridden: null, replaces: null, employeeId
        })
        db.prepare('UPDATE memories SET created_at = ?, updated_at = ? WHERE id = ?').run(createdAt, createdAt, row.id)
        return row.id
    }
    return { store, service, employee, memory, actAs: (id: string) => { sessionEmployee = id } }
}

describe('employee overview', () => {
    it('counts memories created since local midnight, per employee timezone', () => {
        const h = setup()
        const sh = h.employee('上海', 'Asia/Shanghai')
        const utc = h.employee('伦敦', 'UTC')
        for (const id of [sh.id, utc.id]) {
            h.memory(id, '刚过零点', SHANGHAI_MIDNIGHT)
            h.memory(id, '零点前 1 毫秒', SHANGHAI_MIDNIGHT - 1)
            h.memory(id, '昨天', SHANGHAI_MIDNIGHT - 24 * 3600 * 1000)
            h.memory(id, '已归档', NOW - 1000, 'archived')
        }

        const overview = h.service.overview('default')
        const bySh = overview.employees.find((row) => row.employeeId === sh.id)!
        const byUtc = overview.employees.find((row) => row.employeeId === utc.id)!
        // Shanghai: only the memory at 00:00 local counts; the archived one is left out of both counts.
        expect(bySh.memoryCount).toBe(3)
        expect(bySh.memoryNewToday).toBe(1)
        // UTC: midnight is 2026-12-08 00:00Z, so both 16:00Z memories are today.
        expect(byUtc.memoryCount).toBe(3)
        expect(byUtc.memoryNewToday).toBe(2)
        expect(overview.summary).toEqual({ memoryCount: 6, memoryNewToday: 3 })
        expect(bySh.recentMemories.map((m) => m.text)).toEqual(['刚过零点', '零点前 1 毫秒', '昨天'])
        expect(EmployeeOverviewSchema.parse(overview)).toEqual(overview)
    })

    it('gives an employee with no log, no inbox, no issues and no memories nulls and zeros', () => {
        const h = setup()
        const idle = h.employee('闲置', 'Asia/Shanghai')
        expect(h.service.overview('default')).toEqual({
            employees: [{
                employeeId: idle.id, name: '闲置', status: 'active', lastLogAt: null, inboxCount: 0, openIssueCount: 0,
                memoryCount: 0, memoryNewToday: 0, recentMemories: []
            }],
            summary: { memoryCount: 0, memoryNewToday: 0 }
        })
        expect(h.service.overview('other')).toEqual({ employees: [], summary: { memoryCount: 0, memoryNewToday: 0 } })
    })

    it('records the last run-log time, counts open issues (no inbox any more), keeps 3 memories cut to 120 chars', async () => {
        const h = setup()
        const busy = h.employee('忙碌', 'UTC')
        h.employee('闲置', 'UTC')
        h.actAs(busy.id)
        await h.service.log('default', 'clone-1', 'note', '一行日志')

        h.store.employees.openIssue('default', busy.id, '问题甲')
        h.store.employees.openIssue('default', busy.id, '完全不同的问题乙')
        h.store.employees.closeIssue('default', busy.id, '问题甲')

        const long = '长'.repeat(119) + '😀尾巴'
        h.memory(busy.id, '最早', NOW - 4000)
        h.memory(busy.id, '第三', NOW - 3000)
        h.memory(busy.id, '第二', NOW - 2000)
        h.memory(busy.id, long, NOW - 1000)

        const [row, idle] = h.service.overview('default').employees
        expect(row.lastLogAt).toBe(NOW)
        expect(row.inboxCount).toBe(0)
        expect(row.openIssueCount).toBe(1)
        expect(row.memoryCount).toBe(4)
        expect(row.recentMemories.map((m) => m.text)).toEqual(['长'.repeat(119) + '😀', '第二', '第三'])
        expect(row.recentMemories[0].createdAt).toBe(NOW - 1000)
        expect(idle.lastLogAt).toBeNull()
    })

    it('serves /employees/overview instead of treating "overview" as an employee id', async () => {
        const h = setup()
        h.employee('甲', 'UTC')
        const app = new Hono<{ Variables: { namespace: string } }>()
        app.use('/api/*', async (c, next) => { c.set('namespace', 'default'); await next() })
        app.route('/api', createEmployeeRoutes((() => ({ getEmployeeService: () => h.service })) as never))
        const response = await app.request('/api/employees/overview')
        expect(response.status).toBe(200)
        const body = EmployeeOverviewSchema.parse(await response.json())
        expect(body.employees.map((row) => row.name)).toEqual(['甲'])
    })
})

describe('startOfDayInZone', () => {
    it('handles the zone offset and DST days', () => {
        expect(startOfDayInZone(NOW, 'Asia/Shanghai')).toBe(SHANGHAI_MIDNIGHT)
        expect(startOfDayInZone(SHANGHAI_MIDNIGHT - 1, 'Asia/Shanghai')).toBe(SHANGHAI_MIDNIGHT - 24 * 3600 * 1000)
        // New York springs forward on 2026-03-08: midnight is still EST (UTC-5); the next day's is EDT (UTC-4).
        expect(startOfDayInZone(Date.UTC(2026, 2, 8, 17), 'America/New_York')).toBe(Date.UTC(2026, 2, 8, 5))
        expect(startOfDayInZone(Date.UTC(2026, 2, 9, 17), 'America/New_York')).toBe(Date.UTC(2026, 2, 9, 4))
        expect(startOfDayInZone(NOW, 'Not/AZone')).toBe(Date.UTC(2026, 11, 8))
    })
})
