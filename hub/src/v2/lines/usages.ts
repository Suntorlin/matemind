/**
 * Clones, asks, tells, group chat, tasks and schedules are only different uses of a line.
 * This module maps each use to scheduler calls. It holds no state of its own.
 */
import { addressesAll, employeeRoutingText } from '../kernel/routingText'
import type { Actor } from '@matemind/protocol/v2'
import type { Placement } from '@matemind/protocol/v2'
import { XIAOHA_NOTE } from './conclusion'
import { refuse } from './errors'
import type { LineScheduler, OpenLineResult } from './scheduler'

const SYSTEM: Actor = { kind: 'system', component: 'lines' }
const SCHEDULE: Actor = { kind: 'system', component: 'schedule' }

/** A line wrote into a group. The group service (timeline) subscribes; the lines context only routes @. */
export type GroupMirror = (e: { groupId: string; chatLineId: string; fromLineId: string; text: string; requestId: string }) => void

/** The page shows this sentence as it is. */
export const EMPLOYEE_GONE = '这位员工已经删除了，换一位员工'

export class LineUsages {
    private readonly mirrors: GroupMirror[] = []
    /** Is this session a member of the group in the group service? (v1 glue sets it.) */
    private groupMember: ((groupId: string, sessionId: string) => boolean) | null = null

    setGroupMemberCheck(fn: ((groupId: string, sessionId: string) => boolean) | null): void {
        this.groupMember = fn
    }
    constructor(private readonly s: LineScheduler) {}

    onGroupSay(fn: GroupMirror): void {
        this.mirrors.push(fn)
    }

    /* ---------------------------------------------------------- address */

    /**
     * Resolve a send address to a line id.
     * parent | xiaoha (the overseer's main line) | line/<id> | session/<id> | employee/<id> (its main line) | employee/<id>/key/<name>
     */
    resolve(actor: Actor, to: string): string {
        const store = this.s.store
        if (to === 'parent') {
            if (actor.kind !== 'line') refuse('invalid_input', 'Only a line has a parent.')
            const line = store.line(actor.lineId)
            if (!line?.parent_id) refuse('not_found', 'Your line has no parent.', 'Use report_create to reach the user.')
            // A light parent (an ask) is answered through its asker.
            return line.parent_id
        }
        if (to === 'xiaoha') {
            const overseer = store.db.query("SELECT employee_id AS id FROM employee_roles WHERE namespace = ? AND position = 'overseer'").get(this.ns()) as { id: string } | null
            if (!overseer) refuse('not_found', 'This instance has no 小哈.', 'Use ask_user to ask the user.')
            return this.resolve(actor, `employee/${overseer.id}`)
        }
        const [kind, id, sub, name] = to.split('/')
        if (!kind || !id) refuse('invalid_input', `Bad address ${to}.`)
        switch (kind) {
            case 'line':
                if (!store.line(id)) refuse('not_found', `Line ${id} not found.`)
                return id
            case 'session': {
                const line = store.lineBySession(id)
                if (!line) refuse('not_found', `Session ${id} holds no open line.`)
                return line.id
            }
            case 'employee': {
                const slot = sub === 'key' && name ? `key:${name}` : 'main'
                const lineId = store.slotLine(this.ns(), id, slot)
                if (!lineId && this.isGone(id)) {
                    if (actor.kind === 'user') refuse('conflict', EMPLOYEE_GONE)
                    refuse('not_found', `The user removed employee ${id}.`, 'Send it to another employee; find kind=employee lists them.')
                }
                if (!lineId) refuse('not_found', `Employee ${id} has no ${slot} line.`)
                return lineId
            }
            default:
                return refuse('invalid_input', `Unknown address kind ${kind}.`, 'Use parent, line/<id>, session/<id> or employee/<id>.')
        }
    }

    private ns(): string {
        return this.s.namespace
    }

    /** Removed by the user (employees.status, identity context). Read-only; false without an employees table. */
    isGone(employeeId: string | null): boolean {
        if (!employeeId) return false
        try {
            return !!this.s.store.db.query("SELECT 1 FROM employees WHERE namespace = ? AND id = ? AND status IN ('retired','archived')").get(this.ns(), employeeId)
        } catch {
            return false
        }
    }

    /* --------------------------------------------------------- employees */

    /** Make sure an employee's main line exists and holds this session. Idempotent. */
    async ensureEmployeeMain(employeeId: string, sessionId: string, title?: string): Promise<string> {
        const store = this.s.store
        const existing = store.slotLine(this.ns(), employeeId, 'main')
        if (existing) {
            const line = store.line(existing)!
            if (line.current_session_id && line.current_session_id !== sessionId) await this.s.onSessionReplaced(line.current_session_id, sessionId, 'resume')
            else if (!line.current_session_id) await this.s.attachSession(existing, sessionId, 'resume')
            return existing
        }
        const res = await this.s.open(SYSTEM, { kind: 'main', requestId: `main:${employeeId}`, employeeId, sessionId, parentId: null, title: title ?? null })
        return res.lineId
    }

