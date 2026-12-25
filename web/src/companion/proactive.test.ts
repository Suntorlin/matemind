import { describe, expect, it, vi } from 'vitest'
import type { WorkItem } from './workItems'
import { BUBBLE_MS, LATER_MS, needEvents, Proactive, PROACTIVE_KEY, ProactiveStore, type NeedEvent } from './proactive'

const t = (key: string, p: Record<string, string | number> = {}) => key + JSON.stringify(p)

function memory() {
    const data = new Map<string, string>()
    return { getItem: (k: string) => data.get(k) ?? null, setItem: (k: string, v: string) => { data.set(k, v) }, data }
}

const ev = (id: string, at = 1): NeedEvent => ({ id, kind: 'verdict', line: id + ' 等你验收。', detail: id + ' 详情', taskId: 't-' + id, sessionId: null, at })

/** A device that already ran once, so old items are not baselined away. */
function rig(store = memory(), now = { t: 1_000 }) {
    const say = vi.fn()
    const s = new ProactiveStore(store)
    s.setInit()
    const p = new Proactive(s, { say }, () => now.t)
    return { p, say, store, now, s }
}

describe('needEvents: only the workbench 「需要你」 kinds', () => {
    const base = { ownerId: null, title: '', titleKey: null, work: '', workKey: null, state: 'need', at: 1, thinking: false, taskId: null, sessionId: null, clone: false, phase: null, decision: null, stuckAt: null } as const
    it('keeps verdict, decision and request; drops drafts and anything not waiting on the user', () => {
        const items: WorkItem[] = [
            { ...base, id: 'task:a', kind: 'verdict', work: '修语音', taskId: 'a', at: 3 },
            { ...base, id: 'decision:b:1', kind: 'decision', title: '用哪个方案？', work: '招牌', taskId: 'b', at: 2, decision: { taskId: 'b', decisionId: '1', options: ['A', 'B'], context: null } },
            { ...base, id: 'request:s', kind: 'request', titleKey: 'workbench.item.question', work: '小哈', sessionId: 's', at: 4 },
            { ...base, id: 'task:c', kind: 'draft', work: '草稿', taskId: 'c' },
            { ...base, id: 'task:d', kind: 'task', state: 'running', work: '跑着', taskId: 'd' }
        ]
        const out = needEvents(items, t)
        expect(out.map(e => e.id)).toEqual(['request:s', 'task:a', 'decision:b:1'])
        expect(out[1].line).toBe('companion.need.verdict{"name":"修语音"}')
        expect(out[2].detail).toContain('"options":"A、B"')
        expect(out[0]).toMatchObject({ kind: 'request', sessionId: 's', taskId: null })
    })
})

describe('Proactive', () => {
    it('reports a new event once: a bubble and one spoken line', () => {
        const { p, say } = rig()
        p.update([ev('a')])
        expect(p.snapshot().current?.id).toBe('a')
        expect(say).toHaveBeenCalledWith('a 等你验收。')
        p.update([ev('a')])
        p.dismiss()
        p.update([ev('a')])
        expect(p.snapshot().current).toBeUndefined()
        expect(say).toHaveBeenCalledOnce()
    })

    it('does not report it again after a page refresh (the record is on the device)', () => {
        const store = memory()
        const first = rig(store)
        first.p.update([ev('a')])
        expect(first.say).toHaveBeenCalledOnce()
        expect(store.data.get(PROACTIVE_KEY)).toContain('"a"')
        // A new window reads the same record.
        const say = vi.fn()
        const again = new Proactive(new ProactiveStore(store), { say }, () => 2_000)
        again.update([ev('a')])
        expect(again.snapshot().current).toBeUndefined()
        expect(say).not.toHaveBeenCalled()
    })

    it('「稍后」: quiet for 30 minutes, then reports it once more', () => {
        const { p, say, now } = rig()
        p.update([ev('a')])
        p.later()
        expect(p.snapshot().current).toBeUndefined()
        now.t += LATER_MS - 1
        p.update([ev('a')])
        expect(p.snapshot().current).toBeUndefined()
        expect(say).toHaveBeenCalledOnce()
        now.t += 1
        p.update([ev('a')])
        expect(p.snapshot().current?.id).toBe('a')
        expect(say).toHaveBeenCalledTimes(2)
        // Shown again counts as told: no third time.
        p.dismiss()
        now.t += LATER_MS
        p.update([ev('a')])
        expect(say).toHaveBeenCalledTimes(2)
    })

    it('免打扰: no sound, no bubble, only the amber dot; opening the panel puts it out', () => {
        const { p, say, s } = rig()
        p.setDnd(true)
        expect(s.dnd).toBe(true)
        p.update([ev('a'), ev('b')])
        expect(say).not.toHaveBeenCalled()
        expect(p.snapshot()).toEqual({ current: undefined, quiet: 2 })
        p.seeQuiet()
        expect(p.snapshot().quiet).toBe(0)
        // Turning it off does not read out what came in meanwhile.
        p.setDnd(false)
        p.update([ev('a'), ev('b')])
        expect(say).not.toHaveBeenCalled()
        expect(p.snapshot().current).toBeUndefined()
    })

    it('turning 免打扰 on hides a bubble that is up', () => {
        const { p } = rig()
        p.update([ev('a')])
        p.setDnd(true)
        expect(p.snapshot().current).toBeUndefined()
    })

    it('念给我听 reads the detail and keeps the bubble; 打开 returns where to go', () => {
        const { p, say } = rig()
        p.update([ev('a')])
        p.readAloud()
        expect(say).toHaveBeenLastCalledWith('a 详情')
        expect(p.snapshot().current?.id).toBe('a')
        expect(p.open()).toMatchObject({ id: 'a', taskId: 't-a' })
        expect(p.snapshot().current).toBeUndefined()
    })

    it('one bubble at a time, newest first; waits while the standby bubble shows the user\'s words', () => {
        const { p, say } = rig()
        p.update([ev('b', 2), ev('a', 1)], true)
        expect(say).not.toHaveBeenCalled()
        p.update([ev('b', 2), ev('a', 1)])
        expect(p.snapshot().current?.id).toBe('b')
        p.later()
        p.update([ev('b', 2), ev('a', 1)])
        expect(p.snapshot().current?.id).toBe('a')
    })

    it('hides a bubble when the thing is handled elsewhere, or after two minutes', () => {
        const { p, now } = rig()
        p.update([ev('a')])
        p.update([])
        expect(p.snapshot().current).toBeUndefined()
        p.update([ev('b')])
        now.t += BUBBLE_MS
        p.update([ev('b')])
        expect(p.snapshot().current).toBeUndefined()
    })

    it('first run on a device: what already waits counts as told', () => {
        const say = vi.fn()
        const p = new Proactive(new ProactiveStore(memory()), { say }, () => 1)
        p.update([ev('old')])
        expect(say).not.toHaveBeenCalled()
        p.update([ev('old'), ev('new', 2)])
        expect(say).toHaveBeenCalledWith('new 等你验收。')
    })
})
