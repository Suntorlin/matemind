/**
 * 休眠: the process of an idle session is ended; the line, its words and its files stay as they are. The next words for
 * the line start it again, and it goes on with the same conversation (scheduler.runSpawn, resumeFrom).
 *
 * A session goes to sleep after idleMs (deliveredMs when its work is handed in). Sooner, the longest idle first, when its
 * machine runs short of memory (pressureIdleMs, until enough is free) or holds more than maxAwake sessions (manyIdleMs). Never while something still runs or waits in it: the hub looks at its tables,
 * the CLI at its processes and timers ('sleep-check'). When either cannot tell, it stays awake.
 *
 * MATEMIND_IDLE_RELEASE: off (default) | dry (writes down who would sleep, ends nothing) | on.
 * MATEMIND_IDLE_RELEASE_MINUTES: idle this long, instead of 360 (handed in: 60 at most).
 */
import type { SessionId } from '@matemind/protocol/v2'
import { newId } from '../kernel/ids'
import type { V2Kernel } from '../kernel/ports'
import type { LinesRuntime } from './runtime'
import type { LineRow } from './store'
import { scrub } from './steps'

export type SleepMode = 'off' | 'dry' | 'on'
export const sleepModeOf = (raw: string | undefined): SleepMode => (raw === 'on' || raw === 'dry' ? raw : 'off')

const MIN = 60_000
export const SLEEP = {
    /** Look this often. */
    everyMs: 30_000,
    /** Idle this long: asleep. In a week of the old version a quiet of 6 hours was broken 43 times a day, one of 2 hours 94 times. */
    idleMs: 6 * 60 * MIN,
    /** The same for work that is handed in. */
    deliveredMs: 60 * MIN,
    /**
     * More sessions than this on one machine: from manyIdleMs on, longest idle first. An hour, as long as the prompt cache holds: one
     * woken sooner may write its whole conversation to the cache again. Work that is
     * handed in sleeps after deliveredMs anyway, so this is for the work that is still open.
     */
    maxAwake: 15,
    manyIdleMs: 60 * MIN,
    /** Short of memory above highPct: from this long on, longest idle first, down to lowPct. */
    pressureIdleMs: 10 * MIN,
    highPct: 80,
    lowPct: 65,
    /** Still in use: ask its CLI again after this. */
    againMs: 10 * MIN,
    /** Somebody still owes it an answer, or it owes one. After a day nobody is on it: the answer wakes it all the same. */
    askMs: 24 * 60 * MIN,
    /** Memory is short this long and there is nobody left to put to sleep: the user hears of it. */
    warnMs: 3 * MIN,
    /** Share of the time everything on the machine stood still for memory (cgroup full avg60). */
    stallPct: 40,
}
export type SleepOptions = typeof SLEEP

/** What the instance says about it, over the usual figures. */
export function sleepOptionsOf(minutes: string | undefined): Partial<SleepOptions> {
    const n = Number(minutes)
    return minutes?.trim() && Number.isFinite(n) && n > 0 ? { idleMs: n * MIN, deliveredMs: Math.min(n * MIN, SLEEP.deliveredMs) } : {}
}

export interface Leftover { pid: number; command: string; cwd: string | null; ageSec: number; rssMb: number; ports: number[]; connections: number; detached: boolean }
export interface SleepReport { busy: string[]; leftovers: Leftover[]; rssMb: number }
export type SleepAnswer = { ok: true; closed: Leftover[]; rssMb: number } | { ok: false; busy: string[] }
export interface MachineMemory { usedPct: number; limitMb: number; stallPct: number | null; name: string }

/** The session layer, as the sleeper needs it. */
export interface SleepPort {
    /** Null = its conversation can be taken up again on that machine in that folder; else why not. */
    cannotResume(sessionId: string, machineId: string | null, directory: string | null): string | null
    machineOf(sessionId: string): string | null
    lastWordsAt(sessionId: string): number | null
    check(sessionId: string): Promise<SleepReport>
    /** Looks once more and closes the servers nobody uses. */
    settle(sessionId: string): Promise<SleepAnswer>
    machines(): string[]
    memory(machineId: string): MachineMemory | null
}

