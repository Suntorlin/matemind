/**
 * Schedules (all paused), open work (→ task lines, paused), issue inbox items, and read-only
 * links to old sessions.
 */
import type { Database } from 'bun:sqlite'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { isAbsolute, join } from 'node:path'
import { field, sampleIds, stats, type MigrationStep, type SampleCheck } from '../context'
import { findOldToolNames, rewriteToolNames } from '../toolNames'
import { count, legacyRef, NS, parseJson, upsert } from '../util'
import { mainLineId } from './employees'
import { canonicalDomain } from './memory'

/** AD-17: a draft hold. Releasing it (handing the item to its employee) lets the scheduler start a session. */
export const MIGRATION_HOLD_REASON = 'migrated' // an item moved from v1 reads 暂停：从旧系统迁来，还没继续 (was 'draft')

/* ---------------------------------------------------------------- schedules */

type V1Schedule = {
    id: string; name: string; prompt: string; prompt_file: string | null; machine_id: string; directory: string; agent: string
    model: string | null; think_effort: string | null; permission_mode: string | null; account_id: string | null; worktree: number
    max_minutes: number; spec: string; timezone: string; enabled: number; employee_id: string | null; session_target: string
    created_at: number; updated_at: number
}

/** v1 spec JSON → the v2 `cron` text. Non-cron kinds use an @-form the schedule owner parses. */
export function specToCron(spec: string): string {
    const s = parseJson<{ kind?: string; expr?: string; time?: string; at?: number }>(spec, {})
    switch (s.kind) {
        case 'cron': return s.expr ?? '@manual'
        case 'daily': {
            const [h, m] = (s.time ?? '00:00').split(':').map((x) => Number(x))
            return `${m ?? 0} ${h ?? 0} * * *`
        }
        case 'once': return `@once ${new Date(s.at ?? 0).toISOString()}`
        default: return '@manual'
    }
}

export function keyLineId(employeeId: string, key: string): string {
    return `line-key-${employeeId}-${key}`
}

function ensureKeyLine(dst: Database, employeeId: string, key: string, at: number, now: number): string {
    const id = keyLineId(employeeId, key)
    upsert(dst, 'work_lines', {
        id, namespace: NS, kind: 'key', parent_id: null, root_id: id, depth: 0, upstream: 'system', current_session_id: null,
        status: 'opening', status_version: 0, expected_delivery: 'none', created_at: at, updated_at: now, closed_at: null,
    }, ['id'])
    upsert(dst, 'line_specs', {
        line_id: id, namespace: NS, employee_id: employeeId, title: key, lifetime: 'resident', placement: '{}',
        coordinates: JSON.stringify({ employee: employeeId, domain: canonicalDomain(key) }), legacy_ref: legacyRef('employee_sessions.key', `${employeeId}:${key}`),
    }, ['line_id'])
    upsert(dst, 'line_slots', { namespace: NS, employee_id: employeeId, slot_key: `key:${key}`, line_id: id, claimed_at: at }, ['namespace', 'employee_id', 'slot_key'])
    return id
}

export function schedulePrompt(s: V1Schedule): { text: string; fromFile: boolean; missingFile: boolean } {
    if (s.prompt_file) {
        const p = s.prompt_file
        if (isAbsolute(p) && existsSync(p)) return { text: readFileSync(p, 'utf8'), fromFile: true, missingFile: false }
        return { text: s.prompt, fromFile: false, missingFile: true }
    }
    return { text: s.prompt, fromFile: false, missingFile: false }
}

export const scheduleRewrites: { schedule: string; old: string; to: string; count: number }[] = []

