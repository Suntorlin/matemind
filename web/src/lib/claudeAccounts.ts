import { ClaudeAccountPoolSchema, type ClaudeAccountPool, type ClaudeRateLimitSnapshot } from '@matemind/protocol/schemas'
import { ApiError, parseErrorCode } from '@/api/client'

export const MAX_ACCOUNTS = 10

// Claude keys its keychain entry by the literal CLAUDE_CONFIG_DIR string, while the runner passes the symlink-resolved path
// (claude-accounts may be a symlink). `cd -P` makes the login land on the entry the runner will look up; if cd fails nothing runs.
export const loginCommand = (id: string) => `(cd -P "\${MATEMIND_HOME:-$HOME/.matemind}/claude-accounts/${id}" && CLAUDE_CONFIG_DIR="$PWD" claude auth login)`

/** The hub answers failures as {"error": "..."}: that text, not "HTTP 400 : {json}". */
export const hubSays = (error: unknown): Error =>
    new Error((error instanceof ApiError && error.body ? parseErrorCode(error.body) : undefined) ?? (error instanceof Error ? error.message : String(error)))

/** The accounts the user can save, or why not. */
export function checkedPool(pool: ClaudeAccountPool): ClaudeAccountPool {
    const r = ClaudeAccountPoolSchema.safeParse(pool)
    if (r.success) return r.data
    throw new Error(r.error.issues.map((i) => (i.path.at(-1) === 'email' ? '邮箱写得不对' : i.message)).join('，'))
}

export function addAccount(pool: ClaudeAccountPool, email: string): ClaudeAccountPool {
    const id = `account-${crypto.randomUUID().slice(0, 8)}`
    return { ...pool, initialAccount: pool.initialAccount || id, profiles: [...pool.profiles, { id, email: email.trim(), enabled: true, trustGroup: 'personal' }] }
}

/** Another account must be the first choice when this one goes or stops: the first one that is on. */
const keepDefault = (pool: ClaudeAccountPool): ClaudeAccountPool =>
    pool.profiles.some((p) => p.id === pool.initialAccount && p.enabled) ? pool : { ...pool, initialAccount: pool.profiles.find((p) => p.enabled)?.id ?? '' }

export const removeAccount = (pool: ClaudeAccountPool, id: string) => keepDefault({ ...pool, profiles: pool.profiles.filter((p) => p.id !== id) })
export const changeAccount = (pool: ClaudeAccountPool, id: string, patch: Partial<{ email: string; enabled: boolean }>) =>
    keepDefault({ ...pool, profiles: pool.profiles.map((p) => (p.id === id ? { ...p, ...patch } : p)) })

export function moveAccount(pool: ClaudeAccountPool, id: string, step: 1 | -1): ClaudeAccountPool {
    const list = [...pool.profiles], i = list.findIndex((p) => p.id === id), j = i + step
    if (i < 0 || j < 0 || j >= list.length) return pool
    ;[list[i], list[j]] = [list[j]!, list[i]!]
    return { ...pool, profiles: list }
}

export type QuotaLine = { key: string; label: string; short: string; /** 0–100. Undefined: not known, never a fake 0. */ used?: number; limited: boolean; resetsAt?: number; observedAt: number }
const KIND: Record<string, [string, string]> = {
    session: ['5 小时', '5 小时'], five_hour: ['5 小时', '5 小时'], weekly_all: ['一周，全部模型', '一周'], seven_day: ['一周，全部模型', '一周'],
    weekly_opus: ['一周，Opus', 'Opus'], seven_day_opus: ['一周，Opus', 'Opus'], weekly_sonnet: ['一周，Sonnet', 'Sonnet'], seven_day_sonnet: ['一周，Sonnet', 'Sonnet'], overage: ['超额', '超额'],
}

/** What was last seen of an account's limits. Seen while an employee worked on it, so it may be old. */
export function quotaLines(s: ClaudeRateLimitSnapshot | undefined): QuotaLine[] {
    if (s?.usageLimits?.length) {
        return s.usageLimits.map((l, i) => {
            const [label, short] = l.kind === 'weekly_scoped' && l.label ? [`一周，${l.label}`, l.label] : KIND[l.kind] ?? [l.label ?? '其他', l.label ?? '其他']
            return { key: `${l.kind}:${i}`, label, short, used: l.percent === undefined ? undefined : Math.round(l.percent), limited: l.percent !== undefined && l.percent >= 100, resetsAt: l.resetsAt, observedAt: l.observedAt }
        })
    }
    return (['five_hour', 'seven_day', 'seven_day_opus', 'seven_day_sonnet', 'overage'] as const).flatMap((k) => {
        const e = s?.[k]
        return e ? [{ key: k, label: KIND[k]![0], short: KIND[k]![1], used: e.utilization === undefined ? undefined : Math.round(e.utilization * 100), limited: e.status === 'rejected', resetsAt: e.resetsAt, observedAt: e.observedAt }] : []
    })
}