    /** A plain session the user opened. */
    async adoptUserSession(sessionId: string, title?: string): Promise<string> {
        const res = await this.s.open({ kind: 'user' }, { kind: 'session', requestId: `session:${sessionId}`, sessionId, parentId: null, title: title ?? null })
        return res.lineId
    }

    /* ------------------------------------------------------------ clones */

    async spawnClone(actor: Actor, i: { requestId: string; task: string; title?: string; placement?: Partial<Placement>; kind?: 'clone' | 'task' }): Promise<OpenLineResult> {
        return this.s.open(actor, {
            kind: i.kind ?? 'clone',
            requestId: i.requestId,
            title: i.title ?? null,
            brief: i.task,
            placement: i.placement,
            message: { text: i.task },
        })
    }

    /* ------------------------------------------------------- ask / tell */

    async ask(actor: Actor, i: { requestId: string; to: string; text: string; deadlineMs?: number; senderLabel?: string }): Promise<OpenLineResult> {
        const assigneeLineId = this.resolve(actor, i.to)
        return this.s.open(actor, {
            kind: 'ask',
            requestId: i.requestId,
            assigneeLineId,
            deadlineAt: i.deadlineMs ? this.s.nowMs() + i.deadlineMs : null,
            title: i.text.slice(0, 80),
            message: { text: i.text, kind: 'ask', senderLabel: i.senderLabel ?? null },
        })
    }

    async tell(actor: Actor, i: { requestId: string; to: string; text: string; senderLabel?: string }): Promise<OpenLineResult> {
        const assigneeLineId = this.resolve(actor, i.to)
        return this.s.open(actor, {
            kind: 'tell',
            requestId: i.requestId,
            assigneeLineId,
            title: i.text.slice(0, 80),
            message: { text: i.text, kind: 'tell', senderLabel: i.senderLabel ?? null },
        })
    }

    /** send to=user, or a tell to=xiaoha: a note to the user's inbox. The line's state does not change. An ask to 小哈 goes through ask(). */
    async notifyUser(actor: Actor, i: { requestId: string; text: string; to: 'user' | 'xiaoha' }) {
        return this.s.deliver(actor, { requestId: i.requestId, text: i.to === 'xiaoha' ? `${XIAOHA_NOTE} ${i.text}` : i.text, informOnly: true, kind: 'report' })
    }

    async answer(actor: Actor, i: { requestId: string; askLineId: string; text: string; reportId?: string }) {
        return this.s.deliver(actor, { requestId: i.requestId, answerTo: i.askLineId, text: i.text, reportId: i.reportId ?? null })
    }

    /* -------------------------------------------------------- group chat */

    /** One resident chat line per group. */
    async ensureChat(groupId: string, title?: string): Promise<string> {
        const res = await this.s.open(SYSTEM, { kind: 'chat', requestId: `chat:${groupId}`, parentId: null, groupId, title: title ?? null })
        return res.lineId
    }

    joinChat(chatLineId: string, memberLineId: string): void {
        this.s.addMember(chatLineId, memberLineId)
    }

    leaveChat(chatLineId: string, memberLineId: string): void {
        this.s.removeMember(chatLineId, memberLineId)
    }

    /**
     * A group message with @mentions. Only mentioned members get a queue row; @all = every member.
     * Rows of one group never batch with another group or with private messages (scope chat:<group>).
     */
    async chatPost(i: { groupId: string; messageId: string; text: string; mentions: string[] | 'all'; senderLabel?: string; from?: Actor }): Promise<{ queueIds: string[] }> {
        const chatLineId = await this.ensureChat(i.groupId)
        const members = this.s.store.members(chatLineId).map((m) => m.member_line_id)
        const to = i.mentions === 'all' ? members : i.mentions.filter((m) => members.includes(m))
        if (to.length === 0) return { queueIds: [] }
        return this.s.post(i.from ?? SYSTEM, {
            requestId: `chat:${i.groupId}:${i.messageId}`,
            to,
            kind: 'message',
            text: i.text,
            workLineId: chatLineId,
            controlLineId: chatLineId,
            scope: `chat:${i.groupId}`,
            replyTarget: `group:${i.groupId}/msg:${i.messageId}`,
            senderLabel: i.senderLabel ?? null,
        })
    }