export const schedulesStep: MigrationStep = {
    name: 'schedules',
    label: '定时任务',
    run(src, dst, opts) {
        scheduleRewrites.length = 0
        const rows = src.query('SELECT * FROM scheduled_tasks ORDER BY created_at').all() as V1Schedule[]
        let missing = 0, inlined = 0
        for (const s of rows) {
            let mode: 'isolated' | 'main' = 'isolated'
            let target: string | null = null
            if (s.session_target === 'main' && s.employee_id) { mode = 'main'; target = mainLineId(s.employee_id) }
            else if (s.session_target.startsWith('named:') && s.employee_id) { mode = 'main'; target = ensureKeyLine(dst, s.employee_id, s.session_target.slice(6), s.created_at, opts.now) }
            const p = schedulePrompt(s)
            if (p.missingFile) missing++
            if (p.fromFile) inlined++
            const r = rewriteToolNames(p.text)
            for (const c of r.changes) scheduleRewrites.push({ schedule: s.name, ...c })
            upsert(dst, 'schedules', {
                id: s.id, namespace: NS, name: s.name, cron: specToCron(s.spec), timezone: s.timezone, enabled: 0, mode,
                owner_line_id: s.employee_id ? mainLineId(s.employee_id) : null, target_line_id: target, employee_id: s.employee_id,
                prompt: r.text,
                placement: JSON.stringify({
                    machineId: s.machine_id, directory: s.directory, worktree: s.worktree === 1, agent: s.agent,
                    ...(s.model ? { model: s.model } : {}), ...(s.account_id ? { accountPool: s.account_id } : {}),
                    legacy: { thinkEffort: s.think_effort, permissionMode: s.permission_mode, promptFile: s.prompt_file, spec: parseJson(s.spec, s.spec), wasEnabled: s.enabled === 1, sessionTarget: s.session_target },
                }),
                max_minutes: s.max_minutes, next_run_at: null, legacy_ref: legacyRef('scheduled_tasks', s.id), created_at: s.created_at, updated_at: s.updated_at,
            }, ['id'])
        }
        return stats(rows.length, rows.length, 0, [`全部 enabled=0（v1 启用中 ${rows.filter((r) => r.enabled === 1).length} 个）`, `提示词文件内联 ${inlined} 个，文件缺失 ${missing} 个（用库里的提示词）`])
    },
    verify(src, dst) {
        const diffs: string[] = []
        const a = count(src, 'SELECT count(*) FROM scheduled_tasks')
        const b = count(dst, "SELECT count(*) FROM schedules WHERE legacy_ref LIKE 'v1:scheduled_tasks:%'")
        if (a !== b) diffs.push(`定时条数 ${a} → ${b}`)
        const on = count(dst, 'SELECT count(*) FROM schedules WHERE enabled <> 0')
        if (on) diffs.push(`${on} 个定时没有暂停`)
        const rows = src.query('SELECT * FROM scheduled_tasks').all() as V1Schedule[]
        for (const s of rows) {
            const d = dst.query('SELECT prompt FROM schedules WHERE id = ?').get(s.id) as { prompt: string } | null
            if (d) { const left = findOldToolNames(d.prompt); if (left.length) diffs.push(`定时「${s.name}」仍有旧工具名：${left.join(', ')}`) }
        }
        const samples: SampleCheck[] = []
        for (const id of sampleIds(rows.map((r) => r.id), 6)) {
            const s = rows.find((r) => r.id === id)!
            const d = dst.query('SELECT * FROM schedules WHERE id = ?').get(id) as Record<string, unknown>
            const pl = parseJson<Record<string, unknown>>(d.placement, {})
            const sc: SampleCheck = { object: '定时', id, fields: [
                field('name', s.name, d.name), field('spec→cron', specToCron(s.spec), d.cron), field('timezone', s.timezone, d.timezone),
                field('enabled', s.enabled, d.enabled, '按安全闸全部置 0'),
                field('prompt（改写工具名后）', rewriteToolNames(schedulePrompt(s).text).text, d.prompt),
                field('machine_id', s.machine_id, pl.machineId), field('directory', s.directory, pl.directory),
                field('employee_id', s.employee_id, d.employee_id), field('max_minutes', s.max_minutes, d.max_minutes),
            ] }
            samples.push(sc)
            for (const f of sc.fields) if (!f.ok) diffs.push(`定时 ${id}.${f.field}`)
        }
        return {
            ok: diffs.length === 0, diffs, samples,
            explained: [
                'spec 转 cron：cron 原样，daily 转 5 段 cron，once 写成 @once <ISO 时间>，manual 写成 @manual；原 spec 存在 placement.legacy.spec',
                'think_effort、permission_mode、prompt_file、session_target 在 v2 没有列，存进 placement.legacy',
                'session_target=named:<key> 转成员工的 key 线（slot key:<key>），定时以 main 模式指向它',
                'prompt_file 的内容内联进 prompt（新实例不读旧文件）；文件在别的机器上、本机读不到时，保留库里的 prompt，路径记在 placement.legacy.promptFile，这些文件里的旧工具名没有改写',
            ],
        }
    },
}