type Why = 'idle' | 'memory' | 'many'
interface Candidate { line: LineRow; sessionId: string; machineId: string; idleMs: number }

export class Sleeper {
    private lastLook = 0
    private looking = false
    private readonly awakeUntil = new Map<string, number>()
    private readonly why = new Map<string, { busy: string[]; rssMb: number }>()
    /** dry: these would sleep now, so they do not count as awake. */
    private readonly noted = new Set<string>()
    private readonly draining = new Set<string>()
    private readonly shortSince = new Map<string, number>()
    private readonly o: SleepOptions

    constructor(private readonly kernel: V2Kernel, private readonly rt: LinesRuntime, private readonly port: SleepPort, readonly mode: SleepMode, options: Partial<SleepOptions> = {}) {
        this.o = { ...SLEEP, ...options }
    }

    async tick(now: number): Promise<number> {
        if (this.looking || now - this.lastLook < this.o.everyMs) return 0
        this.lastLook = now
        this.looking = true
        try {
            return await this.look(now)
        } finally {
            this.looking = false
        }
    }

    private async look(now: number): Promise<number> {
        const idle = this.mode === 'off' ? [] : this.candidates(now)
        for (const sid of this.noted) if (!idle.some((c) => c.sessionId === sid)) this.noted.delete(sid) // it worked again
        let slept = 0
        for (const machineId of new Set([...this.port.machines(), ...idle.map((c) => c.machineId)])) {
            const memory = this.port.memory(machineId)
            if (memory && memory.usedPct > this.o.highPct) this.draining.add(machineId)
            if (!memory || memory.usedPct <= this.o.lowPct) this.draining.delete(machineId)
            let used = memory?.usedPct ?? 0
            const here = idle.filter((c) => c.machineId === machineId)
            let over = this.awakeOn(machineId) - this.o.maxAwake
            for (const c of here) {
                const short = this.draining.has(machineId) && used > this.o.lowPct
                const usual = c.line.status === 'delivered' ? this.o.deliveredMs : this.o.idleMs
                const why = c.idleMs >= usual ? 'idle' : short && c.idleMs >= this.o.pressureIdleMs ? 'memory' : over > 0 && c.idleMs >= this.o.manyIdleMs ? 'many' : null
                if (!why) continue
                if ((this.awakeUntil.get(c.sessionId) ?? 0) > now) continue
                const freed = await this.putToSleep(c, why, now)
                if (freed === null) continue
                slept++
                over--
                if (memory && this.mode === 'on') used -= (freed / memory.limitMb) * 100
            }
            this.warn(machineId, memory, used, here, now)
        }
        for (const [sid, until] of this.awakeUntil) if (until <= now) this.awakeUntil.delete(sid)
        return slept
    }

    /** How many sessions of lines run on this machine, busy ones too. */
    private awakeOn(machineId: string): number {
        return this.kernel.db.query<{ sid: string }, [string]>(`SELECT current_session_id AS sid FROM work_lines WHERE namespace = ? AND current_session_id IS NOT NULL AND status IN ('running','blocked','delivered')`)
            .all(this.kernel.namespace).filter((r) => this.kernel.liveness.presence(r.sid as SessionId) !== 'offline' && !this.noted.has(r.sid) && this.port.machineOf(r.sid) === machineId).length
    }

