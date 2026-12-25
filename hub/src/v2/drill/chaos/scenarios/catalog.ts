/**
 * Catalog of the 20 drill scenarios (plan §1 + §14). A scenario file `sNN-*.ts` in this folder
 * exporting `scenario` overrides its catalog entry; ids without a file show up as todo.
 */
import type { Scenario } from '../lib/scenario'

const todo = (id: number, title: string, verifies: string, owner: Scenario['owner']): Scenario => ({ id, title, verifies, status: 'todo', owner })

export const CATALOG: Scenario[] = [
    todo(1, '投递途中重启 hub', '', 'lines'),
    todo(2, '换号时队列里还有消息', '', 'lines'),
    todo(3, '会话离线 8 小时', '', 'lines'),
    todo(4, '同 id 重连', '', 'lines'),
    todo(5, '分身交回', '', 'lines'),
    todo(6, 'ask 超时', '', 'lines'),
    todo(7, '暂停后恢复（含后代线）', '', 'lines'),
    todo(8, '额度耗尽后换号', '', 'lines'),
    todo(9, '机器维护：部署时重启 runner', '维护租约生效时不派新轮次；在途轮次跑完或按恢复表处理；hub 不可达时不重启 runner', 'deploy'),
    todo(10, '机器维护租约和运行准入', '租约和运行准入共用机器级状态；租约到期自动放行；定时在租约期内跳过并记 skipped', 'deploy'),
    todo(11, 'ready 重复或乱序', '上一轮的 ready 晚到，下一轮已经回显：下一轮不会被误标为完成', 'lines'),
    todo(12, 'CLI 产生副作用后崩溃，换到另一台机器', '不盲目重放；进 uncertain，并通知发送方', 'lines'),
    todo(13, 'spawn 成功，hub 在写绑定之前被 kill', '没有两个会话同时干活；旧会话被认领，或者被停掉（核心场景 5c 已覆盖同机部分）', 'lines'),
    todo(14, '响应丢了之后原样重试', '请求已成功但响应丢失，原样重试只执行一次（核心场景 1d 已覆盖 post，这里补 line_open、deliver、pause）', 'lines'),
    todo(15, '两个 tick 和一次 post 同时认领同一个会话', '任何时刻最多一个活动轮次', 'lines'),
    todo(16, '暂停撞上 spawn、inject 或 deliver', '暂停状态和业务结果一致；在途的交回不会被拒；until 到点自动恢复，截止只顺延一次', 'lines'),
    todo(17, '两个群的 @ 和一条私密 ask 同时排给一个会话', '不混批；镜像不会进错群', 'lines'),
    todo(18, '定时已占位，hub 随即崩溃', '这次运行能恢复，执行账本里确实有执行；不重复触发', 'events'),
    todo(19, '数据迁移演练', '旧库副本反复跑迁移：两次结果一致；校验报告全绿；中途 kill 后能从头再跑', 'migrate'),
    todo(21, 'inject 成功后、sent 落库前 hub 崩溃', '恢复后按 CLI 账本对账或用原 roundId 重发：CLI 只执行一次，轮次不永久卡在 claimed，同线下一条能占位', 'lines'),
    todo(20, '切换演练', '旧实例冻结 → 迁移 → 新实例接管员工主会话、定时、记忆；不丢记忆，定时不重不漏', 'migrate'),
]