/* ---------------------------------------------------------------- open work */

function openPausedLine(dst: Database, l: {
    id: string; kind: 'task'; parentId: string | null; upstream: 'line' | 'user'; employeeId: string | null; title: string; brief: string | null
    goal: string | null; acceptance: string | null; coordinates: Record<string, string>; placement: Record<string, unknown>; groupId: string | null
    legacy: string; createdAt: number; updatedAt: number; expected: 'report' | 'result'
}, now: number) {
    const root = l.parentId ?? l.id
    upsert(dst, 'work_lines', {
        id: l.id, namespace: NS, kind: l.kind, parent_id: l.parentId, root_id: root, depth: l.parentId ? 1 : 0, upstream: l.upstream,
        current_session_id: null, status: 'opening', status_version: 0, expected_delivery: l.expected, created_at: l.createdAt, updated_at: l.updatedAt, closed_at: null,
    }, ['id'])
    upsert(dst, 'line_specs', {
        line_id: l.id, namespace: NS, employee_id: l.employeeId, title: l.title, brief: l.brief, goal: l.goal, acceptance: l.acceptance,
        lifetime: 'once', placement: JSON.stringify(l.placement), coordinates: JSON.stringify(l.coordinates), group_id: l.groupId, legacy_ref: l.legacy,
    }, ['line_id'])
    upsert(dst, 'line_pause_holds', {
        id: `hold-migrate-${l.id}`, line_id: l.id, reason: MIGRATION_HOLD_REASON, by_actor: 'system:migrate', force: 0, started_at: now, until_at: null, released_at: null,
    }, ['id'])
}

const OPEN_TASK_STATUSES = ['active', 'guiding']

