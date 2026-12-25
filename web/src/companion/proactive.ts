import type { WorkItem } from './workItems'

/**
 * 主动开口：工作台「需要你」里有新事项时，小哈说一句短话，悬浮物上方出气泡（设计稿 standby ③）。
 *
 * - 来源只有工作台的「需要你」：buildWorkbench 里 state 为 need、kind 为 verdict（任务交付等验收）、
 *   decision（决定等选）、request（会话等回复）的事项。草稿等确认不报。不另起一套判断。
 * - 去重：按事项 id 在本机记一笔。报过的不再报，刷新页面也不再报。
 * - 「稍后」：30 分钟内不报这件事，到点再报一次。
 * - 免打扰：有新事项只记下来，悬浮物亮琥珀点；不出声、不弹气泡。打开浮层后琥珀点熄灭。
 * - 第一次在这台设备上运行时，已有的事项都算报过，不一次念一串旧事。
 *
 * 这里只有纯逻辑和本机存储。组件在 CompanionOrb 的 useProactive 里。
 */

export type NeedKind = 'verdict' | 'decision' | 'request'
export const NEED_KINDS: readonly NeedKind[] = ['verdict', 'decision', 'request']

export type NeedEvent = {
    /** The workbench item id: task:…, decision:…:…, request:…. */
    id: string
    kind: NeedKind
    /** The short line 小哈 says and the bubble shows. */
    line: string
    /** What 「念给我听」 reads: the line plus the question or the options. */
    detail: string
    /** Where 「打开」 goes. */
    taskId: string | null
    sessionId: string | null
    at: number
}

export const LATER_MS = 30 * 60_000
/** A bubble nobody answers hides by itself; the event counts as told. */
export const BUBBLE_MS = 2 * 60_000
const KEEP_MS = 14 * 86_400_000
const MAX_MARKS = 300

type Translate = (key: string, params?: Record<string, string | number>) => string

/** Short enough to say in one breath. */
export function clip(text: string, max = 12): string {
    const s = text.replace(/\s+/g, ' ').trim()
    return [...s].length > max ? [...s].slice(0, max - 1).join('') + '…' : s
}

/** The workbench items that 小哈 may report, as events with their spoken line. Newest first. */
export function needEvents(items: readonly WorkItem[], t: Translate): NeedEvent[] {
    const out: NeedEvent[] = []
    for (const item of items) {
        if (item.state !== 'need' || !NEED_KINDS.includes(item.kind as NeedKind)) continue
        const kind = item.kind as NeedKind
        const name = clip(kind === 'decision' ? item.work : item.work || item.title) || t('companion.need.untitled')
        let line: string, detail: string
        if (kind === 'verdict') {
            line = t('companion.need.verdict', { name })
            detail = t('companion.need.verdictDetail', { name })
        } else if (kind === 'decision') {
            line = t('companion.need.decision', { name })
            const options = item.decision?.options.slice(0, 4).map(o => clip(o, 20)).join('、') ?? ''
            detail = t('companion.need.decisionDetail', { name, question: clip(item.title, 60) }) + (options ? t('companion.need.options', { options }) : '')
        } else {
            const question = item.titleKey === 'workbench.item.question'
            line = t(question ? 'companion.need.question' : 'companion.need.approval', { name })
            detail = line + t('companion.need.requestDetail')
        }
        out.push({ id: item.id, kind, line, detail, taskId: item.taskId, sessionId: item.sessionId, at: item.at })
    }
    return out.sort((a, b) => b.at - a.at)
}

/* ─── 本机记录 ─────────────────────────────────────────────────────────── */

/** told: reported (bubble shown or read out). later: 「稍后」 until `until`. quiet: came in during 免打扰; `seen` once the panel opened. */
export type Mark = { s: 'told' | 'later' | 'quiet'; t: number; until?: number; seen?: boolean }
type Saved = { v: 1; init: boolean; dnd: boolean; marks: Record<string, Mark> }
type Store = Pick<Storage, 'getItem' | 'setItem'>

export const PROACTIVE_KEY = 'xiaoha.proactive.v1'

export class ProactiveStore {
    private data: Saved
    private listeners = new Set<() => void>()
    private version = 0

    constructor(private readonly store: Store | undefined = globalThis.localStorage) {
        this.data = { v: 1, init: false, dnd: false, marks: {} }
        try {
            const raw = JSON.parse(store?.getItem(PROACTIVE_KEY) ?? 'null') as Saved | null
            if (raw?.v === 1 && raw.marks && typeof raw.marks === 'object') this.data = { v: 1, init: Boolean(raw.init), dnd: Boolean(raw.dnd), marks: raw.marks }
        } catch { /* A broken record starts over. */ }
    }

    get init() { return this.data.init }
    get dnd() { return this.data.dnd }
    mark(id: string): Mark | undefined { return this.data.marks[id] }
    marks(): Readonly<Record<string, Mark>> { return this.data.marks }

    setDnd(on: boolean) { this.data.dnd = on; this.save() }
    setInit() { this.data.init = true; this.save() }
    put(id: string, mark: Mark) { this.data.marks[id] = mark; this.save() }
    putMany(entries: [string, Mark][]) { for (const [id, mark] of entries) this.data.marks[id] = mark; this.save() }

