import { useEffect, useRef } from 'react'
import { useQueryClient, type QueryClient } from '@tanstack/react-query'
import { API_V2_BASE, SSE_V2_PATH, type SseV2Event } from '@matemind/protocol/v2'
import { useSource } from './hooks'
import { MISSED, type Follow } from './hub'
import { hearHints, hearTabs, isPushed, setPushed } from './pushed'
import type { Hint } from './reads'

/** Between two reads of the same view at least this long. What the user acts on comes at once: the hub sends its hints once a second. */
const SOON = 100, PART = 1_000, RUNTIME = 5_000, SLOW = 60_000
/** The views a hint can change. Making one again costs a request only for what the hint touched (reads.ts). */
const HOME = ['home', 'open', 'items', 'asks'], ITEM = ['item', 'conversation']
const VIEWS: Record<Hint['type'], [gap: number, views: string[]][]> = {
    hello: [], ping: [],
    inbox: [[SOON, [...HOME, ...ITEM, 'asksLater', 'asksOfItem', 'memory']], [RUNTIME, ['runtime', 'overview']], [SLOW, ['handover']]],
    line: [[SOON, [...HOME, ...ITEM, 'employees', 'employee']], [RUNTIME, ['runtime', 'overview', 'schedules']]],
    message: [[SOON, [...HOME, ...ITEM, 'employees']], [RUNTIME, ['overview']]],
    delivery: [[SOON, [...HOME, ...ITEM, 'gallery', 'report', 'reportsHere', 'asksOfItem', 'employee']], [RUNTIME, ['overview', 'schedules']], [SLOW, ['handover']]],
    // An employee changed a report: the text on screen, and the questions in it.
    report: [[SOON, ['report', 'reportsHere', 'asks', 'asksOfItem', 'conversation']]],
    marks: [[SOON, ['home', 'open', 'items', 'item']]],
    group: [[SOON, ['open', 'items', 'groups']]],
    ask: [[SOON, [...HOME, ...ITEM, 'asksLater', 'asksOfItem', 'employees']], [RUNTIME, ['overview']]],
    memory: [[SOON, ['memory', 'memorySearch', 'memoryEntry']]],
    employee: [[SOON, ['employees', 'employee']]],
    schedule: [[SOON, ['schedules']]],
    // Every use of a tool is one of these. Only 运行情况 shows them.
    ops: [[RUNTIME, ['runtime']]],
    session: [[PART, ['conversation']]],
}

/** Reads views again, each when its turn has come, and never twice at a time: on a slow hub a read that is broken off by the next one never ends. */
class Turns {
    private readonly due = new Map<string, number>()
    private readonly last = new Map<string, number>()
    private readonly busy = new Set<string>()
    private timer: ReturnType<typeof setTimeout> | null = null
    constructor(private readonly qc: QueryClient, private readonly rests: () => boolean) {}

    want(view: string, gap: number) {
        const now = Date.now(), at = Math.max(now + SOON, (this.last.get(view) ?? 0) + gap)
        this.due.set(view, Math.min(this.due.get(view) ?? Infinity, at))
        this.arm()
    }

    /** Nothing is read while the page is out of sight; it is due when the page is back. */
    arm() {
        if (this.timer) clearTimeout(this.timer)
        this.timer = null
        if (this.rests()) return
        const next = Math.min(...[...this.due].filter(([v]) => !this.busy.has(v)).map(([, at]) => at))
        if (next !== Infinity) this.timer = setTimeout(() => this.go(), Math.max(0, next - Date.now()))
    }

    private go() {
        const now = Date.now()
        for (const [view, at] of [...this.due]) {
            if (at > now || this.busy.has(view)) continue
            this.due.delete(view); this.last.set(view, now); this.busy.add(view)
            let done = false
            const end = () => { if (done) return; done = true; this.busy.delete(view); this.arm() }
            void read(this.qc, view).then(end, end)
            // Without a network it does not end.
            setTimeout(end, 15_000)
        }
        this.arm()
    }

    stop() { if (this.timer) clearTimeout(this.timer); this.timer = null; this.due.clear() }
}

/** The list of employees is on every page for the names and faces; only where their states show is it worth a request each time. */
function read(qc: QueryClient, view: string) {
    const key = view === '*' ? ['v2'] : ['v2', view]
    if (view !== 'employees') return qc.invalidateQueries({ queryKey: key })
    const shown = qc.getQueryCache().find({ queryKey: key, exact: true })?.observers.some((o) => o.options.meta?.states)
    return qc.invalidateQueries({ queryKey: key, refetchType: shown ? 'active' : 'none' })
}

const FIRST_WAIT = 1_000, MOST_WAIT = 15_000
/** Not all tabs at the same moment after the hub was away. */
const wait = (tries: number) => Math.min(FIRST_WAIT * 2 ** tries, MOST_WAIT) * (0.5 + Math.random())
/** A stream that opens later than this after the page has more to ask than the last events. */
const OPENING_MS = 15_000
const WAKE_MS = 1_500
/** The hub says something every 25 seconds. */
const SILENT_MS = 65_000
/** A tab out of sight this long lets go of the stream. A quick look at another tab does not. */
export const AWAY_MS = 60_000

/**
 * Keeps the v2 pages fresh from the hub event stream (GET /api/v2/stream, token in the query like the v1 stream). A hint
 * marks what it touches and the views on screen are made again. While the stream is up nothing polls; hooks.ts polls
 * without it. After a break the events of that time are read, and only what they touch.
 */