    /** Idle sessions whose line has nothing on its way, longest idle first. */
    private candidates(now: number): Candidate[] {
        const { scheduler: s } = this.rt, db = this.kernel.db
        const lines = db.query<LineRow, [string]>(`SELECT * FROM work_lines WHERE namespace = ? AND current_session_id IS NOT NULL AND status IN ('running','blocked','delivered')`).all(this.kernel.namespace)
        return lines.flatMap((line): Candidate[] => {
            const sessionId = line.current_session_id!
            if (this.kernel.liveness.presence(sessionId as SessionId) !== 'idle') return []
            if (s.store.activeRoundForDest(line.id) || s.store.activeRoundForSession(sessionId) || s.store.pendingFor(line.id, 1).length) return []
            const idleMs = now - this.lastActivity(line.id, sessionId)
            if (idleMs < Math.min(this.o.pressureIdleMs, this.o.manyIdleMs, this.o.idleMs, this.o.deliveredMs) || this.asked(line.id, now)) return []
            const machineId = this.port.machineOf(sessionId), place = s.effectivePlacement(line.id)
            if (!machineId || this.port.cannotResume(sessionId, place.machineId ?? machineId, place.directory ?? null)) return []
            return [{ line, sessionId, machineId, idleMs }]
        }).sort((a, b) => b.idleMs - a.idleMs)
    }

    private lastActivity(lineId: string, sessionId: string): number {
        const row = this.kernel.db.query<{ bound: number | null; round: number | null }, [string, string]>(
            `SELECT (SELECT max(bound_at) FROM line_bindings WHERE session_id = ?1) AS bound,
                    (SELECT max(coalesce(finished_at, created_at)) FROM line_rounds WHERE destination_line_id = ?2) AS round`).get(sessionId, lineId)!
        return Math.max(row.bound ?? 0, row.round ?? 0, this.port.lastWordsAt(sessionId) ?? 0)
    }

    /** An ask of the last day is open: it waits for the answer, or somebody waits for its answer. A question to the user does not count: his answer wakes it. */
    private asked(lineId: string, now: number): boolean {
        const since = now - this.o.askMs
        return !!this.kernel.db.query(
            `SELECT 1 FROM work_lines w WHERE w.kind = 'ask' AND w.status IN ('opening','running','blocked') AND w.created_at >= ?1
               AND (w.parent_id = ?2 OR EXISTS (SELECT 1 FROM line_queue q WHERE q.work_line_id = w.id AND q.kind = 'ask' AND q.destination_line_id = ?2)) LIMIT 1`).get(since, lineId)
    }

    /** Megabytes that came free, or null when it stays awake. */
    private async putToSleep(c: Candidate, why: Why, now: number): Promise<number | null> {
        const stay = (busy: string[], rssMb = 0) => {
            this.awakeUntil.set(c.sessionId, now + this.o.againMs)
            this.why.set(c.sessionId, { busy, rssMb })
            return null
        }
        const say = (error: unknown) => stay([`问不到会话：${String(error).slice(0, 80)}`])
        const report = await this.port.check(c.sessionId).catch(say)
        if (!report) return null
        if (report.busy.length) return stay(report.busy, report.rssMb)
        if (this.mode === 'dry') {
            this.write(c, why, now, report.leftovers, report.rssMb, 'dry')
            this.noted.add(c.sessionId)
            this.awakeUntil.set(c.sessionId, now + this.o.askMs) // written down once a day
            return report.rssMb
        }
        const done = await this.port.settle(c.sessionId).catch(say)
        if (!done) return null
        if (!done.ok) return stay(done.busy, report.rssMb)
        const kept = report.leftovers.filter((l) => l.detached)
        // Words may have come while its CLI looked: then it stays awake, and hears what was closed.
        const gone = await this.rt.scheduler.letSleep(c.line.id, c.sessionId)
        this.write(c, why, now, [...done.closed, ...kept], done.rssMb, gone ? 'on' : 'missed')
        this.why.delete(c.sessionId)
        return gone ? done.rssMb : null
    }

