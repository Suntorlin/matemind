import { toSessionSummary } from '@matemind/protocol'
import { getSessionTitle } from '@/lib/session-title'
import type { ApiClient } from '@/api/client'
import type { Session, SessionSummary, TaskView } from '@/types/api'
import { keyFor, type Fact, type Scope, type Snapshot } from './dialogue'

export type ReadPort = Pick<ApiClient, 'getTasks' | 'getSessions' | 'getSession' | 'getTask'>
const phases = {
    planning: '正在拆分任务', running: '正在执行', integrating: '正在合并改动', reviewing: '正在复核',
    fixing: '正在返工', delivering: '正在整理交付', reporting: '等你验收', accepted: '你已接受交付'
}
const guide = { starting: '正在启动', drafting: '正在拟定验收项', ready: '等你确认草案', failed: '起草失败', confirmed: '草案已确认' }

function fromTask(task: TaskView): Pick<Snapshot, 'phase' | 'facts'> {
    const facts: Fact[] = []
    const run = task.run
    const closed = task.status === 'abandoned' || task.status === 'done' || run?.phase === 'accepted'
    const phase = task.status === 'abandoned' ? '任务已放弃' : run?.phase === 'accepted' ? phases.accepted
        : task.status === 'done' ? '任务已标记结束' : run ? phases[run.phase] : guide[task.guide.state]
    if (!phase) throw Error('Unknown phase')
    if (!closed) {
        if (run?.phase === 'reporting' || (!run && task.guide.state === 'ready')) {
            facts.push({ key: 'review', kind: 'review', label: phase, evidence: '请在任务页核对。' })
        }
        for (const d of run?.decisions ?? []) {
            if (d.answer !== null || d.asked) continue
            facts.push({ key: 'choice:' + d.id, kind: 'choice', label: d.question, evidence: '待决定' })
        }
        for (const key of new Set(run?.signals.filter(s => s.kind === 'approval').map(s => s.key))) {
            facts.push({ key: 'permission:' + key, kind: 'permission', label: '权限提示', evidence: '请回任务页确认是否仍需处理。' })
        }
    }
    const review = run?.review
    const previous = run && ['planning', 'running', 'fixing', 'reviewing', 'integrating'].includes(run.phase)
    for (const c of task.acceptance) {
        const results = review?.results.filter(r => r.criterionId === c.id)
        const r = results?.length === 1 && !previous ? results[0] : null
        const result = !r?.evidence.trim() ? 'unknown' : r.status === 'met' ? 'pass' : r.status === 'not_met' ? 'fail' : 'unknown'
        const label = { unknown: '待核实', pass: '通过', fail: '未通过' }[result]
        facts.push({
            key: 'check:' + c.id, kind: 'check', label: c.text, result,
            evidence: r && review ? '第 ' + review.round + ' 轮 · ' + label + ' · ' + r.evidence.slice(0, 400)
                : previous && review ? '正在更新，旧复核结果不代表当前状态。' : '没有有效复核记录。'
        })
    }
    if (run?.delivery && !previous) {
        facts.push({ key: 'delivery', kind: 'note', label: '交付方陈述', evidence: run.delivery.conclusion.slice(0, 300) })
    }
    return { phase: phase + '。', facts }
}

function requests(s: SessionSummary, label: string): Fact[] {
    const total = s.pendingRequestsCount
    const questions = s.pendingQuestionsCount ?? 0
    if (![total, questions].every(n => Number.isSafeInteger(n) && n >= 0) || questions > total) throw Error('Invalid count')
    const facts: Fact[] = []
    if (questions) facts.push({ key: s.id + ':question', kind: 'question', count: questions, label, evidence: questions + ' 个问题待回答' })
    if (total > questions) facts.push({
        key: s.id + ':permission', kind: 'permission', count: total - questions, label, evidence: total - questions + ' 项请求待确认'
    })
    return facts
}

function fromSessions(sessions: SessionSummary[]): Pick<Snapshot, 'phase' | 'facts'> {
    if (sessions.some(s => typeof s.active !== 'boolean' || typeof s.thinking !== 'boolean')) throw Error('Invalid session')
    const active = sessions.filter(s => s.active)
    const busy = active.filter(s => s.thinking)
    const facts: Fact[] = []
    for (const s of active) {
        const label = getSessionTitle(s).slice(0, 120)
        if (s.thinking) facts.push({ key: 'busy:' + s.id, kind: 'session', target: { kind: 'session', id: s.id }, label, evidence: '正在思考', result: 'busy' })
        for (const item of requests(s, label)) facts.push({ ...item, target: { kind: 'session', id: s.id } })
    }
    return { phase: '当前有 ' + active.length + ' 个在线会话，' + busy.length + ' 个正在思考。', facts }
}

function fromSession(session: Session): Pick<Snapshot, 'phase' | 'facts'> {
    if (typeof session.active !== 'boolean' || typeof session.thinking !== 'boolean') throw Error('Invalid session')
    const summary = toSessionSummary(session)
    let phase = !summary.active ? '会话已离线，无法确认最新进度。' : summary.thinking
        ? '这个会话正在思考。' : '会话在线，当前没有在思考。'
    const facts = summary.active ? requests(summary, '当前会话') : []
    facts.push({
        key: 'session-state', kind: 'session', label: '会话状态',
        result: summary.active && summary.thinking ? 'busy' : 'idle',
        evidence: !summary.active ? '已离线' : summary.thinking ? '在线，正在思考' : '在线，当前没有在思考'
    })
    const progress = summary.todoProgress
    if (progress && summary.active) {
        phase += '待办共 ' + progress.total + ' 项，已完成 ' + progress.completed + ' 项。'
        for (const item of session.todos ?? []) {
            facts.push({
                key: 'todo:' + item.id, kind: 'todo', label: item.content,
                evidence: { completed: '已完成', pending: '未开始', in_progress: '进行中' }[item.status]
            })
        }
    }
    return { phase, facts }
}

/** The only work reads. Re-check every question against the logged-in identity. */
export async function readWork(api: ReadPort, scope: Scope): Promise<Snapshot> {
    const base = { key: keyFor(scope), kind: scope.kind, checked: Date.now() }
    if (scope.kind === 'overview') {
        return { ...base, title: '在线会话', ...fromSessions((await api.getSessions()).sessions) }
    }
    if (scope.kind === 'tasks') {
        const { tasks } = await api.getTasks()
        const active = tasks.filter(task => task.status === 'active')
        const drafts = tasks.filter(task => task.status === 'guiding')
        const facts = [...active, ...drafts].map((task): Fact => ({
            key: 'task:' + task.id, target: { kind: 'task', id: task.id },
            kind: 'task', label: task.name, evidence: task.run ? phases[task.run.phase] : guide[task.guide.state]
        }))
        const phase = '有 ' + active.length + ' 项任务尚未结束，另有 ' + drafts.length + ' 项草案。'
        return { ...base, title: '任务列表', phase, facts }
    }
    if (scope.kind === 'session') {
        const { session } = await api.getSession(scope.id)
        if (session.id !== scope.id) throw Error('Different session')
        return { ...base, title: getSessionTitle(session), offline: !session.active, ...fromSession(session) }
    }
    const task = await api.getTask(scope.id)
    if (task.id !== scope.id) throw Error('Different task')
    return { ...base, title: task.name, ...fromTask(task) }
}