export const openWorkStep: MigrationStep = {
    name: 'open_work',
    label: '未完成事项',
    run(src, dst, opts) {
        const items = src.query("SELECT * FROM employee_items WHERE status = 'open'").all() as { id: string; employee_id: string; title: string; progress: string; created_at: number; updated_at: number }[]
        for (const it of items) {
            openPausedLine(dst, {
                id: `line-item-${it.id}`, kind: 'task', parentId: mainLineId(it.employee_id), upstream: 'line', employeeId: it.employee_id,
                title: it.title, brief: it.progress || null, goal: null, acceptance: null, coordinates: { employee: it.employee_id },
                placement: {}, groupId: null, legacy: legacyRef('employee_items', it.id), createdAt: it.created_at, updatedAt: it.updated_at, expected: 'result',
            }, opts.now)
        }
        const tasks = src.query(`SELECT * FROM groups WHERE kind = 'task' AND status IN (${OPEN_TASK_STATUSES.map(() => '?').join(',')}) AND archived_at IS NULL`).all(...OPEN_TASK_STATUSES) as Record<string, string | number | null>[]
        for (const g of tasks) {
            const emp = (g.employee_id as string | null) ?? null
            const coords: Record<string, string> = {}
            if (emp) coords.employee = emp
            if (g.tag) coords.domain = canonicalDomain(String(g.tag))
            openPausedLine(dst, {
                id: `line-task-${g.id}`, kind: 'task', parentId: emp ? mainLineId(emp) : null, upstream: emp ? 'line' : 'user', employeeId: emp,
                title: String(g.name), brief: (g.description as string | null) ?? null, goal: (g.goal as string | null) ?? null,
                acceptance: (g.acceptance as string | null) ?? null, coordinates: coords,
                placement: { ...(g.machine_id ? { machineId: g.machine_id } : {}), ...(g.repo_path ? { directory: g.repo_path } : {}) },
                groupId: String(g.id), legacy: legacyRef('groups', String(g.id)), createdAt: Number(g.created_at), updatedAt: Number(g.updated_at), expected: 'report',
            }, opts.now)
        }
        // Issue items in the retired employee inbox → issues.
        const inbox = src.query("SELECT * FROM employee_inbox WHERE kind = 'issue' AND status = 'new'").all() as { id: string; employee_id: string; text: string; created_at: number }[]
        for (const it of inbox) {
            upsert(dst, 'issues', {
                id: `inbox-${it.id}`, namespace: NS, employee_id: it.employee_id, text: it.text, count: 1, status: 'open',
                source: legacyRef('employee_inbox', it.id), created_at: it.created_at, updated_at: it.created_at, closed_at: null,
            }, ['id'])
        }
        return stats(items.length + tasks.length + inbox.length, items.length + tasks.length + inbox.length, 0, [
            `员工事项 ${items.length} 条、任务 ${tasks.length} 个 → task 线（opening + 暂停，确认后恢复才会起会话）`,
            `员工收件箱里未整理的问题 ${inbox.length} 条 → 遗留问题`,
        ])
    },
    verify(src, dst) {
        const diffs: string[] = []
        const items = count(src, "SELECT count(*) FROM employee_items WHERE status = 'open'")
        const tasks = count(src, `SELECT count(*) FROM groups WHERE kind = 'task' AND status IN ('active','guiding') AND archived_at IS NULL`)
        const lItems = count(dst, "SELECT count(*) FROM line_specs WHERE legacy_ref LIKE 'v1:employee_items:%'")
        const lTasks = count(dst, "SELECT count(*) FROM line_specs WHERE legacy_ref LIKE 'v1:groups:%'")
        if (items !== lItems) diffs.push(`员工事项 ${items} → ${lItems}`)
        if (tasks !== lTasks) diffs.push(`任务 ${tasks} → ${lTasks}`)
        const unpaused = count(dst, `SELECT count(*) FROM line_specs s WHERE (s.legacy_ref LIKE 'v1:employee_items:%' OR s.legacy_ref LIKE 'v1:groups:%')
            AND NOT EXISTS (SELECT 1 FROM line_pause_holds h WHERE h.line_id = s.line_id AND h.released_at IS NULL)`)
        if (unpaused) diffs.push(`${unpaused} 条迁入的线没有暂停`)
        const inbox = count(src, "SELECT count(*) FROM employee_inbox WHERE kind = 'issue' AND status = 'new'")
        const inboxDst = count(dst, "SELECT count(*) FROM issues WHERE source LIKE 'v1:employee_inbox:%'")
        if (inbox !== inboxDst) diffs.push(`收件箱问题 ${inbox} → ${inboxDst}`)
        const samples: SampleCheck[] = []
        const itemRows = src.query("SELECT * FROM employee_items WHERE status = 'open'").all() as Record<string, unknown>[]
        for (const id of sampleIds(itemRows.map((r) => r.id as string), 4)) {
            const s = itemRows.find((r) => r.id === id)!
            const d = dst.query('SELECT w.*, s.* FROM work_lines w JOIN line_specs s ON s.line_id = w.id WHERE w.id = ?').get(`line-item-${id}`) as Record<string, unknown>
            const sc: SampleCheck = { object: '员工事项', id, fields: [
                field('title', s.title, d.title), field('progress→brief', s.progress || null, d.brief), field('employee_id', s.employee_id, d.employee_id),
                field('parent=员工主线', mainLineId(s.employee_id as string), d.parent_id), field('created_at', s.created_at, d.created_at),
            ] }
            samples.push(sc)
            for (const f of sc.fields) if (!f.ok) diffs.push(`事项 ${id}.${f.field}`)
        }
        const taskRows = src.query("SELECT * FROM groups WHERE kind = 'task' AND status IN ('active','guiding') AND archived_at IS NULL").all() as Record<string, unknown>[]
        for (const id of sampleIds(taskRows.map((r) => r.id as string), 3)) {
            const s = taskRows.find((r) => r.id === id)!
            const d = dst.query('SELECT w.*, s.* FROM work_lines w JOIN line_specs s ON s.line_id = w.id WHERE w.id = ?').get(`line-task-${id}`) as Record<string, unknown>
            const sc: SampleCheck = { object: '任务', id, fields: [
                field('name→title', s.name, d.title), field('goal', s.goal, d.goal), field('acceptance', s.acceptance, d.acceptance),
                field('description→brief', s.description, d.brief), field('employee_id', s.employee_id, d.employee_id),
            ] }
            samples.push(sc)
            for (const f of sc.fields) if (!f.ok) diffs.push(`任务 ${id}.${f.field}`)
        }
        const archivedOpen = count(src, "SELECT count(*) FROM groups WHERE kind = 'task' AND status IN ('active','guiding') AND archived_at IS NOT NULL")
        const closedItems = count(src, "SELECT count(*) FROM employee_items WHERE status <> 'open'")
        return { ok: diffs.length === 0, diffs, samples, explained: [
            `只迁没结束的：已结束的员工事项 ${closedItems} 条、已归档但状态仍是进行中的任务 ${archivedOpen} 个不迁`,
            '任务的子任务、复核轮次、群消息不迁（AD-03 删除了旧任务引擎）；旧任务页仍可在旧实例只读查看',
            'session_tasks 已被 v1 的 mergeSessionTasksIntoGroups 并入 groups，不单独迁',
        ] }
    },
}