export function V2Live(props: { url: (path: string) => string; token: string | null }) {
    const source = useSource() as ReturnType<typeof useSource> & { ready?: Promise<'mock' | 'hub'>; follow?: Follow }
    const qc = useQueryClient(), token = useRef(props.token), opened = useRef(Date.now())
    // A new token is for the next stream. This one goes on: the hub looks at the token when it opens.
    token.current = props.token
    const signedIn = !!props.token
    useEffect(() => {
        let es: EventSource | null = null, dead = false, cursor: number | null = null, tries = 0, heard = Date.now(), missing = 0
        let retry: ReturnType<typeof setTimeout> | null = null, away: ReturnType<typeof setTimeout> | null = null
        const hidden = () => document.visibilityState === 'hidden'
        /** Back in sight, and the stream is on its way: what is due waits for it a moment, or all of it is read twice. */
        let waking: ReturnType<typeof setTimeout> | null = null
        const turns = new Turns(qc, () => hidden() || waking !== null)
        const awake = () => { if (waking) { clearTimeout(waking); waking = null; turns.arm() } }
        const follow = () => source.follow
        const all = () => { follow()?.all(); turns.want('*', SOON) }
        /** Makes the views again from what is here, for the times on them. */
        const times = () => { for (const v of [...HOME, ...ITEM]) turns.want(v, SOON) }
        const onHint = (h: Hint) => { follow()?.hint(h); for (const [gap, views] of VIEWS[h.type] ?? []) for (const v of views) turns.want(v, gap) }

        /** The stream is there again (or for the first time, after the page read its first views): what happened before it began? */
        /** Some things change by time alone: 挂起 is over, a colleague is late. */
        const look = setInterval(() => {
            if (hidden() || !isPushed()) return
            if (follow()?.dueIn?.() !== 0) return
            follow()!.due()
            for (const v of [...HOME, 'item', 'asksLater']) turns.want(v, SOON)
        }, 1_000)
        const catchUp = async (now: number) => {
            const mine = ++missing, was = cursor
            cursor = now
            let hints: Hint[] | null | undefined = []
            if (was === null) hints = Date.now() - opened.current > OPENING_MS ? null : await follow()?.missed(Math.max(0, now - 100), opened.current)
            else if (now !== was) hints = now < was || now - was >= MISSED ? null : await follow()?.missed(was)
            if (dead || mine !== missing || !es) return
            if (hints) hints.forEach(onHint)
            else all()
            // Reports have no events.
            if (was !== null && hints) onHint({ type: 'report', reportId: '' })
            follow()?.up(true); setPushed(true)
            if (was !== null) times()
            awake()
        }
        const onEvent = (m: MessageEvent) => {
            heard = Date.now()
            let e: SseV2Event
            try { e = JSON.parse(m.data) as SseV2Event } catch { return }
            if (e.type === 'hello') { void catchUp(e.cursor); return }
            if (e.type === 'ops') cursor = Math.max(cursor ?? 0, e.eventId)
            onHint(e)
        }
        const close = () => {
            es?.close(); es = null; missing++
            if (retry) clearTimeout(retry)
            retry = null
            follow()?.up(false); setPushed(false)
        }
        const connect = () => {
            close()
            if (dead || !token.current || hidden()) return
            const u = new URL(props.url(`${API_V2_BASE}${SSE_V2_PATH}`), window.location.href)
            u.searchParams.set('token', token.current)
            const cur = es = new EventSource(u.toString())
            heard = Date.now()
            cur.onmessage = onEvent
            // Named events (event: <type>) carry the same JSON.
            for (const t of ['hello', 'ping', 'inbox', 'line', 'message', 'delivery', 'report', 'marks', 'group', 'ask', 'schedule', 'memory', 'employee', 'ops']) cur.addEventListener(t, (m) => onEvent(m as MessageEvent))
            cur.onopen = () => { tries = 0; heard = Date.now() }
            // The browser would try again by itself, every tab after the same 3 seconds, and not at all after a 502.
            cur.onerror = () => { if (es === cur && !dead) again(wait(tries++)) }
        }
        const again = (ms: number) => { close(); retry = setTimeout(connect, ms); awake() }

        const onOnline = () => { if (!es && started) again(Math.random() * 300) }
        const onSight = () => {
            if (hidden()) { away ??= setTimeout(() => { away = null; if (hidden()) close() }, AWAY_MS); return }
            if (away) clearTimeout(away)
            away = null
            if (!started) return
            // What was told meanwhile is due now. Without a stream it first asks what it missed.
            if (es) times()
            else { waking ??= setTimeout(awake, WAKE_MS); connect() }
        }
        /** A computer that slept, or a network that changed, leaves a stream that says nothing any more. */
        const watch = setInterval(() => { if (es && !hidden() && Date.now() - heard > SILENT_MS) again(wait(0)) }, 10_000)
        let started = false
        void (source.ready ?? Promise.resolve(source.kind)).then((kind) => { if (kind === 'hub' && !dead) { started = true; connect() } })
        // The page lets go of a report a minute after it was left (lib/query-client.ts); then nothing here holds it either.
        const left = qc.getQueryCache().subscribe((e) => { const [all, view, id] = e.query.queryKey; if (e.type === 'removed' && all === 'v2' && view === 'report') follow()?.left?.(String(id)) })
        const deaf = [left, hearHints(onHint), hearTabs(() => { if (started) { follow()?.all(true); turns.want('*', SOON) } })]
        window.addEventListener('online', onOnline); document.addEventListener('visibilitychange', onSight)
        return () => {
            dead = true
            close(); turns.stop(); clearInterval(watch); clearInterval(look); deaf.forEach((f) => f())
            if (away) clearTimeout(away)
            if (waking) clearTimeout(waking)
            window.removeEventListener('online', onOnline); document.removeEventListener('visibilitychange', onSight)
        }
    }, [source, qc, props.url, signedIn])
    return null
}
