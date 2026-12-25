# 协议一：工作线的写入口和暂停

总览和决策记录在 [ARCHITECTURE.md](../ARCHITECTURE.md)。

## 1. 写入口的固定顺序

所有写入口（开线、投递、交付、更新、暂停、恢复）按同一个顺序：

1. 校验调用方：线作为调用方必须持有当前绑定；线已关闭时必须是最后一个持有者。
2. 查 line_commands：键是 namespace + 调用方（线写成 `line:<lineId>@<sessionId>`）+ operation + request_id。命中且参数摘要相同，就原样返回上次结果；参数不同，拒绝 idempotency_conflict（409）。
3. 状态转换（CAS：`WHERE status_version = ?`）。
4. 写事件；需要的副作用写 outbox。
5. 提交事务。
6. outbox 分发器执行副作用（RPC），失败按退避重试。

## 2. 暂停

- 暂停 = 插一行 line_pause_holds，生效范围是本线和所有后代。
- 在途的一轮默认跑完，交付照常接收；force=true 时 `abortRound(roundId, version)` 只停这一轮。
- 暂停期间：不占新轮次；规则对它不提醒；挂在它上面的定时记 skipped。
- 恢复：释放这一行；截止时间按所有暂停区间的并集顺延一次；until_at 到点由 tick 自动恢复。
- 暂停级联到整棵子树。暂停期间：
  - (a) 不发起新的 spawn。已登记但还没交给执行器的 op 保持 requested，恢复后再发，不多占尝试次数。
  - (b) 暂停前已交给 runner、暂停期间才回来的会话，不绑定，op 记为 stopped，会话归档；恢复后重新起。
  - (c) 不认领、不注入轮次。在途的一轮可以跑完，交付照常接收。
  - (d) 修复主线、revive、tick 重试都跳过暂停的线。
  - (e) 暂停中的线被关闭时，已绑定的会话归档。
  - 常驻线连续 5 次起会话失败，会自动加一条 reason='spawn_failed' 的暂停，并报一条 fault（AD-31）。

## 3. 试用冻结

- 收口：冻结检查放在 `requestSpawnInTx`，这是唯一新建 spawn op 的地方。冻结时只放行演练执行器和名单里的员工（`MATEMIND_TRIAL_FROZEN_EXCEPT`）。
- 判定：`scheduler.instanceFrozen()`。实例开关 `MATEMIND_TRIAL_FROZEN=1` 开着时直接冻结。没开时按主线暂停推断：至少一条其他活跃主线，并且计入的主线都带 trial 暂停；只带别的暂停（如测试员的 manual）的主线不计入。
- 冻结时：除 system 外，任何调用方都不能 resume 事项线（409 paused）；itemAssign 只换负责人，保留 draft 暂停；常驻线（main、key、chat）照常 resume。
- 切换时先去掉开关，再逐条释放 trial 暂停（演练 s20）。