    /** Drop old marks so the record stays small. Marks of events still open are kept. */
    prune(openIds: ReadonlySet<string>, now: number) {
        const entries = Object.entries(this.data.marks)
        const keep = entries.filter(([id, m]) => openIds.has(id) || now - m.t < KEEP_MS)
            .sort((a, b) => b[1].t - a[1].t).slice(0, MAX_MARKS)
        if (keep.length === entries.length) return
        this.data.marks = Object.fromEntries(keep)
        this.save()
    }

    snapshot = () => this.version
    subscribe = (listener: () => void) => { this.listeners.add(listener); return () => { this.listeners.delete(listener) } }

    private save() {
        this.version++
        try { this.store?.setItem(PROACTIVE_KEY, JSON.stringify(this.data)) } catch { /* Full storage: keep it for this visit. */ }
        for (const listener of this.listeners) listener()
    }
}

/** May this event be reported now? Never told, or its 「稍后」 has run out. */
export function due(mark: Mark | undefined, now: number): boolean {
    if (!mark) return true
    return mark.s === 'later' && now >= (mark.until ?? 0)
}

/* ─── 控制器 ───────────────────────────────────────────────────────────── */

export type ProactiveView = {
    /** The event in the bubble now. */
    current?: NeedEvent
    /** Events that came in during 免打扰 and the user has not looked at yet: the orb's amber dot. */
    quiet: number
}

export type Voice = {
    /** Say a short line now (or at the next quiet moment). */
    say: (text: string) => void
}

/**
 * One per window. `update` takes the current 「需要你」 events (on every change and on a slow timer);
 * the buttons call `readAloud`, `open` and `later`.
 */
export class Proactive {
    private view: ProactiveView = { quiet: 0 }
    private listeners = new Set<() => void>()
    private shownAt = 0
    private openIds = new Set<string>()

    constructor(readonly store: ProactiveStore, private voice: Voice, private readonly clock: () => number = Date.now) {}

    setVoice(voice: Voice) { this.voice = voice }

    snapshot = () => this.view
    subscribe = (listener: () => void) => { this.listeners.add(listener); return () => { this.listeners.delete(listener) } }

    get dnd() { return this.store.dnd }

    setDnd(on: boolean) {
        this.store.setDnd(on)
        // Turning it on hides a bubble that is up; nothing is said.
        if (on && this.view.current) this.set({ current: undefined })
        this.emit()
    }

    /**
     * Take the current events. `blocked` is true while the standby bubble shows the user's own words:
     * the new event waits until that bubble is gone.
     */
    update(events: readonly NeedEvent[], blocked = false) {
        const now = this.clock()
        this.openIds = new Set(events.map(e => e.id))
        if (!this.store.init) {
            // First run on this device: what is already waiting counts as told.
            this.store.putMany(events.map(e => [e.id, { s: 'told', t: now }]))
            this.store.setInit()
        }
        let current = this.view.current
        // The thing was handled elsewhere (accepted, answered): the bubble goes.
        if (current && !this.openIds.has(current.id)) current = undefined
        if (current && now - this.shownAt >= BUBBLE_MS) current = undefined
        const fresh = events.filter(e => due(this.store.mark(e.id), now))
        if (this.store.dnd) {
            // 免打扰: write them down, light the amber dot, say nothing.
            if (fresh.length) this.store.putMany(fresh.map(e => [e.id, { s: 'quiet', t: now }]))
        } else if (!current && !blocked && fresh.length) {
            current = fresh[0]
            this.store.put(current.id, { s: 'told', t: now })
            this.shownAt = now
            this.voice.say(current.line)
        }
        this.store.prune(this.openIds, now)
        this.set({ current, quiet: this.quietCount() })
    }

    /** 念给我听: 小哈 reads the detail. The bubble stays, so 「打开」 is still there. */
    readAloud() {
        const current = this.view.current
        if (!current) return
        this.shownAt = this.clock()
        this.voice.say(current.detail)
    }

    /** 打开: hide the bubble and return where to go. */
    open(): NeedEvent | undefined {
        const current = this.view.current
        this.set({ current: undefined })
        return current
    }

    /** 稍后: not again for 30 minutes, then once more. */
    later() {
        const current = this.view.current
        if (!current) return
        const now = this.clock()
        this.store.put(current.id, { s: 'later', t: now, until: now + LATER_MS })
        this.set({ current: undefined })
    }

    /** Tapping the bubble itself: hide it; it was told. */
    dismiss() { if (this.view.current) this.set({ current: undefined }) }

    /** The panel opened: the amber dot goes out. */
    seeQuiet() {
        const now = this.clock()
        const marks = Object.entries(this.store.marks()).filter(([, m]) => m.s === 'quiet' && !m.seen)
        if (!marks.length) return
        this.store.putMany(marks.map(([id, m]) => [id, { ...m, seen: true, t: now }]))
        this.set({ quiet: 0 })
    }

    private quietCount() {
        return Object.entries(this.store.marks()).filter(([id, m]) => m.s === 'quiet' && !m.seen && this.openIds.has(id)).length
    }

    private set(patch: Partial<ProactiveView>) {
        const next = { ...this.view, ...patch }
        if (next.current === this.view.current && next.quiet === this.view.quiet) return
        this.view = next
        this.emit()
    }

    private emit() { for (const listener of this.listeners) listener() }
}

/** The line handed to the cerebellum: it says the quoted words and nothing else. */
export function spoken(text: string): string {
    return `【需要你】${text}`
}
