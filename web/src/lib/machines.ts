import type { Machine } from '@/types/api'

export function machineName(machine: Machine): string {
    return machine.metadata?.displayName || machine.metadata?.host || machine.id.slice(0, 8)
}

/** KEY=VALUE per line; blank lines and # comments are skipped. Returns the bad line on error. */
export function parseEnv(text: string): { env: Record<string, string> } | { badLine: string } {
    const env: Record<string, string> = {}
    for (const raw of text.split('\n')) {
        const line = raw.trim()
        if (!line || line.startsWith('#')) continue
        const eq = line.indexOf('=')
        const key = eq > 0 ? line.slice(0, eq).trim() : ''
        if (!/^[A-Z_][A-Z0-9_]*$/.test(key)) return { badLine: line }
        // As a shell reads it: quotes around the whole value are not part of it.
        env[key] = line.slice(eq + 1).trim().replace(/^(['"])(.*)\1$/, '$2')
    }
    return { env }
}

/** At or above this every core has work waiting. */
const BUSY = 100
/** 「负载 42%，内存剩 35%」: how busy it is now, from its last heartbeat. '' when the runner does not tell. On battery is said too: it may go. */
export function loadWords(machine: Machine): string {
    const l = machine.active ? machine.load : null
    if (!l) return ''
    const pct = Math.round((l.load1 / l.cores) * 100)
    return [`负载 ${pct}%${pct >= BUSY ? '，很忙' : ''}`, l.memFreePct === undefined ? '' : `内存剩 ${Math.round(l.memFreePct)}%`, l.battery?.onBattery ? `用着电池，剩 ${Math.round(l.battery.pct)}%` : ''].filter(Boolean).join('，')
}
