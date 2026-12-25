import { z } from 'zod'
import { describeSpec, isValidTimezone, ScheduleSpecSchema, type ScheduleSpec } from '@matemind/protocol/schedules'
import { compareNeeds, taskNeeds, visibleWorkTasks, waitingSession, type CompanionArea } from '@matemind/protocol'
import type { Policy } from './planner'
/** Limits of a task draft (the v1 task engine is gone; the companion keeps its own copy). */
const DRAFT_LIMITS = { goal: 120, nonGoals: 3, criteriaMin: 3, criteriaMax: 6, questions: 3, optionsMin: 2, optionsMax: 4 } as const

/** Only constructed by an authenticated caller in the Hub. No arbitrary network address or
 * HTTP method ever crosses the model boundary. A preview may supply an even narrower port. */
export type Workspace = {
    owner: string
    /** Configured by the host only when both frontends use this exact Hub. */
    mateSharesHub?: boolean
    /** Dedicated training Hub only. No planner or runner may be started. */
    practiceSession?: string
    dispatch: (path: string, init: RequestInit) => Promise<Response>
} & ({ source?: 'Matemind'; policy: Policy } | { source: 'Mate'; policy: { write: false; transcript: false } })

export const idSchema = z.string().regex(/^[A-Za-z0-9_-]{1,128}$/)
const item = z.object({ id: idSchema, name: z.string().min(1) })
const employee = item.extend({ updatedAt: z.number(), status: z.enum(['active', 'paused', 'retired']) })
const schedule = item.extend({
    enabled: z.boolean(), updatedAt: z.number(), timezone: z.string(), spec: ScheduleSpecSchema
})
const task = item.extend({ status: z.string(), guide: z.object({ state: z.string() }) })
const clock = z.number().int().nonnegative()
const workTask = task.extend({
    status: z.enum(['active', 'guiding', 'done', 'abandoned']),
    updatedAt: clock,
    run: z.object({
        phase: z.string(),
        decisions: z.array(z.object({
            id: idSchema, askedAt: clock, question: z.string(), answer: z.object({}).nullable()
        })),
        report: z.object({ at: clock }).nullish()
    }).nullable()
})
const workGroup = z.object({ group: z.object({ id: idSchema, archivedAt: clock.nullish() }) })
// Strip IDs, notes, paths, default choices, precedents and full instructions.
const outline = z.object({
    goal: z.string().min(1),
    criteria: z.array(z.object({ text: z.string().min(1) })).min(DRAFT_LIMITS.criteriaMin).max(DRAFT_LIMITS.criteriaMax),
    questions: z.array(z.object({
        text: z.string().min(1),
        options: z.array(z.object({ label: z.string().min(1) })).min(DRAFT_LIMITS.optionsMin).max(DRAFT_LIMITS.optionsMax)
    })).max(DRAFT_LIMITS.questions),
    nonGoals: z.array(z.string().min(1)).max(DRAFT_LIMITS.nonGoals)
})
export type DraftOutline = z.infer<typeof outline>
const session = z.object({
    id: idSchema, active: z.boolean(), thinking: z.boolean(),
    metadata: z.object({
        name: z.string().nullish(),
        summary: z.object({ text: z.string() }).nullish()
    }).nullish()
})
const lastTurn = z.object({
    turns: z.array(z.object({
        sessionId: idSchema, status: z.enum(['open', 'closed']), assistantPreview: z.string().nullable()
    })).max(1)
})

export type Row = { id: string; label: string; detail: string; revision?: number; enabled?: boolean }
export type Need = Row & {
    at: number
    kind: 'decision' | 'draft' | 'verdict' | 'request'
    questions?: number
    approvals?: number
}
export type List = { summary: string; rows: Row[] }
export type Change =
    | { area: 'people' | 'schedules'; kind: 'toggle'; id: string; label: string; revision: number; enabled: boolean }
    | { area: 'tasks'; kind: 'task'; text: string; sessionId?: string }
    | { area: 'schedules'; kind: 'schedule'; text: string; sessionId: string; timezone: string; spec: ScheduleSpec }