    private write(c: Candidate, why: Why, now: number, left: Leftover[], rssMb: number, mode: 'on' | 'dry' | 'missed'): void {
        if (mode === 'missed' && !left.some((l) => !l.detached)) return
        const services = left.map((l) => ({ ports: l.ports, command: scrub(l.command).slice(0, 400), cwd: l.cwd, closed: !l.detached && mode !== 'dry' }))
        this.kernel.db.query(`INSERT INTO line_sleeps (id, namespace, line_id, session_id, machine_id, mode, why, idle_ms, freed_mb, services, slept_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
            .run(newId('sl', now), this.kernel.namespace, c.line.id, c.sessionId, c.machineId, mode, why, c.idleMs, rssMb, JSON.stringify(services), now)
    }

    /** Memory is short and sleep does not help (nobody left, or it is switched off): one card per machine, gone when it is over. */
    private warn(machineId: string, memory: MachineMemory | null, used: number, here: Candidate[], now: number): void {
        const key = `memory:${machineId}`
        const short = !!memory && ((used > this.o.highPct) || (memory.stallPct ?? 0) > this.o.stallPct)
        if (!short) {
            this.shortSince.delete(machineId)
            this.kernel.inbox.settle?.(key)
            return
        }
        const since = this.shortSince.get(machineId) ?? now
        this.shortSince.set(machineId, since)
        if (now - since < this.o.warnMs || this.kernel.db.query(`SELECT 1 FROM inbox_items WHERE namespace = ? AND dedupe_key = ? AND status IN ('open','seen')`).get(this.kernel.namespace, key)) return
        const title = (id: string) => this.rt.scheduler.store.spec(id)?.title ?? id
        const held = here.flatMap((c) => { const w = this.why.get(c.sessionId); return w ? [{ ...w, title: title(c.line.id) }] : [] }).sort((a, b) => b.rssMb - a.rssMb).slice(0, 3)
        this.kernel.inbox.put({
            kind: 'fault', title: `${memory.name} 内存吃紧，新会话可能起不来`, lineId: null, employeeId: this.rt.scheduler.supervisorId(), dedupeKey: key,
            payload: {
                ruleKey: 'machine_memory', target: `machine:${machineId}`,
                detail: [
                    `已用 ${Math.round(used)}%${memory.stallPct === null ? '' : `，因内存卡住的时间占 ${Math.round(memory.stallPct)}%`}。`,
                    this.mode === 'on' ? '空闲的会话都已休眠，还是不够。' : '空闲会话自动休眠没有打开。',
                    held.length ? `占着没法休眠的：${held.map((h) => `${h.title}（${h.rssMb} MB，${h.busy[0] ?? ''}）`).join('；')}` : '',
                ].join(''),
            },
        })
    }
}

/** Its idle session was ended and nothing woke it since. */
export function isAsleep(db: V2Kernel['db'], lineId: string): boolean {
    return !!db.query(`SELECT 1 FROM work_lines w JOIN line_sleeps z ON z.line_id = w.id AND z.mode = 'on' AND z.woke_at IS NULL WHERE w.id = ? AND w.current_session_id IS NULL AND w.status IN ('running','blocked','delivered') LIMIT 1`).get(lineId)
}

/** What was closed or left running while the line slept, for its first round afterwards. Said once per round. */
export function sleepNote(kernel: V2Kernel, lineId: string, roundId: string): string {
    const rows = kernel.db.query<{ id: string; services: string }, [string, string]>(
        `SELECT id, services FROM line_sleeps WHERE line_id = ? AND mode IN ('on','missed') AND services <> '[]' AND (told_round IS NULL OR told_round = ?) ORDER BY slept_at`).all(lineId, roundId)
    if (!rows.length) return ''
    for (const r of rows) kernel.db.query('UPDATE line_sleeps SET told_round = ? WHERE id = ?').run(roundId, r.id)
    const all = rows.flatMap((r) => JSON.parse(r.services) as { ports: number[]; command: string; cwd: string | null; closed: boolean }[])
    const say = (s: (typeof all)[number]) => `- 端口 ${s.ports.join('、') || '无'}：${s.command}${s.cwd ? `（目录 ${s.cwd}）` : ''}`
    const closed = all.filter((s) => s.closed), left = all.filter((s) => !s.closed)
    return [
        ...(closed.length ? ['你空闲时 Matemind 让这个会话休眠过，顺手关了下面没人连的服务。还要用就照原命令重开：', ...closed.map(say)] : []),
        ...(left.length ? ['下面这些还开着，不用了就自己关：', ...left.map(say)] : []),
    ].join('\n')
}