    /**
     * A line writes into a group (send to=group/<id>). Mentions in the text pick the receivers:
     * @line/<id>, @employee/<id>, @all. The writer must be a member of the group's chat line.
     */
    async chatSay(actor: Actor, i: { requestId: string; groupId: string; text: string }): Promise<{ queueIds: string[]; chatLineId: string }> {
        if (actor.kind !== 'line') refuse('forbidden', 'Only a line writes into a group this way.')
        const chatLineId = await this.ensureChat(i.groupId)
        let members = this.s.store.members(chatLineId).map((m) => m.member_line_id)
        if (!members.includes(actor.lineId)) {
            // A member of the group whose line was never mentioned there yet joins the chat line now.
            if (!this.groupMember?.(i.groupId, actor.sessionId)) refuse('forbidden', `You are not in group ${i.groupId}.`)
            this.joinChat(chatLineId, actor.lineId)
            members = [...members, actor.lineId]
        }
        const targets = new Set<string>()
        // Who it addresses, from the text without code and quotations; everybody only when it starts so (routingText).
        const routing = employeeRoutingText(i.text)
        if (addressesAll(routing)) members.forEach((m) => targets.add(m))
        for (const m of routing.matchAll(/@(line|employee)\/([A-Za-z0-9_-]+)/g)) {
            try {
                targets.add(this.resolve(actor, `${m[1]}/${m[2]}`))
            } catch {
                /* an unknown mention is plain text */
            }
        }
        targets.delete(actor.lineId)
        const to = [...targets].filter((t) => members.includes(t))
        this.s.mayTalk(actor, to, i.text, i.requestId)
        for (const fn of this.mirrors) fn({ groupId: i.groupId, chatLineId, fromLineId: actor.lineId, text: i.text, requestId: i.requestId })
        if (to.length === 0) return { queueIds: [], chatLineId }
        const res = await this.s.post(actor, {
            requestId: i.requestId,
            to,
            kind: 'message',
            text: i.text,
            workLineId: chatLineId,
            controlLineId: chatLineId,
            scope: `chat:${i.groupId}`,
            replyTarget: `group:${i.groupId}/msg:${i.requestId}`,
        })
        return { queueIds: res.queueIds, chatLineId }
    }

    /* ------------------------------------------------------------- tasks */

    async openTask(actor: Actor, i: { requestId: string; title: string; goal: string; acceptance?: string; placement?: Partial<Placement>; sessionId?: string }): Promise<OpenLineResult> {
        return this.s.open(actor, {
            kind: 'task',
            requestId: i.requestId,
            title: i.title,
            goal: i.goal,
            brief: i.goal,
            acceptance: i.acceptance ?? null,
            placement: i.placement,
            sessionId: i.sessionId ?? null,
            message: i.sessionId ? null : { text: i.goal },
        })
    }

    /** Task lead opens an execution or review line. The registry refuses other callers. */
    async openSubline(actor: Actor, i: { requestId: string; kind: 'subtask' | 'review'; title: string; brief: string; acceptance?: string; placement?: Partial<Placement> }): Promise<OpenLineResult> {
        return this.s.open(actor, {
            kind: i.kind,
            requestId: i.requestId,
            title: i.title,
            brief: i.brief,
            acceptance: i.acceptance ?? null,
            placement: i.placement,
            message: { text: i.brief },
        })
    }

    /* --------------------------------------------------------- schedules */

    /**
     * Fire one schedule slot. Idempotent on (scheduleId, slotAt): a crash after the claim and a retry
     * run once. mode=isolated opens a run line with its own session; mode=main injects a trigger
     * into the target line. A paused target skips the slot (the caller records skipped).
     */
    async fireSchedule(i: {
        scheduleId: string
        slotAt: number
        mode: 'isolated' | 'main'
        prompt: string
        ownerLineId?: string | null
        targetLineId?: string | null
        placement?: Partial<Placement>
        title?: string
        /** scheduleRunNow: the user started this run by hand. */
        handedByUser?: boolean
        /** The schedule's employee: owner of an isolated run line (AD-35). */
        employeeId?: string | null
    }): Promise<{ skipped: true; reason: string } | ({ skipped: false } & OpenLineResult)> {
        const requestId = `sched:${i.scheduleId}:${i.slotAt}`
        if (i.mode === 'main') {
            if (!i.targetLineId) refuse('invalid_input', 'A main-mode schedule needs a target line.')
            if (this.s.isPaused(i.targetLineId)) return { skipped: true, reason: 'paused' }
            const res = await this.s.open(SCHEDULE, {
                kind: 'run_light',
                requestId,
                parentId: i.targetLineId,
                upstream: 'schedule',
                assigneeLineId: i.targetLineId,
                title: i.title ?? null,
                message: { text: i.prompt, kind: 'trigger', senderLabel: 'schedule' },
                handedByUser: i.handedByUser,
            })
            return { skipped: false, ...res }
        }
        if (i.ownerLineId && this.s.isPaused(i.ownerLineId)) return { skipped: true, reason: 'paused' }
        const res = await this.s.open(SCHEDULE, {
            kind: 'run',
            requestId,
            parentId: i.ownerLineId ?? null,
            upstream: 'schedule',
            title: i.title ?? null,
            brief: i.prompt,
            placement: i.placement,
            message: { text: i.prompt, kind: 'trigger', senderLabel: 'schedule' },
            handedByUser: i.handedByUser,
            employeeId: i.employeeId ?? null,
        })
        return { skipped: false, ...res }
    }
}
