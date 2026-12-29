/**
 * monitor_rules rows <-> Rule objects, and the seed rows.
 *
 * Rules are configuration. A new rule is one row that names a registered predicate (and a
 * registered heal when action=heal); thresholds live in params. The engine reloads rules on
 * every tick, so a row insert or a params patch takes effect without a restart.
 */
import { STUCK_GROUP } from './stuck'
import type { Database } from 'bun:sqlite'
import { RuleSchema, type Rule } from '@matemind/protocol/v2'

type RuleRow = {
    key: string
    kind: string
    trigger: string
    on_events: string | null
    every_ms: number | null
    predicate: string
    params: string
    action: string
    heal: string | null
    outlet: string
    cooldown_ms: number
    enabled: number
    description: string
}

export function rowToRule(r: RuleRow): Rule | null {
    const raw = {
        key: r.key,
        kind: r.kind,
        trigger: r.trigger,
        predicate: r.predicate,
        params: JSON.parse(r.params || '{}'),
        action: r.action,
        heal: r.heal,
        outlet: r.outlet,
        cooldownMs: r.cooldown_ms,
        enabled: r.enabled === 1,
        description: r.description,
        ...(r.trigger === 'event' ? { onEvents: JSON.parse(r.on_events ?? '[]') } : { everyMs: r.every_ms }),
    }
    const parsed = RuleSchema.safeParse(raw)
    return parsed.success ? parsed.data : null
}

export function loadRules(db: Database): { rules: Rule[]; invalid: string[] } {
    const rows = db.query('SELECT * FROM monitor_rules ORDER BY key').all() as RuleRow[]
    const rules: Rule[] = []
    const invalid: string[] = []
    for (const row of rows) {
        const rule = rowToRule(row)
        if (rule) rules.push(rule)
        else invalid.push(row.key)
    }
    return { rules, invalid }
}

