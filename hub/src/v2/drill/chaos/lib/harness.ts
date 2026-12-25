/**
 * Drill harness: owns one isolated environment per scenario run.
 *  - a temp dir with the test database, the clock file and the 3 ledgers
 *  - the hub under test (refhub, or the real v2 hub with MATEMIND_DRILL=1) on a random port
 *  - the fake runner (separate process, survives hub kill -9)
 * Time is virtual. Nothing sleeps except while waiting for a process to boot or die.
 */
import { copyFileSync, mkdtempSync, mkdirSync, rmSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import type { Subprocess } from 'bun'
import { appendJsonl, Ledgers, readJsonl, type Expect, type ResultKind } from './ledger'
import { msgMarker, parseMarkers, type Actor, type RoundItem, type SessionMode } from './types'

const CHAOS_DIR = resolve(import.meta.dir, '..')
const REPO_DIR = resolve(CHAOS_DIR, '../../../../..')

export type Target = 'refhub' | 'v2'
export interface DrillOptions {
    target: Target
    bugs?: string[] // refhub mutants
    keep?: boolean
    verbose?: boolean
    /** Start the hub on a copy of this prebuilt v2 database (e.g. a migration output). The file itself is never written. */
    seedDb?: string
}

export class HubDown extends Error {
    constructor(what: string) {
        super(`hub down during ${what}`)
        this.name = 'HubDown'
    }
}

async function freePort(): Promise<number> {
    const s = Bun.serve({ port: 0, hostname: '127.0.0.1', fetch: () => new Response('') })
    const p = s.port!
    s.stop(true)
    return p
}
/** One hub or runner call longer than this is a hang, reported as a failure. */
const CALL_TIMEOUT_MS = 30_000
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

export class Drill {
    readonly dir: string
    readonly ledgers: Ledgers
    hubPort = 0
    runnerPort = 0
    hubProc: Subprocess | null = null
    runnerProc: Subprocess | null = null
    hubRestarts = 0
    log: string[] = []
    private resultCursor = 0
    private reqSeq = 0

    private constructor(
        readonly name: string,
        readonly opts: DrillOptions,
    ) {
        this.dir = mkdtempSync(join(tmpdir(), `matemind-chaos-${name}-`))
        mkdirSync(`${this.dir}/ledgers`, { recursive: true })
        this.ledgers = new Ledgers(`${this.dir}/ledgers`)
    }

    static async start(name: string, opts: DrillOptions): Promise<Drill> {
        const d = new Drill(name, opts)
        if (opts.seedDb) {
            if (!existsSync(opts.seedDb)) throw new Error(`seedDb not found: ${opts.seedDb}`)
            // WAL-mode seeds keep recent pages in -wal; copy the sidecar files too.
            const dst = `${d.dir}/v2-drill.db`
            copyFileSync(opts.seedDb, dst)
            for (const ext of ['-wal', '-shm']) if (existsSync(opts.seedDb + ext)) copyFileSync(opts.seedDb + ext, dst + ext)
            // Lines from a migration name real agents (claude, codex …). In the drill every session runs on
            // the fake runner, so the copy points their placement at the 'drill' executor. The seed file is untouched.
            const { Database } = await import('bun:sqlite')
            const db = new Database(dst)
            try {
                db.exec(`UPDATE line_specs SET placement = json_set(coalesce(placement, '{}'), '$.agent', 'drill')
                         WHERE coalesce(json_extract(placement, '$.agent'), '') <> 'drill'`)
            } catch {
                // no line_specs table yet: nothing to point
            } finally {
                db.close()
            }
        }
        d.hubPort = await freePort()
        d.runnerPort = await freePort()
        d.runnerProc = Bun.spawn(['bun', join(CHAOS_DIR, 'lib/fake-runner.ts'), String(d.runnerPort), d.dir, d.hubUrl], {
            stdout: opts.verbose ? 'inherit' : 'ignore',
            stderr: 'inherit',
        })
        await d.waitUrl(`${d.runnerUrl}/health`, 'runner')
        await d.startHub()
        return d
    }

    get hubUrl() {
        return `http://127.0.0.1:${this.hubPort}`
    }
    get runnerUrl() {
        return `http://127.0.0.1:${this.runnerPort}`
    }

    note(s: string) {
        this.log.push(s)
        if (this.opts.verbose) console.log(`  · ${s}`)
    }

    /* ------------------------------------------------------------ hub process */
    hubCommand(): string[] {
        if (this.opts.target === 'refhub') return ['bun', join(CHAOS_DIR, 'refhub/server.ts')]
        // Real v2 composition root (bootV2 + drill module) on a test db: hub/src/v2/drill/serve.ts.
        // MATEMIND_CHAOS_HUB_CMD points it at another build tree (e.g. the deployed instance's checkout).
        return (process.env.MATEMIND_CHAOS_HUB_CMD ?? `bun ${join(REPO_DIR, 'hub/src/v2/drill/serve.ts')}`).split(' ')
    }
    async startHub() {
        const env = {
            ...process.env,
            MATEMIND_DRILL: '1',
            MATEMIND_DRILL_DIR: this.dir,
            MATEMIND_DRILL_PORT: String(this.hubPort),
            MATEMIND_DRILL_RUNNER_URL: this.runnerUrl,
            MATEMIND_REFHUB_BUG: (this.opts.bugs ?? []).join(','),
            MATEMIND_HOME: `${this.dir}/hub-home`,
            DB_PATH: `${this.dir}/hub-home/matemind.db`,
            MATEMIND_LISTEN_PORT: String(this.hubPort),
            MATEMIND_LISTEN_HOST: '127.0.0.1',
        }
        mkdirSync(`${this.dir}/hub-home`, { recursive: true })
        this.hubProc = Bun.spawn(this.hubCommand(), { env, cwd: REPO_DIR, stdout: this.opts.verbose ? 'inherit' : 'ignore', stderr: 'inherit' })
        await this.waitUrl(`${this.hubUrl}/__drill/health`, 'hub', (j) => j?.ok === true)
    }
    hubAlive(): boolean {
        return !!this.hubProc && this.hubProc.exitCode === null && this.hubProc.signalCode === null
    }
    async waitHubDead(ms = 5000) {
        const t0 = Date.now()
        while (this.hubAlive() && Date.now() - t0 < ms) await sleep(20)
        if (this.hubAlive()) throw new Error('hub did not die at killpoint')
    }
    /** External kill -9 (fault points outside a transaction). */
    async killHub() {
        this.note('kill -9 hub')
        this.hubProc?.kill('SIGKILL')
        await this.waitHubDead()
    }
    async restartHub() {
        if (this.hubAlive()) await this.killHub()
        this.hubRestarts++
        this.note(`restart hub #${this.hubRestarts}`)
        await this.startHub()
    }
    private async waitUrl(url: string, what: string, ok: (j: any) => boolean = () => true) {
        const t0 = Date.now()
        while (Date.now() - t0 < 20_000) {
            try {
                const r = await fetch(url)
                if (r.ok && ok(await r.json())) return
            } catch {}
            await sleep(50)
        }
        throw new Error(`${what} did not start: ${url}`)
    }

    /* ------------------------------------------------------------ raw calls */
    async hub(path: string, body: unknown = {}): Promise<any> {
        let r: Response
        try {
            r = await fetch(this.hubUrl + path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(CALL_TIMEOUT_MS) })
        } catch (e) {
            if ((e as Error)?.name === 'TimeoutError') throw new Error(`hub ${path} did not answer in ${CALL_TIMEOUT_MS / 1000}s`)
            throw new HubDown(path)
        }
        if (r.status === 503) throw new HubDown(path)
        const j = await r.json()
        if (r.status >= 400) throw new Error(`hub ${path} ${r.status}: ${JSON.stringify(j)}`)
        return j
    }
    async runner(path: string, body: unknown = {}): Promise<any> {
        const r = await fetch(this.runnerUrl + path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(CALL_TIMEOUT_MS) })
        const j = await r.json()
        if (r.status >= 400) throw new Error(`runner ${path} ${r.status}: ${JSON.stringify(j)}`)
        return j
    }

    /* ------------------------------------------------------------ time */
    async now(): Promise<number> {
        return ((await (await fetch(`${this.hubUrl}/__drill/clock`)).json()) as { now: number }).now
    }
    async advance(ms: number) {
        await this.hub('/__drill/clock/advance', { ms })
    }
    async tick() {
        return this.hub('/__drill/tick')
    }
    async step() {
        return this.runner('/__ctl/step', { now: await this.now().catch(() => 0) })
    }
    /**
     * Drive tick + runner step until nothing moves twice in a row.
     * advanceMs > 0 moves virtual time each iteration (lets leases and deadlines expire).
     */
    async settle(o: { maxIters?: number; advanceMs?: number } = {}) {
        const max = o.maxIters ?? 60
        let quiet = 0
        for (let i = 0; i < max; i++) {
            const t = await this.tick()
            const s = await this.step()
            await this.collectResults()
            const moved = (t.moved ?? 0) + (t.claimed ?? 0) + (t.spawned ?? 0) + (t.notices ?? 0) + (t.resumed ?? 0) + s.did.length + s.sent
            if (o.advanceMs) await this.advance(o.advanceMs)
            quiet = moved === 0 ? quiet + 1 : 0
            if (quiet >= 2) return i
        }
        return max
    }
    /** Pass virtual time in slices, driving the system in each slice. */
    async passTime(totalMs: number, sliceMs: number) {
        for (let t = 0; t < totalMs; t += sliceMs) {
            await this.advance(sliceMs)
            await this.settle({ maxIters: 10 })
        }
    }

    /* ------------------------------------------------------------ actors */
    async line(lineId: string): Promise<{ line: any; binding: { session_id: string; version: number } | null }> {
        return this.hub('/__drill/api/line', { lineId })
    }
    async actorOf(lineId: string): Promise<Actor> {
        const { binding } = await this.line(lineId)
        if (!binding) throw new Error(`line ${lineId} has no binding`)
        return { kind: 'line', lineId, sessionId: binding.session_id, bindingVersion: binding.version }
    }
    async sessionOf(lineId: string): Promise<string> {
        const { binding } = await this.line(lineId)
        if (!binding) throw new Error(`line ${lineId} has no binding`)
        return binding.session_id
    }
    rid(tag: string) {
        return `${this.name}-${tag}-${++this.reqSeq}`
    }

    /* ------------------------------------------------------------ write API (logged in the send ledger) */
    async bootstrapMain(tag: string, machineId = 'm1'): Promise<string> {
        const r = await this.hub('/__drill/api/bootstrap_main', { machineId, employeeId: `drill-${tag}`, requestId: `boot-${this.name}-${tag}` })
        if (r.ok === false || !r.lineId) throw new Error(`bootstrap ${tag} refused: ${JSON.stringify(r)}`)
        await this.settle()
        this.note(`main ${tag} = ${r.lineId}`)
        return r.lineId
    }
    /** Post a logical message. Retries with the same requestId if the hub is down (caller restarts it). */
    async post(from: string | 'user', to: string, kind: 'message' | 'ask' | 'tell', msg: string, o: { deadlineMs?: number; requestId?: string } = {}) {
        const actor: Actor = from === 'user' ? { kind: 'user' } : await this.actorOf(from)
        const requestId = o.requestId ?? this.rid(msg)
        const deadlineAt = o.deadlineMs ? (await this.now()) + o.deadlineMs : undefined
        const expect: Expect = kind === 'ask' ? 'result' : 'exec'
        this.ledgers.send({ t: await this.now(), msg, recipient: to, sender: from, kind, expect })
        const r = await this.hub('/__drill/api/post', { actor, to, kind, text: `${msgMarker(msg)}${kind === 'ask' ? ' [ask]' : ''} ${kind} from ${from}`, deadlineAt, requestId })
        if (r.ok === false) throw new Error(`post refused: ${JSON.stringify(r)}`)
        if (r.lineId) appendJsonl(`${this.dir}/ledgers/threads.jsonl`, { msg, thread: r.lineId })
        return { ...r, requestId }
    }
    /** Open a clone. deliver=false: the clone only works on its brief and stays open (no delivery). */
    async openClone(parent: string, msg: string, o: { requestId?: string; machineId?: string; deliver?: boolean } = {}) {
        const actor = await this.actorOf(parent)
        const requestId = o.requestId ?? this.rid(msg)
        const deliver = o.deliver !== false
        const brief = deliver ? `${msgMarker(msg)} [brief] do the job and deliver` : `${msgMarker(msg)} keep working, do not deliver yet`
        const r = await this.hub('/__drill/api/open', { actor, kind: 'clone', parentId: parent, brief, requestId, machineId: o.machineId })
        if (r.ok === false) throw new Error(`open refused: ${JSON.stringify(r)}`)
        appendJsonl(`${this.dir}/ledgers/threads.jsonl`, { msg, thread: r.lineId })
        this.ledgers.send({ t: await this.now(), msg, recipient: r.lineId, sender: parent, kind: 'brief', expect: deliver ? 'result' : 'exec' })
        return { lineId: r.lineId as string, requestId }
    }
    /* ------------------------------------------------------------ groups (v2 only) */
    async groupJoin(groupId: string, lineId: string): Promise<string> {
        const r = await this.hub('/__drill/api/group/join', { groupId, lineId })
        return r.chatLineId as string
    }
    /**
     * A user message into a group with mentions (line ids or 'all'), like the group timeline does.
     * reply=true: each mentioned session answers into the group ([reply] marker); see readMirror().
     * Logged in the send ledger once per mentioned line (expect exec).
     */
    async groupPost(groupId: string, msg: string, mentions: string[] | 'all', o: { reply?: boolean; members?: string[] } = {}) {
        const recipients = mentions === 'all' ? (o.members ?? []) : mentions
        for (const r of recipients) this.ledgers.send({ t: await this.now(), msg, recipient: r, sender: `group:${groupId}`, kind: 'message', expect: 'exec' })
        const text = `${msgMarker(msg)}${o.reply ? ' [reply]' : ''} group ${groupId}`
        const r = await this.hub('/__drill/api/group/post', { groupId, messageId: msg, text, mentions })
        if (r.ok === false) throw new Error(`group post refused: ${JSON.stringify(r)}`)
        return r as { queueIds: string[] }
    }
    /** A line writes into a group (MCP send to=group/<id>). */
    async groupSay(fromLine: string, groupId: string, text: string, requestId = this.rid('say')) {
        return this.hub('/__drill/api/group/say', { actor: await this.actorOf(fromLine), groupId, text, requestId })
    }
    /** Where group writes landed: { t, groupId, fromLineId, text, requestId }[] */
    readMirror() {
        return readJsonl<{ t: number; groupId: string; fromLineId: string; text: string; requestId: string }>(`${this.dir}/ledgers/mirror.jsonl`)
    }

    async pause(lineId: string, o: { force?: boolean; untilMs?: number } = {}) {
        const untilAt = o.untilMs ? (await this.now()) + o.untilMs : undefined
        const r = await this.hub('/__drill/api/pause', { actor: { kind: 'user' }, lineId, force: o.force, untilAt, requestId: this.rid('pause') })
        return r.holdId as string
    }
    async resume(holdId: string) {
        return this.hub('/__drill/api/resume', { actor: { kind: 'user' }, holdId, requestId: this.rid('resume') })
    }
    /** Kill points armed in this run; each must show up in ledgers/kills.jsonl (checked by run.ts). */
    readonly armed: string[] = []
    async killpoint(name: string, when: 'before_commit' | 'after_commit') {
        this.note(`arm killpoint ${name}:${when}`)
        this.armed.push(`${name}:${when}`)
        return this.hub('/__drill/killpoint', { name, when, once: true })
    }

    /* ------------------------------------------------------------ runner controls */
    setSession(sessionId: string, o: { online?: boolean; alive?: boolean; mode?: SessionMode }) {
        return this.runner('/__ctl/session', { sessionId, ...o })
    }
    /** Take a machine down or up: the runner stops answering, and the hub hears machine_state like it does from the socket. */
    async setMachine(machineId: string, online: boolean) {
        const r = await this.runner('/__ctl/machine', { machineId, online })
        await this.hub('/__drill/machine', { machineId, online }).catch((e) => {
            if (!(e instanceof HubDown)) throw e
        })
        return r
    }
    async reconnect(machineId: string) {
        await this.hub('/__drill/machine', { machineId, online: true }).catch((e) => {
            if (!(e instanceof HubDown)) throw e
        })
        return this.runner('/__ctl/reconnect', { machineId, now: await this.now().catch(() => undefined) })
    }
    holdOutbox(hold: boolean) {
        return this.runner('/__ctl/hold-outbox', { hold })
    }
    /** Hold the runner's answer to /inject (the ledger is still written and callbacks still flow). Returns how many were waiting. */
    holdInjectReturn(hold: boolean): Promise<{ waiting: number }> {
        return this.runner('/__ctl/hold-inject-return', { hold })
    }
    /** Injects carrying these message markers never get through: the RPC fails (503), the session stays online, nothing in the CLI ledger. */
    dropInject(msgs: string[]) {
        return this.runner('/__ctl/drop-inject', { msgs })
    }
    /** Injects carrying these message markers are accepted (200) but never written to the CLI ledger. */
    swallowInject(msgs: string[]) {
        return this.runner('/__ctl/swallow-inject', { msgs })
    }
    /** Ledger lookups for swallowed rounds with these markers fail (503) while the session stays online. */
    failQuery(msgs: string[]) {
        return this.runner('/__ctl/fail-query', { msgs })
    }
    /** Ready callbacks leave executedTools out ("don't know") while on. */
    omitExecutedTools(on: boolean) {
        return this.runner('/__ctl/omit-executed-tools', { on })
    }
    dropCallbacks(tagPrefix: string) {
        return this.runner('/__ctl/drop-callbacks', { tagPrefix })
    }
    /** Call any /api/v2 user route on the drill hub (no auth there). Returns the HTTP status and JSON body. */
    async api(method: string, path: string, body?: unknown): Promise<{ status: number; body: any }> {
        return this.hub('/__drill/api/raw', { method, path, body })
    }
    switchAccount(sessionId: string, graceful = true): Promise<{ newSessionId: string }> {
        return this.runner('/__ctl/switch', { sessionId, graceful })
    }
    humanTurn(sessionId: string) {
        return this.runner('/__ctl/human-turn', { sessionId })
    }
    flushOne() {
        return this.runner('/__ctl/flush-one')
    }
    flush() {
        return this.runner('/__ctl/flush')
    }
    /** Run fn, expect the hub to die at an armed killpoint, then restart it. */
    async expectDeath(what: string, fn: () => Promise<unknown>) {
        try {
            await fn()
        } catch (e) {
            if (!(e instanceof HubDown)) throw e
        }
        await this.waitHubDead().catch(() => {
            throw new Error(`killpoint for ${what} did not fire`)
        })
        this.assertKilledBy(what)
        this.note(`hub died at ${what}`)
        await this.restartHub()
    }
    /** The hub died: prove the armed hook killed it (not an unrelated crash). */
    private assertKilledBy(what: string) {
        const hook = what.split(/\s/)[0]!
        // Only a real hook label (name:before_commit|after_commit) is checked here. A free-text label
        // is still covered: run.ts requires every armed kill point to appear in the kill ledger.
        if (!/^[a-z_.]+:(before_commit|after_commit)$/.test(hook)) return
        if (!this.readKills().includes(hook)) throw new Error(`hub died during ${what}, but the kill ledger has no ${hook}: not killed by the hook`)
    }
    /**
     * Run steps in order until the hub dies at an armed killpoint, then restart it.
     * Works whether the hub does the work inline (v2 dispatches right after a post commits)
     * or on the next tick (refhub). Fails if no step kills it.
     */
    async dieDuring(what: string, ...steps: (() => Promise<unknown>)[]) {
        for (const step of steps) {
            try {
                await step()
            } catch (e) {
                if (!(e instanceof HubDown)) throw e
            }
            if (!this.hubAlive() || (await this.waitHubDead(500).then(() => true, () => false))) {
                this.assertKilledBy(what)
                this.note(`hub died at ${what}`)
                await this.restartHub()
                return
            }
        }
        throw new Error(`killpoint for ${what} did not fire`)
    }
    /** Hooks that actually killed the hub, from the hub's own fsynced kill ledger. */
    readKills(): string[] {
        return readJsonl<{ hook: string }>(`${this.dir}/ledgers/kills.jsonl`).map((k) => k.hook)
    }
    runnerState() {
        return this.runner('/__ctl/state')
    }
    hubState() {
        return this.hub('/__drill/state')
    }

    /**
     * Result ledger: written by the client from what sender sessions actually saw.
     * Reads the runner's observed feed (items injected into sessions) and keeps only results and notices.
     */
    async collectResults() {
        const obs = readJsonl<{ t: number; sessionId: string; lineId: string; item: RoundItem }>(`${this.dir}/ledgers/observed.jsonl`)
        const sends = this.ledgers.readSend()
        const threads = new Map(readJsonl<{ msg: string; thread: string }>(`${this.dir}/ledgers/threads.jsonl`).map((x) => [x.thread, x.msg]))
        for (const o of obs.slice(this.resultCursor)) {
            const mk = parseMarkers(o.item.text)
            // Hub-written notices (no drill markers): attribute by thread, classify by wording.
            if (o.item.kind === 'notice' && mk.m.length + mk.re.length + mk.timeout.length + mk.uncertain.length === 0) {
                const quoted = /\[m:([A-Za-z0-9_.-]+)\]/.exec(o.item.text)?.[1]
                const msg = quoted ?? (o.item.thread ? threads.get(o.item.thread) : undefined) ?? (threads.get(o.item.workLineId) as string | undefined)
                const t = o.item.text
                const kind: ResultKind | null = /not sure|uncertain/i.test(t) ? 'notice_uncertain' : /no answer|timed? ?out|deadline|overdue|late/i.test(t) ? 'notice_timeout' : /fail/i.test(t) ? 'notice_failed' : null
                if (msg && kind) {
                    const s = sends.find((x) => x.msg === msg)
                    this.ledgers.result({ t: o.t, msg, recipient: s?.recipient ?? '?', sender: o.lineId, kind, via: o.sessionId })
                }
                continue
            }
            const by = /\[by:([^\]]+)\]/.exec(o.item.text)?.[1]
            const push = (msg: string, kind: ResultKind) => {
                const s = sends.find((x) => x.msg === msg && (!by || x.recipient === by)) ?? sends.find((x) => x.msg === msg)
                this.ledgers.result({ t: o.t, msg, recipient: s?.recipient ?? by ?? '?', sender: o.lineId, kind, via: o.sessionId })
            }
            for (const m of mk.re) push(m, mk.late ? 'late_result' : 'result')
            for (const m of mk.timeout) push(m, 'notice_timeout')
            for (const m of mk.uncertain) push(m, 'notice_uncertain')
            for (const m of [...o.item.text.matchAll(/\[failed:([A-Za-z0-9_.-]+)\]/g)].map((x) => x[1]!)) push(m, 'notice_failed')
        }
        this.resultCursor = obs.length
    }

    async stop() {
        this.hubProc?.kill('SIGKILL')
        this.runnerProc?.kill('SIGKILL')
        if (!this.opts.keep && existsSync(this.dir)) rmSync(this.dir, { recursive: true, force: true })
    }
}
