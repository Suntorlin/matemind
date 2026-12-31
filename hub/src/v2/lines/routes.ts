/**
 * HTTP routes owned by the lines context (V2_ROUTES): compose, items, lineUpdate, conversation,
 * schedules. The caller of these routes is the user (auth is applied by the hub mount).
 */
import { workOf } from './steps'
import { modelList } from './models'
import type { Actor, LineNode } from '@matemind/protocol/v2'
import type { V2Router } from '../api/router'
import type { V2Kernel } from '../kernel/ports'
import { conclusionFrom } from './conclusion'
import { Abouts } from './about'
import { toConversation } from './conversation'
import { discardedBy, discardNote } from './discard'
import { refuse } from './errors'
import { sayTo } from './goOn'
import { HANDED_MARK } from './handoff'
import { ownWords } from '../kernel/ownWords'
import { wordsOfItem } from '../plan/store'
import type { LinesRuntime } from './runtime'
import type { ScheduleRow, ScheduleRunner } from './schedules'
import type { DeliveryRow, LineRow, SpecRow } from './store'
import { QUICK_ANSWERED } from './scheduler'
import { refusing, refusingNow } from './tools'
import { deliveryView, lineView, specView } from './views'
import { AttachmentStore } from './attachments'
import { ITEM_SQL, talkTitle } from './talks'

const USER: Actor = { kind: 'user' }

