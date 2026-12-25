import { describe, expect, it } from 'bun:test'
import { Store } from '../store'
import { RECORDER_SYSTEM, parseRecorderReply, pendingTurns, recordEmployee } from './employeeRecorder'
import { EmployeeService } from './employeeService'

const userLine = (text: string) => ({ role: 'user', content: { type: 'text', text } })
const reply = (text: string) => ({ role: 'agent', content: { type: 'output', data: { type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text }] } } } })
const tick = () => new Promise((resolve) => setTimeout(resolve, 5))
const LATER = () => Date.now() + 10 * 60 * 1000

function world() {
    const store = new Store(':memory:')
    const employee = store.employees.insert({
        namespace: 'default', name: 'Ops', emoji: null, status: 'active', homePath: 'Matemind/员工/Ops', machineId: 'm1', directory: '/repo',
        agent: 'claude', model: null, permissionMode: null, accountGroup: null, timezone: 'UTC', dailyResetHour: 4, compactThreshold: 0.75, webhookSlug: null
    })
    const main = store.sessions.getOrCreateSession('main-tag', { path: '/repo', host: 'h', employeeId: employee.id }, null, 'default')
    store.employees.update(employee.id, 'default', { mainSessionId: main.id })
    const turn = async (ask: string, answer: string) => {
        const message = store.messages.addMessage(main.id, userLine(ask))
        store.messages.addMessage(main.id, reply(answer))
        await tick()
        return message
    }
    const emp = () => store.employees.get(employee.id, 'default')!
    return { store, employee, main, turn, emp }
}

describe('employee recorder', () => {
    it('reads only settled turns, the open newest one once the session is idle, and gives the model the user line and the final reply', async () => {
        const w = world()
        await w.turn('把博客上线方案写一下', '方案写好了：以实测为主线，结尾放免费 skill。')
        await w.turn('配图用哪种风格？', '我建议用前后对比图，等你定。')
        expect(pendingTurns(w.store, 'default', w.emp(), Date.now())).toHaveLength(0) // nothing settled yet
        const later = pendingTurns(w.store, 'default', w.emp(), LATER())
        expect(later.map((entry) => entry.turn.userPreview)).toEqual(['把博客上线方案写一下', '配图用哪种风格？'])
        expect(pendingTurns(w.store, 'default', w.emp(), LATER(), () => true)).toHaveLength(1) // busy: the open turn waits
    })

    it('files turns under existing and new things, sets progress, moves the cursor, and survives a bad reply', async () => {
        const w = world()
        await w.turn('把博客上线方案写一下', '方案写好了：以实测为主线。')
        await w.turn('今天天气不错', '是的。')
        let seen = ''
        const read = await recordEmployee(w.store, 'default', w.emp(), async (system, user) => {
            expect(system).toBe(RECORDER_SYSTEM)
            seen = user
            return '好的：{"turns":[{"n":1,"item":"new:上线博客方案","kind":"ask","note":"要博客上线方案"},{"n":2,"item":null,"kind":"progress","note":""}],"items":[{"item":"new:上线博客方案","progress":"方案已写好，等配图","done":false}]}'
        }, LATER())
        expect(read).toBe(2)
        expect(seen).toContain('用户：把博客上线方案写一下')
        expect(seen).toContain('员工最终回复：方案写好了：以实测为主线。')
        const [thing] = w.store.employeeItems.list('default', w.employee.id, 0)
        expect(thing).toMatchObject({ title: '上线博客方案', progress: '方案已写好，等配图', status: 'open' })
        expect(w.store.employeeItems.events([thing!.id]).get(thing!.id)!.map((event) => [event.kind, event.note, event.turnIndex])).toEqual([['ask', '要博客上线方案', 1]])
        // Read once: the next run has nothing new.
        expect(await recordEmployee(w.store, 'default', w.emp(), async () => { throw new Error('should not be called') }, LATER())).toBe(0)

        await w.turn('配图用前后对比', '好，按前后对比做。')
        await expect(recordEmployee(w.store, 'default', w.emp(), async () => 'no json here', LATER())).rejects.toThrow()
        expect(pendingTurns(w.store, 'default', w.emp(), LATER())).toHaveLength(1) // a failed run keeps the turn for next time
        await recordEmployee(w.store, 'default', w.emp(), async (_system, user) => {
            expect(user).toContain(`id=${thing!.id}「上线博客方案」`)
            return `{"turns":[{"n":1,"item":"${thing!.id}","kind":"decision","note":"选了前后对比图"}],"items":[{"item":"${thing!.id}","progress":"配图定为前后对比","done":false}]}`
        }, LATER())
        expect(w.store.employeeItems.events([thing!.id]).get(thing!.id)!.map((event) => event.kind)).toEqual(['ask', 'decision'])
        expect(w.store.employeeItems.get(thing!.id, 'default')!.progress).toBe('配图定为前后对比')
    })

    it('drops malformed entries of the model reply', () => {
        expect(parseRecorderReply('nothing', 2)).toBeNull()
        expect(parseRecorderReply('{"turns":[{"n":9,"item":"x"},{"n":1,"item":"new:A","kind":"weird","note":"n"}],"items":[{"item":""}]}', 2))
            .toEqual({ turns: [{ n: 1, item: 'new:A', kind: 'progress', note: 'n' }], items: [] })
    })
})
