/**
 * Instance switches, read once from the environment at boot. Default: all off.
 *   MATEMIND_INSTANCE=v2            name of this instance (page title, status pack, /api/v2/me)
 *   MATEMIND_SCHEDULES_PAUSED=1     no schedule fires (v1 and v2 schedules)
 *   MATEMIND_OUTBOUND_DISABLED=1    no web push, Telegram, alert webhook or other external message; the inbox still works
 *   MATEMIND_LINES_AUTOSPAWN_DISABLED=1  the line scheduler starts a session only when the user hands work over
 *                               (compose, itemAssign, scheduleRunNow); repair, revive and queued messages never spawn
 *   MATEMIND_TRIAL_FROZEN=1         trial freeze: no user, session or rule may resume a work line (refused 409 paused) and
 *                               itemAssign keeps the draft hold; resident lines (main, key, chat) still resume. Unset at cutover
 *   MATEMIND_TRIAL_FROZEN_EXCEPT=<employee id>[,…]  lines owned by these employees start sessions while the instance
 *                               stays frozen (at most 2 live clones each); everyone else stays frozen
 *   MATEMIND_PUBLIC_SHARES_DISABLED=1  /share/** needs a login JWT (?token=, cookie or header); otherwise 404. Logged-in pages still show reports
 *   MATEMIND_PAID_CALLS_DISABLED=1  no paid API call (memory extract, jev judge, embeddings), whatever the freeze says:
 *                               lifting the freeze must not turn paid calls on. The memory module wires no paid adapter.
 */
export interface InstanceFlags {
    instance: string
    schedulesPaused: boolean
    outboundDisabled: boolean
    linesAutospawnDisabled: boolean
    publicSharesDisabled: boolean
    trialFrozen: boolean
    trialFrozenExcept: string[]
    /** MATEMIND_PAID_CALLS_DISABLED. Optional: flags built by hand (tests, drills) leave it out = off. */
    paidCallsDisabled?: boolean
}

export function readInstanceFlags(env: Record<string, string | undefined> = process.env): InstanceFlags {
    return {
        instance: env.MATEMIND_INSTANCE?.trim() || 'main',
        schedulesPaused: env.MATEMIND_SCHEDULES_PAUSED === '1',
        outboundDisabled: env.MATEMIND_OUTBOUND_DISABLED === '1',
        linesAutospawnDisabled: env.MATEMIND_LINES_AUTOSPAWN_DISABLED === '1',
        publicSharesDisabled: env.MATEMIND_PUBLIC_SHARES_DISABLED === '1',
        trialFrozen: env.MATEMIND_TRIAL_FROZEN === '1',
        trialFrozenExcept: (env.MATEMIND_TRIAL_FROZEN_EXCEPT ?? '').split(',').map((s) => s.trim()).filter(Boolean),
        paidCallsDisabled: env.MATEMIND_PAID_CALLS_DISABLED === '1',
    }
}

/**
 * May this instance spend money on an API? Not while it is frozen for the trial, and not when it may neither start
 * sessions by itself nor send anything out: that pair is how an instance was frozen before MATEMIND_TRIAL_FROZEN.
 */
export function paidCallsFrozen(flags: InstanceFlags = readInstanceFlags()): boolean {
    // MATEMIND_PAID_CALLS_DISABLED is its own switch: the freeze can be lifted while money stays off.
    return !!flags.paidCallsDisabled || flags.trialFrozen || (flags.linesAutospawnDisabled && flags.outboundDisabled)
}

/**
 * Said to every session this instance starts while MATEMIND_PUBLIC_SHARES_DISABLED=1: rules from an employee's
 * memory or the user's global MEMORY.md that ask for a public link do not apply here, and are not changed one by one.
 */
export const NO_PUBLIC_SHARES_NOTE = '【实例说明】这个实例没有公开链接；凡是要求贴公开链接、验证链接能打开的规则，这里都不适用，报告在 Matemind 里直接看。'

/**
 * The same place once the links are public. A session keeps its old words when it is taken up again: without this it goes on
 * saying that there are no public links after the switch is off.
 */
export const PUBLIC_SHARES_NOTE = '【实例说明】这个实例的报告有公网链接，就是 report_create 返回的那个。前面的对话里要是说过这里发不出链接，以这条为准。'
