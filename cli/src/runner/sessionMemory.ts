/**
 * Each session in a memory group of its own (a systemd scope), so one that fills its memory does not slow down the runner and
 * the other sessions.
 *
 * Only on Linux, and only when the unit of the runner sets MATEMIND_SESSION_MEMORY_MAX. The cap of all sessions together is in
 * matemind-sessions.slice, when the user has made one. The session is started as always and moved right after: when that fails it runs on
 * in the group of the runner, as before. There is no MemoryHigh: it slows a full group down without end, while at MemoryMax the
 * kernel ends the biggest process in it, and with OOMPolicy=continue the session itself goes on.
 */
import { execFile } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { logger } from '@/ui/logger';
import { collectProcessTree } from '@/utils/process';

const SLICE = 'matemind-sessions.slice';

/** The group of all sessions, from that of the runner: both are below the systemd of the same user. */
export function sessionsGroupBeside(runner: string): string | null {
    const user = /^(.*\/user@\d+\.service)\//.exec(runner)?.[1];
    return user ? `${user}/matemind.slice/${SLICE}` : null;
}

const UNITS = { K: 2 ** 10, M: 2 ** 20, G: 2 ** 30 } as const;

/** "16G" → bytes. Null: not set, or nothing a session could run in. */
export function memoryMaxOf(value: string | undefined): number | null {
    const m = /^(\d+)([KMG])$/.exec(value?.trim() ?? '');
    const bytes = m ? Number(m[1]) * UNITS[m[2] as keyof typeof UNITS] : 0;
    return bytes >= 2 ** 30 ? bytes : null;
}

export interface MemoryGroupHost {
    platform: string
    memoryMax: string | undefined
    /** Calls the systemd of this user. Rejects when it does not answer or refuses. */
    systemd: (method: string, signature: string, args: string[]) => Promise<void>
    /** The process and all below it. */
    tree: (pid: number) => number[]
    /** The memory group a process is in; null when it is gone. */
    groupOf: (pid: number) => Promise<string | null>
    wait: (ms: number) => Promise<void>
}

const host = (): MemoryGroupHost => ({
    platform: process.platform,
    memoryMax: process.env.MATEMIND_SESSION_MEMORY_MAX,
    systemd: (method, signature, args) => new Promise((resolve, reject) => {
        execFile('busctl', ['--user', '--timeout=5', 'call', 'org.freedesktop.systemd1', '/org/freedesktop/systemd1', 'org.freedesktop.systemd1.Manager', method, signature, ...args],
            { timeout: 6_000 }, (error, _out, stderr) => error ? reject(new Error(stderr.trim() || error.message)) : resolve());
    }),
    tree: collectProcessTree,
    groupOf: async (pid) => readFile(`/proc/${pid}/cgroup`, 'utf8').then((text) => text.trim().split('::')[1] ?? null, () => null),
    wait: (ms) => new Promise((resolve) => setTimeout(resolve, ms))
});

/** Returns the name of the group the session is in now; null when it stays where it was. Never throws. */
export async function giveOwnMemoryGroup(pid: number, h: MemoryGroupHost = host()): Promise<string | null> {
    if (h.platform !== 'linux' || !h.memoryMax) return null;
    const max = memoryMaxOf(h.memoryMax);
    if (max === null) {
        logger.debug(`[MEMORY GROUP] MATEMIND_SESSION_MEMORY_MAX=${h.memoryMax} is not a size like 16G, or below 1G: session ${pid} stays in the group of the runner`);
        return null;
    }
    const scope = `matemind-session-${pid}-${Date.now().toString(36)}.scope`;
    try {
        await h.systemd('StartTransientUnit', 'ssa(sv)a(sa(sv))', [scope, 'fail', '5',
            'PIDs', 'au', '1', String(pid),
            'Slice', 's', SLICE,
            'MemoryMax', 't', String(max),
            'OOMPolicy', 's', 'continue',
            'CollectMode', 's', 'inactive-or-failed',
            '0']);
        const inside = async (p: number) => (await h.groupOf(p))?.endsWith(`/${scope}`) ?? false;
        // systemd answers before the move is done.
        for (let i = 0; i < 40 && !(await inside(pid)); i++) await h.wait(50);
        if (!(await inside(pid))) throw new Error('the session was not moved');
        // What it started before the move was left behind; what it starts from now on is born in the new group.
        const left: number[] = [];
        for (const p of h.tree(pid)) if (await h.groupOf(p) !== null && !(await inside(p))) left.push(p);
        if (left.length) await h.systemd('AttachProcessesToUnit', 'ssau', [scope, '', String(left.length), ...left.map(String)]);
        logger.debug(`[MEMORY GROUP] session ${pid} is in ${scope}, at most ${h.memoryMax}`);
        return scope;
    } catch (error) {
        logger.debug(`[MEMORY GROUP] no group of its own for session ${pid}, it runs on in the group of the runner: ${error instanceof Error ? error.message : String(error)}`);
        return null;
    }
}