export function registerLineRoutes(kernel: V2Kernel, rt: LinesRuntime, schedules: ScheduleRunner, router: V2Router): void {
    const s = rt.scheduler
    const db = kernel.db
    const attachments = new AttachmentStore()

    /** at: one for all items of a request, with all of them loaded (Standings.load), so that no item reads anything by itself. */
    const itemSummary = (l: LineRow, at = rt.standings().load([l])) => {
        const { facts } = at, spec = facts.specs.get(l.id), talk = facts.talks.get(l.id)
        const sub = facts.own(l).slice(1), { busy, ...standing } = at.of(l)
        const helper = at.helperOf(l), last = talk ? null : facts.last.get(l.id) ?? null, pauseReason = facts.pauseReason(l.id), run = facts.runs.get(l.id)
        return {
            line: lineView(l),
            title: talk ? talkTitle(db, facts.ownerOf(l), talk.text) : spec?.title ?? spec?.brief?.slice(0, 80) ?? l.kind,
            // Every item has an owner (AD-35); an old line without one shows its root's owner or the supervisor.
            employeeId: facts.ownerOf(l),
            employeeName: null,
            paused: pauseReason !== null,
            pauseReason,
            childCount: sub.length,
            activeChildCount: sub.filter((k) => ['opening', 'running', 'blocked'].includes(k.status)).length, // one that handed in helps no more
            lastDelivery: last ? deliveryView(last) : null,
            standing,
            busy,
            asleep: facts.asleep.has(l.id),
            conclusion: conclusionFrom(db, l.id, facts.words.get(l.id)!, kernel.clock.now())?.text ?? null,
            lastActivityAt: talk ? Math.max(talk.at, facts.answered.get(l.id)?.until ?? 0) : Math.max(l.updated_at, facts.touched.get(l.id) ?? 0, last?.created_at ?? 0),
            legacyRef: spec?.legacy_ref ?? null,
            ...(helper !== undefined ? { helper: { of: helper } } : {}),
            ...(run ? { schedule: { id: run.scheduleId, name: run.name, reports: run.reports, quiet: run.quiet, at: run.at } } : {}),
        }
    }

    const tree = (l: LineRow): LineNode => ({
        line: lineView(l),
        spec: specView(s.store.spec(l.id)!),
        paused: s.isPaused(l.id),
        pauseReason: s.pauseReason(l.id),
        children: s.store.children(l.id).map(tree),
    })

    router.handle('compose', async ({ body }) =>
        refusing(async () => {
            const to = body.to
            const text = body.text + attachments.describe(body.attachmentIds)
            // Finished things too (goOn.ts): the answer says which item has the words.
            const say = async (lineId: string) => {
                const around = { before: () => schedules.settle(), after: () => router.invoke('itemMark', { body: { lineIds: [lineId], archived: false, snoozedUntil: null, seen: null } }) }
                const took = await sayTo(kernel, rt, { requestId: body.requestId, lineId, text, title: ownWords(body.text).slice(0, 80) }, around)
                if (s.line(took.lineId)?.kind === 'main') await around.after() // the dialogue was put away on the list, never closed
                return { ok: true as const, ...took }
            }
            switch (to.kind) {
                case 'employee':
                    return say(rt.usages.resolve(USER, `employee/${to.employeeId}`))
                case 'line':
                    return say(to.lineId)
                case 'auto':
                case 'new_item': {
                    // No employee picked: the supervisor (主管) owns it (AD-35). It runs as a clone of the
                    // owner's main line, like an item handed to an employee; no ownerless 'session' line.
                    const picked = to.kind === 'new_item' ? to.employeeId : null
                    const employeeId = picked ?? s.supervisorId()
                    if (!employeeId) refuse('no_supervisor', 'Nobody was picked for this and there is no supervisor.', '先建主管员工')
                    const parentId = rt.usages.resolve(USER, `employee/${employeeId}`)
                    const res = await s.open(USER, {
                        kind: 'clone',
                        requestId: body.requestId,
                        parentId,
                        upstream: 'user',
                        title: (to.kind === 'new_item' ? to.title : undefined) ?? body.text.slice(0, 80),
                        brief: text,
                        placement: to.kind === 'new_item' && to.with ? { ...(to.with.model ? { model: to.with.model } : {}), ...(to.with.effort ? { effort: to.with.effort } : {}), ...(to.with.account ? { account: to.with.account } : {}) } : undefined,
                        message: { text },
                    })
                    return { ok: true as const, lineId: res.lineId, queueIds: res.queueIds }
                }
            }
        }),
    )

    // 记一件事 (AD-17): a task line under a 'draft' hold — no session until it is handed to an employee.
    router.handle('itemCreate', async ({ body }) =>
        refusing(async () => {
            const parentId = body.employeeId ? rt.usages.resolve(USER, `employee/${body.employeeId}`) : null
            const text = (body.text || body.title) + attachments.describe(body.attachmentIds)
            const startNow = body.start && !!body.employeeId
            const res = await s.open(USER, {
                kind: 'task',
                requestId: body.requestId,
                parentId,
                upstream: 'user',
                employeeId: body.employeeId,
                title: body.title,
                brief: text,
                goal: body.title,
                pauseReason: startNow ? null : 'draft',
                message: { text },
            })
            return { ok: true as const, item: itemSummary(s.line(res.lineId)!) }
        }),
    )

    // 交给员工: set the employee and release the draft hold (or the migrated hold of an item moved from v1); the line starts its session.
    router.handle('itemAssign', async ({ params, body }) =>
        refusing(async () => {
            const lineId = params.lineId!
            const line = s.line(lineId)
            if (!line) refuse('not_found', `Line ${lineId} not found.`)
            if (line.kind === 'main') refuse('invalid_input', '这是员工自己的对话，不能交给别人')
            const mainLineId = rt.usages.resolve(USER, `employee/${body.employeeId}`) // the employee must have a main line
            // T9: owner, parent, placement and the draft hold in one transaction. Trial freeze: the draft hold stays.
            const from = s.store.spec(lineId)?.employee_id ?? null
            await s.assignItem(USER, { requestId: body.requestId, lineId, employeeId: body.employeeId, mainLineId })
            if (from) kernel.duties?.moved(wordsOfItem(db, kernel.namespace, lineId), from, body.employeeId)
            if (body.note) await s.post(USER, { requestId: `${body.requestId}:note`, to: [lineId], kind: 'message', text: body.note, workLineId: lineId })
            return { ok: true as const, item: itemSummary(s.line(lineId)!) }
        }),
    )

    // 运行情况的线树: active (or all) root lines with their children.
    router.handle('opsLines', async ({ query }) =>
        refusing(async () => {
            const status = query.include === 'active' ? `AND l.status IN ('opening','running','blocked','delivered')` : ''
            const params: string[] = [kernel.namespace]
            let extra = ''
            if (query.employeeId) {
                extra = ' AND s.employee_id = ?'
                params.push(query.employeeId)
            }
            const roots = db
                .query<LineRow, string[]>(
                    `SELECT l.* FROM work_lines l JOIN line_specs s ON s.line_id = l.id WHERE l.namespace = ? AND l.parent_id IS NULL ${status}${extra} ORDER BY l.created_at DESC LIMIT 200`,
                )
                .all(...params)
            return { roots: roots.map(tree) }
        }),
    )

    router.handle('uploadAttachment', async ({ raw }) =>
        refusing(async () => {
            const form = await raw.formData().catch(() => null)
            const file = form?.get('file')
            if (!file || typeof file === 'string') refuse('invalid_input', 'Send multipart/form-data with a field "file".')
            try {
                const a = await attachments.save(file as File, kernel.clock.now())
                return { id: a.id, name: a.name, mime: a.mime, size: a.size, url: a.url }
            } catch (error) {
                return refuse('invalid_input', String(error instanceof Error ? error.message : error))
            }
        }),
    )
    router.raw('GET', '/attachments/:id', (req) => {
        const id = new URL(req.url).pathname.split('/').pop() ?? ''
        const a = attachments.get(id)
        if (!a) return Response.json({ ok: false, code: 'not_found', message: 'No such attachment.' }, { status: 404 })
        return new Response(Bun.file(a.path), { headers: { 'content-type': a.mime, 'content-disposition': `inline; filename="${encodeURIComponent(a.name)}"` } })
    })

    router.read('itemList', ({ query }) =>
        refusingNow(() => {
            const status =
                query.status === 'active' ? `AND l.status IN ('opening','running','blocked','delivered')` : query.status === 'done' ? `AND l.status IN ('closed','failed')` : ''
            const params: (string | number)[] = [kernel.namespace]
            let extra = ''
            if (query.employeeId) {
                extra += ' AND s.employee_id = ?'
                params.push(query.employeeId)
            }
            if (query.kind) {
                extra += ' AND l.kind = ?'
                params.push(query.kind)
            }
            if (query.cursor) {
                extra += ' AND l.created_at < ?'
                params.push(Number(query.cursor))
            }
            params.push(query.limit + 1)
            const rows = db
                .query<LineRow, (string | number)[]>(
                    `SELECT l.* FROM work_lines l JOIN line_specs s ON s.line_id = l.id LEFT JOIN work_lines p ON p.id = l.parent_id
                     WHERE l.namespace = ? ${status} ${extra}
                       AND ${ITEM_SQL('l', 'p')}
                     ORDER BY l.created_at DESC LIMIT ?`,
                )
                .all(...params)
            const more = rows.length > query.limit
            const page = rows.slice(0, query.limit)
            const at = rt.standings().load(page)
            return { items: page.map((l) => itemSummary(l, at)), nextCursor: more ? String(page.at(-1)!.created_at) : null }
        }),
    )

    router.handle('modelList', async () => modelList(s))

    router.read('itemGet', ({ params }) =>
        refusingNow(() => {
            const l = s.line(params.lineId!)
            if (!l) refuse('not_found', `Line ${params.lineId} not found.`)
            const at = rt.standings().load([l], true), { facts } = at, all = facts.tree(l), ids = JSON.stringify(all.map((x) => x.id))
            // The item's own subtree only (an item under a main line shares the main line's root).
            const handed = new Map<string, DeliveryRow[]>(all.map((x) => [x.id, []]))
            for (const d of db.query('SELECT * FROM deliveries WHERE line_id IN (SELECT value FROM json_each(?)) ORDER BY created_at, rowid').all(ids) as DeliveryRow[]) handed.get(d.line_id)!.push(d)
            const deliveries = [...handed.values()].flat().sort((x, y) => x.created_at - y.created_at)
            const specs = new Map((db.query('SELECT * FROM line_specs WHERE line_id IN (SELECT value FROM json_each(?))').all(ids) as SpecRow[]).map((x) => [x.line_id, x]))
            const node = (x: LineRow): LineNode => { const pauseReason = facts.pauseReason(x.id); return { line: lineView(x), spec: specView(specs.get(x.id)!), paused: pauseReason !== null, pauseReason, children: facts.children(x.id).map(node) } }
            const now = s.effectivePlacement(l.id), own = JSON.parse(s.store.spec(l.id)?.placement || '{}') as { model?: string; effort?: typeof now.effort; account?: string }
            const runs = { model: now.model ?? null, effort: now.effort ?? null, own: { model: own.model ?? null, effort: own.effort ?? null, ...(own.account ? { account: own.account } : {}) } }
            return { item: itemSummary(l, at), runs, tree: node(all[0]!), deliveries: deliveries.map(deliveryView), injectedMemories: [] }
        }),
    )

    router.handle('lineUpdate', async ({ params, body }) =>
        refusing(async () => {
            const lineId = params.lineId!
            const b = body as { op: string; requestId: string } & Record<string, unknown>
            const base = { requestId: b.requestId, lineId }
            if (b.op === 'discard') {
                // Idempotent by requestId (contract .26.23): a replay answers as the first time; the same requestId for
                // another line is a conflict.
                const before = discardedBy(kernel, b.requestId)
                if (before) {
                    if (before.lineId !== lineId) refuse('idempotency_conflict', `requestId ${b.requestId} already took back line ${before.lineId}.`)
                    if (before.line) return { ok: true as const, line: before.line as ReturnType<typeof lineView> }
                    refuse('not_found', `Line ${lineId} was taken back.`)
                }
                const line = s.line(lineId)
                if (!line) refuse('not_found', `Line ${lineId} not found.`)
                const view = lineView(line)
                discardNote(kernel, lineId, b.requestId, view)
                return { ok: true as const, line: view }
            }
            // The dialogue of an employee is only a row on the list: 关闭, 重启 and 挂起 of it are marks, and never end or stop the employee.
            const main = s.line(lineId)?.kind === 'main' ? s.line(lineId)! : null
            if (main && (b.op === 'close' || b.op === 'reopen')) {
                // Off first: a mark that is there keeps its time, and words may have come after it.
                for (const archived of b.op === 'close' ? [false, true] : [false]) await router.invoke('itemMark', { body: { lineIds: [lineId], archived } })
                return { ok: true as const, line: lineView(main) }
            }
            if (main && b.op === 'pause' && b.reason === 'snooze') return { ok: true as const, line: lineView(main) }
            switch (b.op) {
                case 'stop':
                    await s.stopRounds(USER, base)
                    break
                case 'release':
                    await s.release(USER, base)
                    break
                case 'pause':
                    await s.update(USER, { ...base, action: 'pause', reason: String(b.reason ?? 'user'), force: Boolean(b.force), until: (b.until as number | undefined) ?? null })
                    break
                case 'resume':
                    // reason: only the line's own holds of that reason (取消挂起 must not let go of a draft, trial or user hold).
                    if (b.reason) {
                        if (b.reason === 'trial') refuse('invalid_input', 'The trial hold is not lifted from a page.', 'The cutover lifts it.')
                        const own = db.query<{ id: string }, [string, string]>('SELECT id FROM line_pause_holds WHERE line_id = ? AND reason = ? AND released_at IS NULL').all(lineId, String(b.reason))
                        for (const h of own) await s.update(USER, { requestId: `${b.requestId}:${h.id}`, lineId, action: 'resume', holdId: h.id })
                        break
                    }
                    await s.update(USER, { ...base, action: 'resume', holdId: b.holdId as string | undefined })
                    break
                case 'close':
                    await s.update(USER, { ...base, action: 'close', force: Boolean(b.cascade) })
                    break
                case 'reopen':
                    schedules.settle()
                    await s.update(USER, { ...base, action: 'reopen' })
                    break
                case 'settings':
                    await s.update(USER, { ...base, action: 'set', set: { model: b.model as string | null | undefined, effort: b.effort as never, account: b.account as string | null | undefined } })
                    break
                case 'rename':
                    await s.update(USER, { ...base, action: 'set', set: { title: String(b.title) } })
                    break
                case 'accept':
                    await s.update(USER, { ...base, action: 'accept', deliveryId: b.deliveryId as string })
                    break
                case 'rework':
                    await s.update(USER, { ...base, action: 'rework', deliveryId: b.deliveryId as string, text: String(b.note) })
                    break
                case 'resolve':
                    // S9 / T5: the user settles an uncertain queue item of this line, as an
                    // idempotent command. It starts no session itself; a retried item is dispatched under the usual
                    // pause and freeze rules.
                    await s.resolveItem(USER, { ...base, queueId: String(b.queueId), decision: String(b.decision) })
                    break
                default:
                    refuse('invalid_input', `Unknown op ${b.op}.`)
            }
            return { ok: true as const, line: lineView(s.line(lineId)!) }
        }),
    )

    router.read('conversation', ({ params, query }) =>
        refusingNow(() => {
            const l = s.line(params.lineId!)
            if (!l) refuse('not_found', `Line ${params.lineId} not found.`)
            // What the user said and no session has yet: without it the words seem lost while the line is paused.
            // While it is only written down its first words are its title, so they are not said again. Once it is handed out the
            // page opens on them and says who gets them, also when it was opened as a note (then the system queued them).
            const loose = s.store.activeHoldsOn([l.id]).some((h) => h.reason === 'draft' || h.reason === 'migrated'), title = loose ? s.store.spec(l.id)?.title?.trim() : undefined
            // That it changed hands shows at once too, not only when the new owner is up.
            // An item 小哈 answered has no session: its question stands there settled (QUICK_ANSWERED), and is on its way again as asked:… once somebody goes on.
            const waiting = query.before ? [] : db
                .query<{ id: string; text: string; created_at: number; kind: string }, [string, string, string]>(
                    `SELECT q.id, q.text, q.created_at, q.kind FROM line_queue q JOIN line_commands c ON c.id = q.command_id
                     WHERE q.work_line_id = ? AND (q.status = 'pending' OR q.error = ?) AND q.sender_line_id IS NULL AND ((q.kind = 'notice' AND q.text LIKE '${HANDED_MARK}%')
                       OR (q.kind IN ('message','trigger') AND (c.actor_id = 'user' OR c.request_id = ? OR (c.request_id LIKE 'asked:%' AND q.kind = 'trigger')))) ORDER BY q.created_at, q.rowid`,
                )
                .all(l.id, QUICK_ANSWERED, !loose && l.upstream === 'user' ? `open:${l.id}` : '')
                // The first message of a thing written down is most often its title once more.
                .filter((q) => q.kind !== 'trigger' || q.text.trim() !== title)
                .map((q) => ({ id: q.id, lineId: l.id, sessionId: null, roundId: null, role: q.kind === 'notice' ? 'system' as const : 'user' as const, from: null, text: q.text, attachments: [], createdAt: q.created_at, waiting: true, ...(q.kind === 'trigger' ? { job: true } : {}) }))
            const busy = !!s.store.activeRoundForDest(l.id), stopped = !busy && s.stoppedLast(l.id), stopping = (busy && s.stopping(l.id)) || undefined
            const hasMessages = db.query<{ n: number }, []>(`SELECT COUNT(*) AS n FROM sqlite_master WHERE type = 'table' AND name = 'messages'`).get()!.n > 0
            if (!hasMessages) return { items: waiting, hasMore: false, busy, stopped }
            const sessions = db.query<{ session_id: string }, [string]>('SELECT session_id FROM line_bindings WHERE line_id = ? ORDER BY version').all(l.id).map((r) => r.session_id)
            if (sessions.length === 0) return { items: waiting, hasMore: false, busy, stopped }
            const marks = sessions.map(() => '?').join(',')
            // <createdAt>, or <createdAt>:<rowid>: several messages can share one moment.
            const [at = Number.MAX_SAFE_INTEGER, row = 0] = query.before ? query.before.split(':').map(Number) : []
            const rows = db
                .query<{ id: string; session_id: string; content: string; created_at: number; n: number }, (string | number)[]>(
// The index tells which rows; only those are read. A row can hold a screenshot.
                    `SELECT m.id, m.session_id, m.content, m.created_at, m.rowid AS n FROM (SELECT rowid AS n FROM messages WHERE session_id IN (${marks}) AND (created_at < ? OR (created_at = ? AND rowid < ?)) ORDER BY created_at DESC, rowid DESC LIMIT ?) p
                     JOIN messages m ON m.rowid = p.n ORDER BY m.created_at DESC, m.rowid DESC`,
                )
                .all(...sessions, at, at, row, query.limit + 1)
            const page = rows.slice(0, query.limit), oldest = page.at(-1), hasMore = rows.length > query.limit
            const abouts = new Abouts(db, l.id)
            const items = markColleague(page.reverse().map((m) => toConversation(l.id, m, (roundId) => roundSource(db, roundId))))
                .map((m) => (m.role === 'line' && m.from ? { ...m, fromEmployeeId: s.store.spec(m.from)?.employee_id ?? null } : m))
                .map((m) => { const about = m.roundId && (m.role === 'line' || m.role === 'system') ? abouts.of(m.roundId) : undefined; return about ? { ...m, about } : m })
            return { items: [...items.filter((i) => i.text), ...waiting], hasMore, before: hasMore && oldest ? `${oldest.created_at}:${oldest.n}` : null, busy, stopped, work: workOf(db, l.id, (oldest?.created_at ?? 0) - 5000, at), ...(stopping ? { stopping } : {}) }
        }),
    )

    const scheduleView = (r: ScheduleRow) => {
        const row = schedules.lastRun(r.id), run = row && schedules.runView(row)
        // The stored status until the run is over ('started'); then how it ended.
        const last = row && run && { ...row, status: run.status === 'running' ? row.status : run.status, note: run.note, updated_at: run.endedAt ?? row.updated_at }
        return {
            id: r.id,
            name: r.name,
            cron: r.cron,
            timezone: r.timezone,
            enabled: r.enabled === 1,
            mode: r.mode,
            ownerLineId: r.owner_line_id,
            targetLineId: r.target_line_id,
            employeeId: r.employee_id,
            prompt: r.prompt,
            nextRunAt: r.next_run_at,
            held: schedules.held(r.employee_id),
            reports: r.reports === 1,
            reportsBy: r.reports_by,
            lastRun: last ? { id: last.id, status: last.status, at: last.updated_at, lineId: last.line_id, note: last.note } : null,
        }
    }
    router.handle('scheduleList', async () => ({ items: schedules.list().map(scheduleView), held: schedules.held(null) }))
    /** The employee's own timezone (employees.timezone); null when unset or there is no employees table. */
    const employeeTimezone = (employeeId: string): string | null => {
        try {
            return db.query<{ tz: string | null }, [string, string]>('SELECT timezone AS tz FROM employees WHERE namespace = ? AND id = ?').get(s.namespace, employeeId)?.tz || null
        } catch {
            return null
        }
    }

    router.handle('scheduleCreate', async ({ body }) =>
        refusing(async () => {
            const main = rt.usages.resolve(USER, `employee/${body.employeeId}`)
            const created = schedules.create({
                requestId: body.requestId,
                employeeId: body.employeeId,
                name: body.name ?? body.prompt.slice(0, 40),
                cron: body.cron,
                // .26.17: absent = the employee's own timezone, else Asia/Shanghai
                timezone: body.timezone ?? employeeTimezone(body.employeeId) ?? 'Asia/Shanghai',
                prompt: body.prompt + attachments.describe(body.attachmentIds ?? []),
                mode: body.mode,
                enabled: body.enabled,
                ownerLineId: main,
                targetLineId: body.mode === 'main' ? main : null,
                reports: body.reports ?? true,
                reportsBy: body.reports === undefined ? null : 'user',
            })
            return { ok: true as const, item: scheduleView(created) }
        }),
    )
    router.handle('schedulePatch', async ({ params, body }) => refusing(async () => ({ ok: true as const, item: scheduleView(schedules.patch(params.id!, body)) })))
    router.handle('scheduleDelete', async ({ params }) => refusing(async () => (schedules.remove(params.id!), { ok: true as const })))
    router.handle('scheduleRestore', async ({ params }) => refusing(async () => ({ ok: true as const, item: scheduleView(schedules.restore(params.id!)) })))
    router.handle('scheduleRuns', async ({ params, query }) => refusing(async () => ({ items: schedules.runs(params.id!, query.limit) })))
    router.handle('scheduleRunNow', async ({ params, body }) =>
        refusing(async () => {
            const res = await schedules.runNow(params.id!, body.requestId)
            if (!res.lineId) refuse('paused', `The run was ${res.status}.`, ({ paused: '试用期间，定时都先不做', skipped: '员工暂停着，先放开再做' } as Record<string, string>)[res.status] ?? '没能开工')
            return { ok: true as const, lineId: res.lineId }
        }),
    )
}