export function labelOf(raw: string, max = 90) {
    const text = raw.replace(/\s+/g, ' ').trim()
    // Session previews may contain credentials. Never speak them, and withhold a suspect excerpt entirely.
    if (/bearer |https?:\/\/|(?:password|api.?key|token|secret|口令|令牌|密钥|密码|验证码|私钥)|[a-zA-Z0-9_+-]{26,}/i.test(text)) return '内容已隐藏，请到原页面查看'
    return text.length > max ? text.slice(0, max) + '…' : text
}

function sessionRow(s: z.infer<typeof session>): Row {
    return {
        id: s.id, label: labelOf(s.metadata?.name || s.metadata?.summary?.text || '未命名会话'),
        detail: !s.active ? '已离线' : s.thinking ? '正在思考' : '在线'
    }
}

// Titles and decision questions belong on the evidence card only. A task name
// can start with a goal and continue with the full repository path or prompt.
export function workTitle(value: string) {
    const first = value.slice(0, 180).split(/[\r\n]|[（(]?(?:仓库|目录|路径)?\s*(?:[a-zA-Z]:\\|[~\/]|https?:\/\/)|[\w.+-]+@[\w.-]+/)[0]
        .replace(/^(?:(?:目标|任务)[:：]\s*|在\s+)/, '').trim()
    return labelOf(first || '请到工作台查看标题', 58)
}

const employeeState = { active: '在岗', paused: '已暂停', retired: '已离岗' }

function personRow(p: z.infer<typeof employee>): Row {
    return {
        id: p.id, label: labelOf(p.name), detail: employeeState[p.status], revision: p.updatedAt,
        enabled: p.status === 'retired' ? undefined : p.status === 'active'
    }
}

function scheduleRow(s: z.infer<typeof schedule>): Row {
    return {
        id: s.id, label: labelOf(s.name), revision: s.updatedAt, enabled: s.enabled,
        detail: (s.enabled ? '已启用' : '已暂停') + ' · ' + describeSpec(s.spec, s.timezone) + ' · ' + s.timezone
    }
}

export class WorkspaceError extends Error {
    constructor(readonly status: number) { super('Cannot verify work result') }
}

export class Work {
    constructor(private readonly workspace: Workspace, private readonly signal: AbortSignal) {}

    async activity() {
        const { sessions } = await this.request('sessions', z.object({
            sessions: z.array(session.pick({ id: true, active: true, thinking: true }))
        }))
        const online = sessions.filter(s => s.active)
        return { online: online.length, thinking: online.filter(s => s.thinking).length }
    }

    /** Only an item in a fresh, authorized workbench snapshot can expand.
     * The independent Mate port grants summary access only. */
    async draftOutline(row: Need) {
        if (this.workspace.source === 'Mate' || row.kind !== 'draft' || !row.id.startsWith('draft:')) {
            throw new WorkspaceError(403)
        }
        const id = idSchema.parse(row.id.slice('draft:'.length))
        const { task: detail } = await this.request('tasks/' + id, z.object({
            task: task.extend({ updatedAt: clock, draft: outline.nullish() })
        }))
        if (detail.id !== id || detail.status !== 'guiding' || detail.guide.state !== 'ready' ||
            detail.updatedAt !== row.revision || workTitle(detail.name) !== row.label || !detail.draft) {
            throw new WorkspaceError(409)
        }
        return detail.draft
    }

    /** One authenticated snapshot of the inputs used by the workbench. A
     * failed archive, task or session read must never become an empty inbox. */
    async needs(): Promise<Need[]> {
        const live = session.omit({ thinking: true }).extend({
            updatedAt: clock, pendingRequestsCount: z.number().int().nonnegative(),
            pendingQuestionsCount: z.number().int().nonnegative().optional()
        })
        const [{ sessions }, { tasks }, { groups }] = await Promise.all([
            this.request('sessions', z.object({ sessions: z.array(live) })),
            this.request('tasks?view=summary', z.object({ tasks: z.array(workTask) })),
            this.request('groups', z.object({ groups: z.array(workGroup) }))
        ])
        const now = Date.now()
        const needs: Need[] = []
        for (const t of visibleWorkTasks(tasks, groups)) {
            const { decisions, review } = taskNeeds(t, now)
            if (!decisions.length && !review) continue
            const label = workTitle(t.name)
            for (const d of decisions) {
                needs.push({ id: 'decision:' + t.id + ':' + d.id, label, kind: 'decision',
                    at: d.askedAt, revision: d.askedAt, detail: '等你决定 · ' + workTitle(d.question) })
            }
            if (review) needs.push({
                ...review, id: review.kind + ':' + t.id, label, revision: t.updatedAt,
                detail: review.kind === 'draft' ? '确认草案 · 核对目标和验收标准' : '验收报告 · 核对结果和证据'
            })
        }
        for (const s of sessions) {
            if (!waitingSession(s)) continue
            const questions = s.pendingQuestionsCount ?? 0
            const approvals = s.pendingRequestsCount - questions
            if (approvals < 0) throw new WorkspaceError(502)
            needs.push({
                id: 'request:' + s.id, label: workTitle(s.metadata?.name || '未命名会话'),
                kind: 'request', at: s.updatedAt, revision: s.updatedAt, questions, approvals,
                detail: [questions && questions + ' 个问题等你回答', approvals && approvals + ' 项请求等你确认']
                    .filter(Boolean).join('，')
            })
        }
        return needs.sort((a, b) => compareNeeds(a, b, now))
    }

    private async request<T>(path: string, schema: z.ZodType<T>, body?: object, revision?: number): Promise<T> {
        this.signal.throwIfAborted()
        if (body && !this.workspace.policy.write) throw new WorkspaceError(403)
        const response = await this.workspace.dispatch('/api/' + path, {
            method: body ? (revision !== undefined ? 'PATCH' : 'POST') : 'GET',
            body: body ? JSON.stringify(body) : undefined,
            headers: body ? {
                'content-type': 'application/json',
                ...(revision !== undefined ? { 'if-match': '"' + revision + '"' } : {})
            } : undefined,
            signal: this.signal, redirect: 'error'
        })
        if (!response.ok) {
            await response.body?.cancel()
            throw new WorkspaceError(response.status)
        }
        const value = schema.parse(await response.json())
        this.signal.throwIfAborted()
        return value
    }

    async list(area: CompanionArea): Promise<List> {
        switch (area) {
            case 'people': {
                const { employees } = await this.request('employees', z.object({ employees: z.array(employee) }))
                const count = (state: string) => employees.filter(p => p.status === state).length
                return {
                    summary: '共 ' + employees.length + ' 位数字员工，' + count('active') + ' 位在岗，' +
                        count('paused') + ' 位暂停。' + (count('retired') ? count('retired') + ' 位已离岗。' : ''),
                    rows: employees.map(personRow)
                }
            }
            case 'schedules': {
                const { schedules } = await this.request('schedules', z.object({ schedules: z.array(schedule) }))
                const enabled = schedules.filter(s => s.enabled).length
                return {
                    summary: '共 ' + schedules.length + ' 项定时任务，' + enabled + ' 项启用，' + (schedules.length - enabled) + ' 项暂停。',
                    rows: schedules.map(scheduleRow)
                }
            }
            case 'sessions': {
                const { sessions } = await this.request('sessions', z.object({ sessions: z.array(session) }))
                const rows = sessions.map(sessionRow)
                return { summary: '可见 ' + rows.length + ' 个会话，' + sessions.filter(s => s.active).length + ' 个在线。', rows }
            }
            case 'tasks': {
                const { tasks } = await this.request('tasks?view=summary', z.object({ tasks: z.array(item.extend({ status: z.string() })) }))
                return { summary: '查到 ' + tasks.length + ' 项任务。', rows: tasks.map(t => ({
                    id: t.id, label: labelOf(t.name), detail: ({ active: '进行中', guiding: '起草中', done: '已结束', abandoned: '已放弃' } as Record<string, string>)[t.status] ?? '未知'
                })) }
            }
            case 'groups': {
                const result = await this.request('groups', z.object({
                    groups: z.array(z.object({ group: item.extend({ kind: z.enum(['chat', 'task']) }) }))
                }))
                const groups = result.groups.map(g => g.group).filter(g => g.kind === 'chat')
                return { summary: '可见 ' + groups.length + ' 个群聊。', rows: groups.map(g => ({ id: g.id, label: labelOf(g.name), detail: '群聊' })) }
            }
            case 'machines': {
                const { machines } = await this.request('machines', z.object({ machines: z.array(z.object({ id: idSchema })) }))
                return { summary: '现在有 ' + machines.length + ' 台机器在线。', rows: [] }
            }
            // The regular gallery GET can mint public links. Never call it from a read-only turn.
            default: throw new WorkspaceError(403)
        }
    }

    async selectedSession(id: string) {
        const result = await this.request('sessions/' + idSchema.parse(id), z.object({ session }))
        if (result.session.id !== id) throw new WorkspaceError(409)
        return sessionRow(result.session)
    }

    async latest(id: string) {
        if (!this.workspace.policy.transcript) throw new WorkspaceError(403)
        const result = await this.request('sessions/' + idSchema.parse(id) + '/turns?limit=1', lastTurn)
        const row = result.turns[0]
        if (row && row.sessionId !== id) throw new WorkspaceError(409)
        return row && { closed: row.status === 'closed', preview: row.assistantPreview ? labelOf(row.assistantPreview, 240) : null }
    }

    async inspect(area: 'people' | 'schedules', id: string) {
        const key = idSchema.parse(id)
        const row = area === 'people'
            ? personRow((await this.request('employees/' + key, z.object({ employee }))).employee)
            : scheduleRow((await this.request('schedules/' + key, z.object({ schedule }))).schedule)
        if (row.id !== id) throw new WorkspaceError(409)
        return row
    }

    /** Called once for a consumed proposal. A response alone is insufficient: read back the object. */
    async apply(change: Change, sent: () => void): Promise<{ text: string; state: string; reference: string }> {
        if (!this.workspace.policy.write) throw new WorkspaceError(403)
        if (change.kind === 'task') {
            if (change.sessionId) await this.selectedSession(change.sessionId)
            sent()
            const created = await this.request('tasks', z.object({ task }), {
                text: change.text, draft: !this.workspace.practiceSession, fromSessionId: change.sessionId
            })
            const id = created.task.id
            const back = await this.request('tasks/' + id, z.object({ task }))
            if (back.task.id !== id || back.task.name !== created.task.name) throw new WorkspaceError(409)
            if (this.workspace.practiceSession) {
                if (back.task.status !== 'active') throw new WorkspaceError(409)
                return { text: '练习任务建好了，没有启动执行。', state: '练习区 · 已创建', reference: id }
            }
            return {
                text: back.task.guide.state === 'failed' ? '任务已创建，但起草失败。'
                    : '任务已创建。起草和执行进度请看任务页。',
                state: back.task.guide.state === 'failed' ? '已创建 · 起草失败' : '已创建', reference: id
            }
        }
        if (change.kind === 'schedule') {
            await this.selectedSession(change.sessionId)
            sent()
            const created = await this.request('schedules', z.object({ schedule }), {
                fromSessionId: change.sessionId, timezone: change.timezone, spec: change.spec,
                name: change.text.slice(0, 120), prompt: change.text, enabled: false
            })
            const s = await this.request('schedules/' + created.schedule.id, z.object({ schedule: schedule.extend({ prompt: z.string() }) }))
            if (s.schedule.id !== created.schedule.id || s.schedule.enabled || s.schedule.prompt !== change.text ||
                s.schedule.timezone !== change.timezone || JSON.stringify(s.schedule.spec) !== JSON.stringify(change.spec)) throw new WorkspaceError(409)
            return { text: '定时已保存，尚未启用。', state: '已保存 · 未启用', reference: s.schedule.id }
        }
        const current = await this.inspect(change.area, change.id)
        if (current.revision === undefined || current.revision !== change.revision || current.label !== change.label || current.enabled !== !change.enabled) throw new WorkspaceError(409)
        sent()
        if (change.area === 'people') {
            const { employee: p } = await this.request('employees/' + current.id, z.object({ employee }), { status: change.enabled ? 'active' : 'paused' }, current.revision)
            if (p.id !== current.id) throw new WorkspaceError(409)
        } else {
            const { schedule: s } = await this.request('schedules/' + current.id, z.object({ schedule }), { enabled: change.enabled }, current.revision)
            if (s.id !== current.id) throw new WorkspaceError(409)
        }
        const back = await this.inspect(change.area, change.id)
        if (back.enabled !== change.enabled || back.label !== change.label) throw new WorkspaceError(409)
        return { state: back.detail, text: (change.area === 'people' ? '这位数字员工' : '这项定时任务') + (change.enabled ? '已恢复。' : '已暂停。'), reference: current.id }
    }
}

/** Derive local wall time from the user's actual words, not from a model-invented timestamp. */
export function scheduleFor(question: string, timezone?: string): ScheduleSpec | undefined {
    if (!timezone || !isValidTimezone(timezone)) return
    const days = /工作日|周一到周五/.test(question) ? 'weekdays' : /每天|每日/.test(question) ? 'daily' : null
    if (/每天|每日/.test(question) && days === 'weekdays') return
    if (!days || /每周[一二三四五六日天]|周末|节假日|每月|明天|今天|下周|每隔|除外|除了/.test(question)) return
    const times = Array.from(question.matchAll(/(上午|早上|中午|下午|晚上|凌晨)?\s*(\d{1,2}|[零〇一二两三四五六七八九十]{1,3})\s*(?:[:：](\d{1,2})|[点时](半|一刻|三刻|[零〇一二两三四五六七八九十]{1,3}分?|\d{1,2}分?)?)/g))
    if (times.length !== 1) return
    const [, part, clock, minute, extra] = times[0]
    const number = (raw: string): number => {
        if (/^\d{1,2}$/.test(raw)) return Number(raw)
        const s = raw.replace('两', '二').replace('〇', '零').replace(/^零(?=.)/, '')
        if (!/^(?:[零一二三四五六七八九]|[一二三四五六七八九]?十[一二三四五六七八九]?)$/.test(s)) return NaN
        const digit = (d: string) => '零一二三四五六七八九'.indexOf(d)
        const [tens, units] = s.split('十')
        return units !== undefined ? (tens ? digit(tens) : 1) * 10 + (units ? digit(units) : 0) : digit(s)
    }
    let hour = number(clock)
    if ((part && (hour > 12 || hour === 0)) || /左右|大概|差一刻|到.{0,5}点|或|大约/.test(question.replace('周一到周五', ''))) return
    if (/\d{1,2}[:：](?:\d{3}|\d{1,2}[:：])|(?:点|时)(?:半|一刻|三刻)\d/.test(question)) return
    if (part && ['下午', '晚上', '中午'].includes(part) && hour < 12) hour += 12
    if ((part === '凌晨' || part === '晚上') && hour === 12) hour = 0
    const minutes = extra === '半' ? 30 : extra === '一刻' ? 15 : extra === '三刻' ? 45
        : number(minute ?? extra?.replace('分', '') ?? '0')
    const spec = ScheduleSpecSchema.safeParse({ kind: days, time: [hour, minutes].map(n => String(n).padStart(2, '0')).join(':') })
    return spec.success ? spec.data : undefined
}
