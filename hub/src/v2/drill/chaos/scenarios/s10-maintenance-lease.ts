import type { Scenario } from '../lib/scenario'

/**
 * 10. Machine maintenance lease and run admission. Pending: the T0 maintenance lease is not
 * implemented in the hub; the lease only exists as the forbidden window in the
 * matemind-deploy script. When it lands, this scenario checks: while a lease is held no new
 * round or scheduled run starts on that machine (schedules record skipped), the lease expires
 * by itself, and the hub never restarts a runner it cannot reach.
 */
export const scenario: Scenario = {
    id: 10,
    title: '机器维护租约和运行准入（待实现：T0 维护租约未实现）',
    verifies: '租约和运行准入共用机器级状态；租约到期自动放行；定时在租约期内跳过并记 skipped',
    status: 'todo',
    owner: 'deploy',
}