export function insertRule(db: Database, rule: Rule, now: number, mode: 'ignore' | 'replace' = 'ignore'): void {
    db.query(
        `INSERT OR ${mode === 'ignore' ? 'IGNORE' : 'REPLACE'} INTO monitor_rules
         (key, kind, trigger, on_events, every_ms, predicate, params, action, heal, outlet, cooldown_ms, enabled, description, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
        rule.key,
        rule.kind,
        rule.trigger,
        rule.trigger === 'event' ? JSON.stringify(rule.onEvents) : null,
        rule.trigger === 'clock' ? rule.everyMs : null,
        rule.predicate,
        JSON.stringify(rule.params ?? {}),
        rule.action,
        rule.heal ?? null,
        rule.outlet,
        rule.cooldownMs ?? 0,
        rule.enabled === false ? 0 : 1,
        rule.description ?? '',
        now,
        now,
    )
}

const MIN = 60_000
const HOUR = 60 * MIN

/**
 * Seed: the 8 core rules of the contract (CORE_RULE_KEYS) plus the extra ones
 * (danger command, queue wait, lost delivery, run watchdog, silent remind).
 * Thresholds are the v1 values (plan §12 table).
 */
export const SEED_RULES: Rule[] = [
    {
        key: 'guard.quota_refused', kind: 'guard', trigger: 'event', onEvents: ['account_state'], predicate: 'account_state',
        params: { state: 'quota' }, action: 'heal', heal: 'rebind_account', outlet: 'ops', cooldownMs: 2 * MIN, enabled: true,
        description: '额度拒绝：换号补发；换不了才进收件箱',
    },
    {
        key: 'guard.auth_failed', kind: 'guard', trigger: 'event', onEvents: ['account_state'], predicate: 'account_state',
        params: { state: 'auth_failed', inboxGroup: 'account_auth' }, action: 'alert', heal: null, outlet: 'inbox', cooldownMs: 6 * HOUR, enabled: true,
        description: '登录失效：要本人重新登录',
    },
    {
        key: 'guard.approval_wait', kind: 'guard', trigger: 'event', onEvents: ['approval_wait'], predicate: 'approval_wait',
        params: {}, action: 'alert', heal: null, outlet: 'inbox', cooldownMs: 0, enabled: true,
        description: '会话在等权限审批',
    },
    {
        key: 'guard.danger_command', kind: 'guard', trigger: 'event', onEvents: ['tool_call'], predicate: 'command_match',
        params: {
            patterns: [
                { pattern: '\\bgit\\s+push\\b', label: '推送代码（git push）' },
                { pattern: '\\b(npm|pnpm|bun|yarn)\\s+publish\\b', label: '发布包' },
                { pattern: '\\b(wrangler|vercel|fly|netlify)\\s+(deploy|publish)\\b', label: '部署' },
                { pattern: '\\bkubectl\\s+(apply|delete|rollout)\\b', label: '改线上集群' },
                { pattern: '\\brm\\s+-rf?\\s+\\/(?!tmp\\b)', label: '删除根目录下的文件' },
            ],
        },
        action: 'alert', heal: null, outlet: 'inbox', cooldownMs: 0, enabled: true,
        description: '危险命令：推送、发布、部署、改集群、删根目录',
    },
    {
        key: 'patrol.silent_remind', kind: 'patrol', trigger: 'clock', everyMs: 20_000, predicate: 'line_silent',
        params: { silentMs: 20 * MIN }, action: 'remind', heal: null, outlet: 'ops', cooldownMs: HOUR, enabled: true,
        description: '一轮 20 分钟没有进展：提醒一次',
    },
    {
        key: 'patrol.stuck', kind: 'patrol', trigger: 'clock', everyMs: 20_000, predicate: 'line_silent',
        params: { silentMs: 35 * MIN, inboxGroup: STUCK_GROUP }, action: 'alert', heal: null, outlet: 'inbox', cooldownMs: 6 * HOUR, enabled: true,
        description: '提醒后 15 分钟仍没进展：标成卡住并告诉你',
    },
    {
        key: 'patrol.queue_wait', kind: 'patrol', trigger: 'clock', everyMs: MIN, predicate: 'queue_wait',
        params: { waitMs: 10 * MIN, inboxGroup: STUCK_GROUP }, action: 'heal', heal: 'revive_line', outlet: 'ops', cooldownMs: 10 * MIN, enabled: true,
        description: '排队超过 10 分钟没注入：拉起目标会话',
    },
    {
        key: 'patrol.queue_backstop', kind: 'patrol', trigger: 'clock', everyMs: 10 * MIN, predicate: 'queue_backstop',
        params: { maxMs: 72 * HOUR }, action: 'heal', heal: 'settle_queue', outlet: 'ops', cooldownMs: HOUR, enabled: true,
        description: '已注入没收尾超过 72 小时：查询后标 uncertain',
    },
    {
        key: 'patrol.delivery_lost', kind: 'patrol', trigger: 'clock', everyMs: MIN, predicate: 'delivery_lost',
        params: { graceMs: MIN }, action: 'heal', heal: 'resend_delivery', outlet: 'ops', cooldownMs: 5 * MIN, enabled: true,
        description: '交回后 1 分钟上游没收到：重投',
    },
    {
        key: 'patrol.orphan_line', kind: 'patrol', trigger: 'clock', everyMs: 5 * MIN, predicate: 'orphan_line',
        params: {}, action: 'heal', heal: 'close_line', outlet: 'ops', cooldownMs: 30 * MIN, enabled: true,
        description: '上游已关、子线还开着：自动收尾',
    },
    {
        key: 'watch.machine_offline', kind: 'watch', trigger: 'clock', everyMs: MIN, predicate: 'machine_offline',
        params: { offlineMs: 5 * MIN }, action: 'alert', heal: null, outlet: 'inbox', cooldownMs: HOUR, enabled: true,
        description: '机器离线 5 分钟；1 小时后再提醒',
    },
    {
        key: 'watch.flood', kind: 'watch', trigger: 'event', onEvents: ['enqueued', 'line_opened'], predicate: 'flood',
        params: { windowMs: 5 * MIN, maxPerLine: 40, maxOpensPerRoot: 30, alertOnlyKinds: ['main', 'key'] },
        action: 'pause', heal: null, outlet: 'inbox', cooldownMs: 30 * MIN, enabled: true,
        description: '刷屏：单线 5 分钟超过 40 条，或同一发起者 5 分钟开线超过 30 条。你的消息不计；主会话只告警',
    },
    {
        key: 'watch.run_watchdog', kind: 'watch', trigger: 'clock', everyMs: 30_000, predicate: 'run_watchdog',
        params: { noStartMs: 5 * MIN, defaultMaxMinutes: 120 }, action: 'alert', heal: null, outlet: 'inbox', cooldownMs: HOUR, enabled: true,
        description: '定时运行 5 分钟没起来，或超过时长上限',
    },
    // Plan §12 rows that need no lines code and no judge (added after the core 13).
    {
        key: 'guard.auth_sweep', kind: 'guard', trigger: 'clock', everyMs: 5 * MIN, predicate: 'account_latest_state',
        params: { state: 'auth_failed', inboxGroup: 'account_auth' }, action: 'alert', heal: null, outlet: 'inbox', cooldownMs: 6 * HOUR, enabled: true,
        description: '方案第 4 行：每 5 分钟扫一次，账号最新状态仍是登录失效就提醒',
    },
    {
        key: 'watch.run_idle', kind: 'watch', trigger: 'clock', everyMs: 30_000, predicate: 'run_idle',
        params: { idleMs: 20 * MIN }, action: 'remind', heal: null, outlet: 'ops', cooldownMs: HOUR, enabled: true,
        description: '方案第 7 行：定时运行空闲 20 分钟，提醒一次',
    },
    {
        key: 'watch.run_no_result', kind: 'watch', trigger: 'clock', everyMs: MIN, predicate: 'run_no_result',
        params: { graceMs: 5 * MIN }, action: 'alert', heal: null, outlet: 'inbox', cooldownMs: 24 * HOUR, enabled: true,
        description: '方案第 7 行：定时运行结束 5 分钟后还没有交付',
    },
    {
        key: 'patrol.deliver_timeout', kind: 'patrol', trigger: 'clock', everyMs: MIN, predicate: 'deadline_passed',
        params: { graceMs: 0 }, action: 'alert', heal: null, outlet: 'inbox', cooldownMs: 24 * HOUR, enabled: true,
        description: '方案第 13 行：线过了截止时间还没交付',
    },
    {
        key: 'patrol.archive_idle_clone', kind: 'patrol', trigger: 'clock', everyMs: 5 * MIN, predicate: 'idle_delivered',
        params: { idleMs: 24 * HOUR, kinds: ['clone'] }, action: 'heal', heal: 'close_line', outlet: 'daily', cooldownMs: HOUR, enabled: true,
        description: '方案第 14 行：分身交付后闲置 24 小时，归档',
    },
    {
        key: 'patrol.archive_stale_run', kind: 'patrol', trigger: 'clock', everyMs: 5 * MIN, predicate: 'stale_run_line',
        params: { doneMs: 30 * MIN, quietMs: MIN, failedMs: 6 * HOUR }, action: 'heal', heal: 'close_line', outlet: 'daily', cooldownMs: HOUR, enabled: true,
        description: '方案第 17 行：定时运行完成 30 分钟、失败 6 小时后，关掉它的线',
    },
    {
        key: 'patrol.issue_escalate', kind: 'patrol', trigger: 'clock', everyMs: 5 * MIN, predicate: 'issue_age',
        params: { ageMs: 3 * 24 * HOUR }, action: 'alert', heal: null, outlet: 'inbox', cooldownMs: 7 * 24 * HOUR, enabled: true,
        description: '方案第 18 行：遗留问题 3 天没解决，提醒你一次',
    },
    {
        key: 'patrol.issue_expire', kind: 'patrol', trigger: 'clock', everyMs: 5 * MIN, predicate: 'issue_age',
        params: { ageMs: 7 * 24 * HOUR }, action: 'heal', heal: 'expire_issue', outlet: 'daily', cooldownMs: HOUR, enabled: true,
        description: '方案第 18 行：遗留问题 7 天没人再提，自动过期',
    },
]

/**
 * Insert missing seed rows. For rows already there, add the seed's params keys the row lacks (a new knob reaches
 * running instances) and never touch a value the row has: the user's thresholds stay.
 */
export function seedRules(db: Database, now: number): void {
    for (const r of SEED_RULES) {
        insertRule(db, r, now, 'ignore')
        const row = db.query('SELECT params FROM monitor_rules WHERE key = ?').get(r.key) as { params: string } | null
        if (!row) continue
        const have = JSON.parse(row.params || '{}') as Record<string, unknown>
        const merged = { ...(r.params ?? {}), ...have }
        if (Object.keys(merged).length !== Object.keys(have).length) {
            db.query('UPDATE monitor_rules SET params = ?, updated_at = ? WHERE key = ?').run(JSON.stringify(merged), now, r.key)
        }
    }
}