/** v1 message row → conversation view. Text only; tool calls and events are left out. */
/**
 * Who stands behind an injected round: another line (role line, from = its id),
 * the user (role user), or the system (notices, schedule triggers). Read from the round's queue rows.
 */
export function roundSource(db: V2Kernel['db'], roundId: string): { role: 'line' | 'user' | 'system'; from: string | null } {
    const rows = db
        .query<{ sender_line_id: string | null; actor_id: string | null }, [string]>(
            `SELECT q.sender_line_id, c.actor_id FROM line_queue q LEFT JOIN line_commands c ON c.id = q.command_id WHERE q.round_id = ? ORDER BY q.created_at`,
        )
        .all(roundId)
    const fromLine = rows.find((r) => r.sender_line_id)?.sender_line_id
    if (fromLine) return { role: 'line', from: fromLine }
    if (rows.some((r) => r.actor_id === 'user')) return { role: 'user', from: null }
    return { role: rows.length ? 'system' : 'user', from: null }
}

/**
 * A round another employee started (role line) and the words this one said in it, until the next round or word of the user:
 * colleague. The page folds them into a step. Words at the top of a page whose round is on the page before stay unmarked.
 */
export function markColleague<T extends { role: string; roundId: string | null }>(items: T[]): (T & { colleague?: true })[] {
    let between = false
    return items.map((m) => {
        if (m.roundId) between = m.role === 'line'
        else if (m.role === 'user') between = false
        return between && (m.role === 'line' || m.role === 'agent') ? { ...m, colleague: true as const } : m
    })
}

export { toConversation } from './conversation'