/* ----------------------------------------------------------- legacy session links */

export type LegacySessionLink = { id: string; title: string | null; employeeId: string | null; machineId: string | null; updatedAt: number; url: string }

export function legacySessionLinks(src: Database, baseUrl: string): LegacySessionLink[] {
    const rows = src.query('SELECT id, machine_id, updated_at, metadata FROM sessions ORDER BY updated_at DESC').all() as { id: string; machine_id: string | null; updated_at: number; metadata: string | null }[]
    return rows.map((r) => {
        const md = parseJson<{ name?: string; summary?: { text?: string }; tags?: string[] }>(r.metadata, {})
        const emp = md.tags?.find((t) => /^employee:[^:]+$/.test(t))?.slice('employee:'.length) ?? null
        return { id: r.id, title: md.summary?.text ?? md.name ?? null, employeeId: emp, machineId: r.machine_id, updatedAt: r.updated_at, url: `${baseUrl.replace(/\/$/, '')}/sessions/${r.id}` }
    })
}

export const legacySessionsStep: MigrationStep = {
    name: 'legacy_sessions',
    label: '历史会话（只读链接）',
    run(src, dst, opts) {
        const links = legacySessionLinks(src, opts.legacyBaseUrl)
        if (opts.dataDst) {
            mkdirSync(opts.dataDst, { recursive: true })
            writeFileSync(join(opts.dataDst, 'legacy-sessions.json'), JSON.stringify({ baseUrl: opts.legacyBaseUrl, sessions: links }, null, 1))
        }
        // Employee main lines carry a link to the old main session (AD-13).
        const emps = src.query('SELECT id, main_session_id FROM employees WHERE main_session_id IS NOT NULL').all() as { id: string; main_session_id: string }[]
        for (const e of emps) {
            dst.query('UPDATE line_specs SET brief = ? WHERE line_id = ?').run(`旧主会话（只读）：${opts.legacyBaseUrl.replace(/\/$/, '')}/sessions/${e.main_session_id}`, mainLineId(e.id))
        }
        return stats(links.length, opts.dataDst ? links.length : 0, 0, [`正文不迁；${opts.dataDst ? 'legacy-sessions.json' : '未给 --data-dst，没写索引文件'}；员工主线带旧主会话链接 ${emps.length} 条`])
    },
    verify(src, _dst, opts) {
        const n = count(src, 'SELECT count(*) FROM sessions')
        if (!opts.dataDst) return { ok: true, diffs: [], explained: ['未写索引文件'], samples: [] }
        const p = join(opts.dataDst, 'legacy-sessions.json')
        const got = existsSync(p) ? (JSON.parse(readFileSync(p, 'utf8')) as { sessions: unknown[] }).sessions.length : 0
        return { ok: n === got, diffs: n === got ? [] : [`会话链接 ${n} → ${got}`], explained: ['会话正文（messages）不迁，留在旧库，经旧实例只读访问'], samples: [] }
    },
}
