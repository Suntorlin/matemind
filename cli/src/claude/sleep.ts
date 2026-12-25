/**
 * Can this session be put to sleep? The hub asks before it ends the process of an idle session (v2 lines/sleep.ts).
 *
 * A session has work in the background when Claude says so (sub-agents, monitors, timers), or when a process that one of
 * its commands started still runs. Such a process is found below Claude, or, when it left its parent (nohup, &), by the
 * CLAUDE_CODE_SESSION_ID in its environment. A server below Claude that nobody is connected to is no work: it is closed
 * with the session, and its command is kept. A server that left its parent was meant to outlive the session (a site
 * behind a tunnel looks idle too): it is only named, never closed. When something cannot be read, it counts as work.
 */
import { execFile } from 'node:child_process';
import { readFile, readlink } from 'node:fs/promises';
import { killProcessTree } from '@/utils/process';
import { logger } from '@/ui/logger';

export interface Proc { pid: number; ppid: number; rssKb: number; ageSec: number; command: string }
/** One thing a command of the session left running: the process at the top, with what runs below it. */
export interface Leftover {
    pid: number
    command: string
    cwd: string | null
    ageSec: number
    rssMb: number
    /** Ports it listens on; empty = not a server. */
    ports: number[]
    /** Open connections to those ports. */
    connections: number
    /** It left the session's process tree (nohup, &). It goes on without the session. */
    detached: boolean
}
export interface SleepReport {
    busy: string[]
    leftovers: Leftover[]
    /** Memory that comes free: this process, Claude and what is below it. */
    rssMb: number
}
export type SleepAnswer = { ok: true; closed: Leftover[]; rssMb: number } | { ok: false; busy: string[] };

const SNAPSHOT = '/shell-snapshots/snapshot-';

/** `ps` prints the age as [[dd-]hh:]mm:ss. */
export function ageOf(etime: string): number {
    const [rest, days] = etime.includes('-') ? [etime.split('-')[1]!, Number(etime.split('-')[0])] : [etime, 0];
    return rest.split(':').reduce((sum, part) => sum * 60 + Number(part), 0) + days * 86_400;
}

export function parsePs(out: string): Proc[] {
    return out.split('\n').flatMap((line) => {
        const m = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(\S+)\s+(.*)$/.exec(line);
        return m ? [{ pid: Number(m[1]), ppid: Number(m[2]), rssKb: Number(m[3]), ageSec: ageOf(m[4]!), command: m[5]! }] : [];
    });
}

