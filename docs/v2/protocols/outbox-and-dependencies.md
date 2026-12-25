# 协议三：事务发件箱和依赖规则

总览和决策记录在 [ARCHITECTURE.md](../ARCHITECTURE.md)。

## 1. 设计模式

| 模式 | 用在哪 | 带来什么 |
|---|---|---|
| 注册表 / 插件 | `LINE_KIND_REGISTRY`；`Registry<T>`（`hub/src/v2/kernel/registry.ts`）登记执行器、规则条件、自愈动作、outbox 处理器；记忆的层级表和分面表；`V2_ROUTES` 路由表；`MCP_V2_TOOLS` 工具表 | 加种类、加规则、加 agent、加分面，都是加一条登记，不改调用方 |
| 显式状态机 | 线、轮次、队列项、spawn、记忆、验收、收件箱，各有一张转换表（`*_STATE_MACHINE`） | 每个转换可枚举、可逐格单测；非法转换在一个地方拒绝 |
| 事件日志 + 投影 | line_events → 运行情况、每日体检、收件箱、规则命中 | 指标只从一张表算；加一个视图不动写入方 |
| 事务发件箱 + 幂等 | outbox 表；line_commands（request_id）；deliveries.source_ref；line_events.dedupe_key；spawn operationId；roundId | 状态变化和副作用不会一半成功；重试只生效一次 |
| 端口与适配器 | ExecutorPort、ClockPort、EventLogPort、OutboxPort、InboxPort、StatusPackPort、JudgePort、EmbeddingPort | 每个上下文能用假实现单测；演练能拨虚拟时钟 |
| 策略 | 合批策略（scope）、记忆排序和裁剪、恢复决策表、规则动作（remind / heal / pause / alert / escalate） | 换策略不改流程骨架 |

## 2. 事务发件箱

- 写：业务事务里调 `OutboxPort.enqueue(topic, payload)`。
- 读：每条派发路径（事务后立即派发、tick、工作线的 runOutboxRow 和 drainOutbox）都调 `kernel/outboxClaim.ts` 的 `claimOutboxRow`：一条 UPDATE 把 pending 改成 leased（lease_until = 现在 + 60 秒），改到了才执行，按 topic 找 `outboxHandlers` 里登记的处理器。租约到期的 leased 行放回 pending。租约必须比 spawn 操作的租约短，否则 spawn 会先过期重起，一条线起两个会话（演练 5c）。
- 主题清单和载荷类型在 `shared/src/v2/outbox.ts`（`OutboxMessage`），处理方见 `OUTBOX_TOPIC_OWNER`：

| 主题 | 谁发 | 谁处理 |
|---|---|---|
| line.remind、line.pause、line.close、line.revive、queue.settle、delivery.resend、account.rebind | 监测（规则的提醒、自愈和暂停动作） | 工作线 |
| inbox.answered | 收件箱（用户回答了一条决定，I3） | 工作线 |
| desk.say | 要你定（用户回答或撤回了报告里的问题） | 要你定（送进提问的那条线） |
| lines.spawn、lines.abort、lines.archive | 工作线自己（事务后 RPC） | 工作线 |
| memory.ingest | 工作线（交付写入后） | 记忆 |

这张表和 `OUTBOX_TOPIC_OWNER` 由契约测试对齐：表里少一个主题或多一个不存在的主题，测试就失败。

- 监测不直接写线的表，只发主题（AD-19）。
- 处理器必须对 outbox id 幂等。失败退避（1s、5s、30s、2m、10m），5 次后 dead，写一条 heal 失败事件。`OUTBOX_CRITICAL_TOPICS`（lines.spawn、lines.archive、inbox.answered）dead 后还进收件箱一条 fault（ruleKey=outbox.dead，target=outbox:<id>）；用户点「重放」（inboxAct replay）把这一行放回 pending、次数清零，重放成功后 fault 自动关闭。

## 3. 依赖规则

- `shared/src/v2` 不依赖任何 hub、cli、web 代码。
- hub 的上下文目录之间不互相 import 内部文件，只 import `hub/src/v2/kernel/` 的端口和 `@matemind/protocol/v2`。
- 组装只在 `hub/src/v2/boot.ts` 一处做。
