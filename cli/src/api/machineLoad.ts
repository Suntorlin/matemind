import { execFile } from 'node:child_process'
import { readFile } from 'node:fs/promises'
import { cpus, loadavg, totalmem } from 'node:os'
import type { MachineLoad } from '@matemind/protocol/schemas'
import { sessionsGroupBeside } from '@/runner/sessionMemory'

function run(command: string, args: string[]): Promise<string> {
    return new Promise((resolve) => {
        execFile(command, args, { timeout: 3_000 }, (error, stdout) => resolve(error ? '' : stdout))
    })
}

/** os.freemem() leaves out the cache macOS gives back on demand, so it reads far lower than what is really free. */
async function memFreePct(): Promise<number | undefined> {
    if (process.platform === 'darwin') {
        const match = /free percentage:\s*(\d+)%/.exec(await run('memory_pressure', ['-Q']))
        return match ? Number(match[1]) : undefined
    }
    if (process.platform === 'linux') {
        const info = await readFile('/proc/meminfo', 'utf8').catch(() => '')
        const kb = (key: string) => Number(new RegExp(`^${key}:\\s+(\\d+)`, 'm').exec(info)?.[1])
        const pct = (kb('MemAvailable') / kb('MemTotal')) * 100
        return Number.isFinite(pct) ? Math.round(pct) : undefined
    }
    return undefined
}

/** The figures of a cgroup v2 folder, or undefined without a limit. Exported for the test. */
export function roomOf(files: { current: string; high: string; max: string; stat: string; pressure: string }): MachineLoad['room'] {
    const mb = (bytes: number) => Math.round(bytes / 2 ** 20)
    const limits = [files.high, files.max].map((v) => Number(v.trim())).filter((v) => Number.isFinite(v) && v > 0)
    const current = Number(files.current.trim())
    if (!limits.length || !Number.isFinite(current)) return undefined
    const cache = Number(/^inactive_file (\d+)/m.exec(files.stat)?.[1] ?? 0)
    const stall = Number(/^full avg10=\S+ avg60=(\S+)/m.exec(files.pressure)?.[1])
    return { usedMb: mb(Math.max(0, current - cache)), limitMb: mb(Math.min(...limits)), ...(Number.isFinite(stall) ? { stallPct: stall } : {}) }
}

/** Of the group of the runner and that of all sessions (runner/sessionMemory.ts), the one that is closer to its limit. */
export function tighterRoom(rooms: MachineLoad['room'][]): MachineLoad['room'] {
    const share = (r: NonNullable<MachineLoad['room']>) => r.usedMb / r.limitMb
    return rooms.reduce((a, b) => (!a || (b && share(b) > share(a)) ? b ?? a : a), undefined)
}

async function room(): Promise<MachineLoad['room']> {
    if (process.platform !== 'linux') return undefined
    const at = /^0::(\/.*)$/m.exec(await readFile('/proc/self/cgroup', 'utf8').catch(() => ''))?.[1]
    if (!at) return undefined
    const of = async (group: string) => {
        const read = (name: string) => readFile(`/sys/fs/cgroup${group}/memory.${name}`, 'utf8').catch(() => '')
        const [current, high, max, stat, pressure] = await Promise.all(['current', 'high', 'max', 'stat', 'pressure'].map(read))
        return current ? roomOf({ current, high: high!, max: max!, stat: stat!, pressure: pressure! }) : undefined
    }
    const sessions = sessionsGroupBeside(at)
    return tighterRoom(await Promise.all([of(at), ...(sessions ? [of(sessions)] : [])]))
}

async function battery(): Promise<MachineLoad['battery']> {
    if (process.platform !== 'darwin') return undefined
    const out = await run('pmset', ['-g', 'batt'])
    const pct = /(\d+)%/.exec(out)
    return pct ? { pct: Number(pct[1]), onBattery: out.includes("'Battery Power'") } : undefined
}

/** How busy this machine is now; sent with every heartbeat so the web can show where a new session fits. */
export async function readMachineLoad(): Promise<MachineLoad> {
    const [free, power, own] = await Promise.all([memFreePct(), battery(), room()])
    return {
        cores: cpus().length,
        memGb: Math.round(totalmem() / 2 ** 30),
        ...(free === undefined ? {} : { memFreePct: free }),
        ...(own ? { room: own } : {}),
        load1: Math.round(loadavg()[0] * 100) / 100,
        ...(power ? { battery: power } : {})
    }
}