/** What Claude's Bash tool ran, without the shell it wraps around it. */
export function innerCommand(command: string): string {
    const m = /\beval (['"])([\s\S]*?)\1(?: < \/dev\/null)?(?: && pwd|\s*$)/.exec(command);
    return (m ? m[2]!.replace(/'\\''|'"'"'/g, "'") : command).trim();
}

/** The processes this session's commands left: [top process, all of them], one entry per command. */
export function leftoverTrees(procs: Proc[], self: number, tagged: Set<number>): { top: Proc; all: Proc[]; detached: boolean }[] {
    const children = new Map<number, Proc[]>(), byPid = new Map(procs.map((p) => [p.pid, p]));
    for (const p of procs) children.set(p.ppid, [...(children.get(p.ppid) ?? []), p]);
    const below = (pid: number): Proc[] => (children.get(pid) ?? []).flatMap((c) => [c, ...below(c.pid)]);
    const own = below(self), ownPids = new Set(own.map((p) => p.pid));
    // Below this CLI: only what the Bash tool started. Claude itself and its MCP servers belong to the session.
    const tops = own.filter((p) => p.command.includes(SNAPSHOT) && !byPid.get(p.ppid)?.command.includes(SNAPSHOT));
    // Left its parent: the topmost process that carries the id of this conversation.
    const away: Proc[] = [];
    for (const p of procs) {
        if (!tagged.has(p.pid) || ownPids.has(p.pid) || p.pid === self) continue;
        if (!tagged.has(p.ppid) || ownPids.has(p.ppid)) away.push(p);
    }
    return [...tops, ...away].map((top) => ({ top, all: [top, ...below(top.pid)], detached: away.includes(top) }));
}

/** A terminal somebody opened on the page is a shell right below this CLI. */
export function openTerminals(procs: Proc[], self: number): number {
    return procs.filter((p) => p.ppid === self && /^-?(?:\S*\/)?(?:zsh|bash|fish|sh)(?:\s+-[il]+)*$/.test(p.command.trim())).length;
}

function run(command: string, args: string[]): Promise<string | null> {
    return new Promise((resolve) => {
        execFile(command, args, { timeout: 10_000, maxBuffer: 64 * 1024 * 1024 }, (error, stdout) => {
            // lsof exits 1 when a pid has no socket: what it printed still counts.
            const code = (error as { code?: unknown } | null)?.code;
            resolve(error && !(command === 'lsof' && code === 1) ? null : stdout);
        });
    });
}

/** Pids whose environment names one of these conversations. Read and matched here; nothing of it leaves this function. */
async function taggedPids(pids: number[], ids: string[]): Promise<Set<number> | null> {
    const wanted = ids.map((id) => `CLAUDE_CODE_SESSION_ID=${id}`), out = new Set<number>();
    if (process.platform === 'linux') {
        await Promise.all(pids.map(async (pid) => {
            const env = await readFile(`/proc/${pid}/environ`, 'utf8').catch(() => '');
            if (wanted.some((w) => env.includes(w))) out.add(pid);
        }));
        return out;
    }
    const text = await run('ps', ['-axEww', '-o', 'pid=,command=']);
    if (text === null) return null;
    for (const line of text.split('\n')) if (wanted.some((w) => line.includes(w))) out.add(Number(line.trim().split(/\s+/)[0]));
    return out;
}

/** Ports and connections per pid; null = this machine does not tell. */
export function parseLsof(out: string): Map<number, { ports: Set<number>; to: number[] }> {
    const found = new Map<number, { ports: Set<number>; to: number[] }>();
    let pid = 0, name = '';
    for (const line of out.split('\n')) {
        if (line.startsWith('p')) pid = Number(line.slice(1));
        else if (line.startsWith('n')) name = line.slice(1);
        else if (line.startsWith('TST=')) {
            const port = Number(/:(\d+)(?:->|$)/.exec(name)?.[1]);
            const at = found.get(pid) ?? { ports: new Set<number>(), to: [] };
            found.set(pid, at);
            if (line === 'TST=LISTEN') at.ports.add(port);
            else if (line === 'TST=ESTABLISHED') at.to.push(port);
        }
    }
    return found;
}

async function cwdOf(pid: number): Promise<string | null> {
    if (process.platform === 'linux') return readlink(`/proc/${pid}/cwd`).catch(() => null);
    const out = await run('lsof', ['-a', '-p', String(pid), '-d', 'cwd', '-Fn']);
    return out?.split('\n').find((l) => l.startsWith('n'))?.slice(1) ?? null;
}

/** What this conversation has going, from the messages of Claude. One per CLI process. */
export class BackgroundWatch {
    private readonly ids = new Set<string>();
    private tasks: { type: string; what: string }[] = [];
    private crons = 0;
    private wakeAt: number | null = null;

    observe(message: unknown, now = Date.now()): void {
        const m = message as { type?: string; subtype?: string; session_id?: unknown; tasks?: unknown; parent_tool_use_id?: unknown; message?: { content?: unknown } } | null;
        if (!m || typeof m !== 'object') return;
        if (typeof m.session_id === 'string') this.ids.add(m.session_id);
        // A new Claude process of this conversation has none of the old one's tasks and timers.
        if (m.type === 'system' && m.subtype === 'init') return;
        if (m.type === 'system' && m.subtype === 'background_tasks_changed' && Array.isArray(m.tasks)) {
            this.tasks = m.tasks.map((t: { task_type?: unknown; description?: unknown }) => ({ type: String(t?.task_type ?? ''), what: String(t?.description ?? '') }));
        }
        if (m.type !== 'assistant' || !Array.isArray(m.message?.content)) return;
        for (const c of m.message.content as { type?: string; name?: string; input?: Record<string, unknown> }[]) {
            if (c?.type !== 'tool_use') continue;
            if (c.name === 'CronCreate') this.crons++;
            else if (c.name === 'CronDelete') this.crons = Math.max(0, this.crons - 1);
            else if (c.name === 'ScheduleWakeup') this.wakeAt = c.input?.stop === true ? null : now + Number(c.input?.delaySeconds ?? 3600) * 1000;
        }
    }

    conversations(): string[] { return [...this.ids]; }

    /** Without the commands (local_bash): their processes are looked at. */
    busy(now = Date.now()): string[] {
        return [
            ...this.tasks.filter((t) => t.type !== 'local_bash').map((t) => `后台任务：${t.what.slice(0, 80) || t.type}`),
            ...(this.crons ? [`${this.crons} 个会话内定时`] : []),
            ...(this.wakeAt && this.wakeAt + 60_000 > now ? ['约好了稍后自己醒来'] : []),
        ];
    }
}

export async function sleepReport(watch: BackgroundWatch, extra: string[] = []): Promise<SleepReport> {
    const busy = [...extra, ...watch.busy()];
    const ps = await run('ps', ['-axo', 'pid=,ppid=,rss=,etime=,command=', '-ww']);
    const procs = ps === null ? null : parsePs(ps);
    const tagged = procs && await taggedPids(procs.map((p) => p.pid), watch.conversations());
    if (!procs || !tagged) return { busy: [...busy, '看不到这台机器的进程'], leftovers: [], rssMb: 0 };
    if (openTerminals(procs, process.pid)) busy.push('页面上开着它的终端');
    const trees = leftoverTrees(procs, process.pid, tagged), pids = trees.flatMap((t) => t.all.map((p) => p.pid));
    const sockets = pids.length ? await run('lsof', ['-nP', '-a', '-p', pids.join(','), '-iTCP', '-FpnT']) : '';
    const net = sockets === null ? null : parseLsof(sockets);
    const leftovers: Leftover[] = [];
    for (const { top, all, detached } of trees) {
        const seen = all.flatMap((p) => { const n = net?.get(p.pid); return n ? [n] : []; });
        const ports = [...new Set(seen.flatMap((n) => [...n.ports]))];
        const left = {
            pid: top.pid, command: innerCommand(top.command), cwd: await cwdOf(all.at(-1)!.pid), ageSec: top.ageSec,
            rssMb: Math.round(all.reduce((sum, p) => sum + p.rssKb, 0) / 1024), ports, connections: seen.flatMap((n) => n.to).filter((port) => ports.includes(port)).length, detached,
        };
        leftovers.push(left);
        if (!ports.length) busy.push(`后台命令：${left.command.slice(0, 80)}`);
        else if (left.connections && !detached) busy.push(`有人连着的服务：端口 ${ports.join('、')}`);
    }
    const mine = new Set([process.pid]);
    for (let grew = true; grew;) { grew = false; for (const p of procs) if (!mine.has(p.pid) && mine.has(p.ppid)) { mine.add(p.pid); grew = true; } }
    return { busy, leftovers, rssMb: Math.round(procs.filter((p) => mine.has(p.pid)).reduce((sum, p) => sum + p.rssKb, 0) / 1024) };
}

/**
 * The last look, right before the hub ends the session: still nothing going on, then the idle servers are closed.
 * Returns what was closed, or why not.
 */
export async function goToSleep(watch: BackgroundWatch, extra: () => string[]): Promise<SleepAnswer> {
    const report = await sleepReport(watch, extra());
    if (report.busy.length || extra().length) return { ok: false, busy: report.busy.length ? report.busy : extra() };
    const closed = report.leftovers.filter((left) => !left.detached);
    for (const left of closed) {
        logger.debug(`[sleep] closing idle server ${left.pid} on ${left.ports.join(',')}`);
        await killProcessTree(left.pid, false);
    }
    return { ok: true, closed, rssMb: report.rssMb };
}
