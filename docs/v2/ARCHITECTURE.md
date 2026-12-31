# Matemind 顶层架构

契约代码：`shared/src/v2/`。数据库：`hub/src/v2/db/schema.ts`。组装：`hub/src/v2/boot.ts`。

协议文档：
- [协议一：写入口和暂停](protocols/lines-write-and-pause.md)
- [协议二：注入](protocols/injection.md)
- [协议三：事务发件箱和依赖规则](protocols/outbox-and-dependencies.md)
- [协议四：新实例、实例开关和故障演练](protocols/instance-and-drill.md)

---

## 1. 一句话

Matemind 只管理上下文。左臂把用户的意图拆进会话（开线），底部的会话干活，右臂把结果收成交付、记忆和收件箱项。用户只看见两端：输入框和收件箱。

```
 用户 ── 输入框 ─┐                                         ┌─ 收件箱 ── 用户
                 │  左臂：拆                    右臂：收   │
                 ▼                                         │
         ┌─ 工作线（开线、投递、暂停）       交付 ──────────┤
         │        │                           记忆 ─────────┤（注意力闸门）
         │        ▼                           事件 → 规则 ──┘
         │   会话执行（执行器适配器） ───────────▲
         └──────── 底部：会话，一个上下文窗口 ───┘
            ▲                                    │
            └──── 记忆在开工时被注入（螺旋） ◀───┘
```

## 2. 限界上下文

按 V 模型分 5 个上下文。每个上下文有自己的表、自己的模块目录，只通过端口互相调用。

| 上下文 | 在 V 里的位置 | 负责什么 | 拥有的表 | hub 目录 |
|---|---|---|---|---|
| 工作线 | 左臂 + 底部入口 | 开线、投递、轮次、交付、暂停、定时触发、线树 | work_lines、line_specs、line_slots、line_members、line_bindings、line_pause_holds、line_commands、spawn_operations、line_rounds、line_queue、deliveries、outbox、schedules、schedule_runs | `hub/src/v2/lines/` |
| 会话执行 | 底部 | 起会话、注入一轮、查轮次、中止、归档；账号和机器 | v1 保留：sessions、messages、machines、accounts | `hub/src/v2/lines/executors/`（适配器），v1 `sync/`、`socket/` 作为底层 |
| 记忆与交付 | 右臂 | 写入流水线、坐标和分面、两张注册表、开工注入、混合检索、召回记账 | address_layers、facets、facet_values、domains、memory_entries、memory_entry_tags、memory_edges、memory_recalls、memory_fts、memory_jobs | `hub/src/v2/memory/` |
| 收件箱与监测 | 右臂顶端（闸门） | 事件流、规则表、自愈、收件箱、运行情况、每日体检、遗留问题 | line_events、line_event_daily、event_cursors、event_archives、monitor_rules、monitor_rule_daily、monitor_heal_counts、monitor_cooldowns、inbox_items、issues | `hub/src/v2/events/`、`hub/src/v2/monitor/`、`hub/src/v2/inbox/` |
| 身份与账号 | 两臂共用 | 员工、身份文件（SOUL/AGENTS）、报告、用户、账号池 | v1 保留：employees、reports、report_*、users、push_* | `hub/src/v2/identity/` |

上下文之间的依赖方向只有一条：

```
身份与账号 ◀── 工作线 ──▶ 会话执行（ExecutorPort）
                 │  ▲
     StatusPackPort│  │ 事件（只追加）
                 ▼  │
              记忆与交付 ──▶ 收件箱与监测（InboxPort、EventLogPort）
```

- 工作线只通过 `StatusPackPort` 向记忆要开工注入文本，不读记忆表。
- 所有上下文都写事件流（`EventLogPort.append`），只有收件箱与监测读事件流做投影。
- 任何上下文要提醒用户，只调 `InboxPort.put`，不直接写 inbox_items。

## 3. 七个核心抽象和不变式

### 3.1 线（Line）— `shared/src/v2/line.ts`

一条线是一个工作单元：分身、任务、ask、定时运行、员工主线都是线。线的种类在 `LINE_KIND_REGISTRY` 里登记行为（占不占会话、是不是轻量、是不是常驻、谁能开）。

| # | 不变式 | 谁保证 |
|---|---|---|
| L1 | 线的状态只按 `LINE_STATE_MACHINE` 转换；表里没有的格子一律拒绝（invalid_transition）。唯一的例外写在 `resolveLineTransition`：常驻线（main、key、chat）的 deliver 和 accept 是自转换，状态不变；常驻线已 closed 或 failed 时仍拒绝。closed 只有一条出边：用户的 reopen（回 running，只对 clone、task、run；failed 仍是终态） | `resolveLineTransition` + 单测逐格覆盖 |
| L2 | 暂停不是状态。暂停是 line_pause_holds 的一行，对本线和所有后代生效 | 调度器的 `isPaused`（查祖先链） |
| L3 | 线树深度不超过 3（root=0） | schema CHECK + 开线拒绝 depth_exceeded |
| L4 | 一个会话同一时刻只做一条活动线的家（uq_work_lines_home） | schema 唯一索引 |
| L5 | 一条线同一时刻只有一个活动绑定；所有写入口校验调用方的绑定版本 | uq_line_bindings_active + stale_binding |
| L6 | 常驻线（main、key、chat）不进 delivered，不自动关闭 | 注册表 resident |
| L7 | 有未关闭的子线时，线不自动关闭；级联关闭除外 | 调度器 close |
| L8 | subtask、review 只能由 task 线开 | 注册表 openableBy |
| L9 | 每条逻辑消息都属于一条线 | line_queue.work_line_id NOT NULL |
| L10 | 每条线都有 owner（负责的员工）：根线的 owner 是它的员工，没人选时归主管；子线继承根线的 owner（AD-35）。轻线（ask、tell、run_light）也一样：owner 是提问方根线的员工，被问的一方看 assignee_line_id | 工作线开线时解析 owner |
| L11 | 写入口先校验调用方，再查幂等：线作为调用方必须持有当前绑定；线已关闭时必须是最后一个持有者（最终交付仍能重放）。幂等键 = namespace + 调用方 + operation + request_id，并存参数摘要；同键不同参数拒绝（idempotency_conflict，409）。线作为调用方时写成 `line:<lineId>@<sessionId>`：换了会话，新会话拿不到旧结果 | scheduler.command() + review_p0.test.ts |

### 3.2 交付（Delivery）— `shared/src/v2/delivery.ts`

线把结果交回上游。上游是线时进上游的队列；上游是用户时进收件箱。

| # | 不变式 |
|---|---|
| D1 | 交付人的会话和绑定版本必须等于这条线当前的活动绑定 |
| D2 | source_ref 唯一：重试的交付返回第一次的结果 |
| D3 | to_line_id 为空，只在上游是 user / schedule / system 时允许；这时交付进收件箱 |
| D4 | ask 到期后的回答照常接收，标 late |
| D5 | 验收（acceptance）只从 pending 走一步，按 `ACCEPTANCE_STATE_MACHINE` |

### 3.3 记忆条目（MemoryEntry）— `shared/src/v2/memory.ts`、`coordinates.ts`

一条记忆是一句话一件事。坐标决定谁能看到（硬过滤），分面描述它是什么（软排序）。

| # | 不变式 |
|---|---|
| M1 | 匹配规则：记忆的每个坐标都要和线的同层坐标相等；记忆没写的层对所有值成立 |
| M2 | 每条记忆必有 maturity 分面（fact / experience / principle） |
| M3 | 改写不覆盖：新版本 version+1，旧版本 status=superseded、填 valid_to，挂 supersedes 边 |
| M4 | 同一条版本链只有一条 active |
| M5 | 每条记忆至少有一个出处（source_refs 或 origin=user_said / user_edit） |
| M6 | 开工注入合计不超过 60 条（INJECT_BUDGET）；被裁的部分写「还有 N 条可查」 |
| M7 | 坐标层和分面值只来自两张注册表；加一层、加一个值是插一行，不改代码 |
| M8 | 每次注入、检索、钩子召回都写一行 memory_recalls |

### 3.4 事件（Event）— `shared/src/v2/event.ts`

一条只追加的事件流。所有指标、规则、运行情况页、收件箱都是它的投影。

| # | 不变式 |
|---|---|
| E1 | 事件在业务状态变化的同一个事务里写入 |
| E2 | 事件只存指向原表的 id，data 不超过 512 字节（schema CHECK） |
| E3 | id 自增不复用（AUTOINCREMENT），归档后游标仍然有效 |
| E4 | dedupe_key 唯一：同一个事实只记一次（例如 `round_end:<messageId>`） |
| E5 | 投影只读事件，不回写事件 |

### 3.5 规则（Rule）— `shared/src/v2/rule.ts`

守卫（事件触发）和巡查（时钟触发）合成一张规则表。条件和自愈动作是代码里注册的名字，阈值在 params 里。

| # | 不变式 |
|---|---|
| R1 | 规则的条件函数只读不写 |
| R2 | 命中后，事务里只写事件和待办动作；自愈的 RPC 在事务提交后做，失败也写一条事件 |
| R3 | 同一规则、同一目标，默认只自愈一次；问题还在就进收件箱一次（fault），交给人处理，不再自动重试（AD-30，替代原来的「一天 5 次再升级」） |
| R4 | 冷却期内同一规则、同一目标不重复动作 |
| R5 | 线在暂停中时，规则对它不提醒 |
| R6 | 用户的消息不计入刷屏阈值；主会话只告警不暂停 |

### 3.6 收件箱项（InboxItem）— `shared/src/v2/inbox.ts`

注意力闸门。只有 4 类东西能进：要你定、交给你的交付、违反你说过的话、自愈修不了的故障。晨报、体检和「遗留问题 3 天没人再提」不进；事情过去的故障卡自动收掉（monitor/passed.ts）。

| # | 不变式 |
|---|---|
| I1 | 只有 `InboxPort.put` 能写收件箱 |
| I2 | 同一个 dedupe_key 在打开期间只加计数，不加新行 |
| I3 | decision 项被回答后，答案作为一条 user_decision 事件进事件流，再投给等待的线 |
| I4 | 状态只按 `INBOX_STATE_MACHINE` 转换 |

### 3.7 执行器适配器（ExecutorPort）— `shared/src/v2/executor.ts`

调度器只通过这个端口和会话打交道。每种 agent（claude、codex、gemini …）一个适配器，演练用假适配器。

| # | 不变式 |
|---|---|
| X1 | spawn 对 operationId 幂等 |
| X2 | inject 对 roundId 幂等：CLI 先落盘「已收到」再动手；同一个 roundId 再来只回执，不重做 |
| X3 | abortRound 只在 roundId 和绑定版本都匹配时生效；迟到的 abort 不误杀下一轮 |
| X4 | 会话不存在时抛 `ExecutorGoneError`，由调度器决定重绑 |

## 4. 设计模式

设计模式表、写入口顺序、注入、暂停、事务发件箱、依赖规则，见 [协议一](protocols/lines-write-and-pause.md)、[协议二](protocols/injection.md)、[协议三](protocols/outbox-and-dependencies.md)。

## 5. HTTP 和 SSE 契约

- 基础路径 `/api/v2`。全部路由在 `shared/src/v2/api.ts` 的 `V2_ROUTES` 表里，带 zod 的 query、body、response。
- hub 用 `V2Router`（`hub/src/v2/api/router.ts`）按表挂载；各上下文只注册自己拥有的路由名；没注册的返回 501。
- 错误一律是 `Refusal {ok:false, code, message, next?}`，code 到 HTTP 状态的映射在 `REFUSAL_HTTP`。
- SSE：`GET /api/v2/stream`，事件见 `SseV2EventSchema`。SSE 只发「哪里变了」的提示，网页收到后用 react-query 重新拉取。

一级导航：收件箱（首页）、事项、员工、我；展厅、定时、记忆、运行情况放进「我」。

## 6. MCP 工具

全部在 `shared/src/v2/mcp.ts` 的 `MCP_V2_TOOLS`：whoami、find、get、log、line_open、line_update、line_deliver、send、ask_user、memory_search、memory_write、schedule_create、schedule_update、report_share_revoke、report_asset_delete。写工具都带 request_id。CLI 调 `POST /api/v2/mcp/:tool`（`MCP_V2_HTTP_PATH`，CLI 用 requestHubJson）；演练和不带网页登录的客户端用 `POST /cli/v2/mcp/:tool`（`MCP_V2_CLI_PATH`，CLI 令牌）。两条路径进同一个 McpRouter。请求头带 `x-matemind-line`、`x-matemind-session`、`x-matemind-binding-version`。

v1 工具名（spawn、task_escalate、subtask_done、clone_end、memory_propose、log memory_add、task_* 等）在 v2 不存在。报告类工具（report_create、report_update 等）保留原签名，归身份与账号上下文。

## 7. 闭环检查表

每一项都能回答「谁触发、写到哪、谁收尾」。

| # | 闭环 | 起点 | 终点 | 兜底 |
|---|---|---|---|---|
| C1 | 意图 → 交付 | 输入框 compose 开线或投递 | 交付进上游队列或收件箱 | patrol.stuck、交付超时规则 |
| C2 | 消息 → 执行 | line_queue pending | 轮次 completed，队列项 completed | patrol.queue_backstop：72 小时兜底，转 uncertain 并通知 |
| C3 | 轮次 → 完成 | line_rounds claimed | ready 匹配后 completed | 25 秒重发 3 次 → 查账本 → uncertain |
| C4 | 起会话 → 绑定 | spawn_operations requested | bound；或 failed / abandoned / stopped（暂停期间回来的会话归档，恢复后用新 operationId 重起） | 租约到期 + runner 重连时 listAlive 对账 |
| C5 | 暂停 → 恢复 | line_pause_holds 插行 | released_at 写入 | until_at 自动恢复；运行情况页可手动恢复 |
| C6 | ask → 回答 | ask 线 running | 回答交付后 closed | 到期只通知（timeout_notified_at），迟到回答标 late |
| C7 | 子线 → 父线 | 父线开子线 | 子线交付、关闭 | patrol.orphan_line：父线关了子线还开着就收尾 |
| C8 | 交付 → 记忆 | 交付写入 | 记下这次用上了哪些记忆；start-memory.json 写了 deliveryLessons: true 才提炼出候选或生效条目 | 夜间整合：候选 30 天作废 |
| C9 | 记忆 → 下次开工 | 记忆生效 | 开工注入、检索、钩子召回，写召回记录 | 「该查没查」计数 |
| C10 | 事件 → 规则 → 出口 | line_events 写入 | 收件箱、运行情况、每日体检之一 | 同一目标自愈一次，再命中进收件箱一次（AD-30） |
| C11 | 收件箱 → 决定 | inbox decision | 回答写 user_decision，投回等待的线 | 规则提醒「等你」时长 |
| C12 | outbox → 副作用 | 事务里 enqueue | 处理器成功 done | 5 次失败 dead，写 heal 失败事件 |
| C13 | 定时 → 运行 | schedules 到点 claimed | schedule_runs done / failed / skipped | watch.run_no_start、run_timeout |
| C14 | 会话离线 → 恢复 | 会话断开 | 重绑（rebound 事件）或线 failed | runner 重连对账、revive 租约 |

## 8. 开闭演练清单

用这几个假想需求检查「扩展不改已有代码」。每一项都只加文件或加一行配置。

| # | 新需求 | 只需要做 | 不该改的 |
|---|---|---|---|
| O1 | 加一条监控规则「交付超时」 | 注册一个 predicate；monitor_rules 插一行 | 规则引擎、事件流 |
| O2 | 加一个分面值「主题:节日营销」 | facet_values 插一行 | 写入流水线、Jev 出题代码 |
| O3 | 加一种 agent（如 opencode）当执行器 | 写一个 ExecutorPort 适配器并登记 | 调度器 |
| O4 | 加一层地址「项目」 | address_layers 插一行（trial） | memory_entries 表、检索管道 |
| O5 | 加一种线 `review_loop` | LINE_KINDS 加一个值，注册表加一行，schema 迁移放宽 CHECK | 状态机、调度器流程 |
| O6 | 加一类收件箱项 | InboxItem 联合类型加一员，网页加一个渲染器 | InboxPort、闸门规则 |
| O7 | 加一个事件类型 | MatemindEvent 加一员；投影默认忽略 | 已有投影 |
| O8 | 加一个 API 路由 | V2_ROUTES 加一项，对应上下文注册处理器 | V2Router |
| O9 | 加一个自愈动作 | heals 注册表登记；规则行引用它 | 规则引擎 |
| O10 | 换嵌入模型 | 换 EmbeddingPort 适配器 | 检索管道 |

O5、O6、O7 会改联合类型。这是有意的：编译器会在 `assertNever` 处报出所有漏处理的地方，这就是穷尽检查的用途。

## 9. 实例开关和故障演练

见 [协议四](protocols/instance-and-drill.md)。

## 10. 决策记录

| 编号 | 决定 | 理由 |
|---|---|---|
| AD-01 | v2 代码放在 `*/src/v2/`；v1 代码在对应的 v2 模块接管后删除，不留兼容层 | 两套可以并行，删起来也清楚 |
| AD-02 | 保留 v1 的会话、消息、机器、socket、runner、报告、员工、用户、推送；它们是会话执行和身份上下文的底层 | 这些和线模型无关，重写不增加价值 |
| AD-03 | 不再使用 v1 的群任务队列、protocol_threads、复核循环、session_tasks、旧任务引擎、员工收件箱、memory_propose | 由工作线和交付统一代替 |
| AD-04 | key 线单独成一个 kind `key`，不用 `main` 加 slot 区分 | 行为由注册表读，kind 不同更清楚 |
| AD-05 | line_commands、line_rounds 没有 engine 列 | 只有一个引擎 |
| AD-06 | 用 outbox 表做事务发件箱 | 事务提交后才发 RPC，需要一处持久化，否则崩溃会丢副作用 |
| AD-07 | v2 表不对 v1 表（employees、reports、groups）建外键 | 上下文可以单独测试；迁移顺序不受约束 |
| AD-08 | work_lines 有 depth 列，CHECK ≤ 3 | 线树深度不超过 3，在库里兜底 |
| AD-09 | 刷屏规则用短窗口速率（单线 5 分钟 40 条；同 root 同发起者 5 分钟开线 30 条），用户消息不计 | 主会话只告警不暂停 |
| AD-10 | 记忆坐标存两处：memory_entries.coordinates（JSON，读用）和 memory_entry_tags（行，过滤用），写入时同事务写两处 | 过滤走索引，展示不用 join |
| AD-11 | memory_propose 和 log memory_add 合并为 memory_write；员工收件箱退役 | 一个入口，一条写入流水线 |
| AD-12 | 「事项」= 用户能看见的根线（upstream=user 或员工主线下的 task / clone） | 一级导航需要；不再有单独的事项表 |
| AD-13 | 从旧版搬数据时，会话历史只搬员工主会话的摘要；旧消息正文留在旧库只读 | 旧会话不再续写，只给只读链接 |
| AD-14 | 搬来的定时全部 enabled=0 | 同一个定时不能在新旧两边同时跑 |
| AD-15 | v2 迁移用自己的 v2_migrations 表，不用 PRAGMA user_version | v1 store 仍用 user_version，两套不冲突 |
| AD-16 | 遗留问题（issues）归收件箱与监测上下文 | 它是自愈之后仍未解决的出口（自愈次数按 AD-30） |
| AD-18 | v2 表名不能和 v1 Store 的表重名：v2 的标签表叫 memory_entry_tags（v1 有 memory_tags）；契约测试在 v1 Store 建好的库上跑 v2 迁移来兜底 | hub 启动先建 v1 Store，CREATE IF NOT EXISTS 会静默跳过同名表 |
| AD-19 | 监测的自愈和暂停只发 outbox 主题，由工作线执行；事件触发的规则在 monitor 的 tick 里用游标 monitor.guard 读新事件判断（ticker 1 秒），不加提交后订阅 | 线的表只有工作线写；游标方式在演练里用 tick 驱动，和虚拟时钟一致 |
| AD-20 | 规则种子由 monitor/module.ts 在 install 时 INSERT OR IGNORE 写入，共 20 条：CORE_RULE_KEYS 8 条、EXTRA_RULE_KEYS 5 条、PLAN_RULE_KEYS 7 条（patrol.issue_escalate 已停用，旧库里的行保留、不再读） | 规则是配置行；已有行不覆盖，网页改的阈值不会被重启冲掉 |
| AD-21 | 记忆模块可以只读 line_specs（coordinates、title、brief）给 statusPack 用；用游标 'memory' 只读 line_events，并写 event_cursors 里自己那一行；处理 user_message 时只读 line_queue（按 messageId 取正文）；为数「要你定」和七天内不重复提问，只读 inbox_items（写收件箱一律走 kernel.inbox.put）。除此之外不写别的上下文的表 | 开工注入要线的坐标；只读不破坏「每张表只有一个写入方」 |
| AD-22 | 演练验收口径：`hub/src/v2/drill/serve.ts` 用 bootV2({drill:true}) 加 V2Router、McpRouter、/__drill 起一个真实 v2 hub（不起 v1 的 Telegram、socket、鉴权），算故障演练的正式口径；它不覆盖 socket 和真实 CLI 轮次账本，这一段由部署后在新实例上跑一次真会话的冒烟测试补上 | 演练要可重复、可 kill -9；socket 和 CLI 依赖真机 |
| AD-23 | 轻量线（ask、tell、run_light）取父线的 depth，不加一层；深度 3 的线仍能发 ask | ask 不占会话，不让树变深；否则最深的线没法提问 |
| AD-24 | line_queue 没有发送者名字列；没有发送线时，把标签写进正文开头（[label] text） | 用户和系统消息没有发送线；不为显示加列 |
| AD-25 | 身份上下文为员工卡片只读线、记忆、遗留问题这几张表，不写 | 卡片是跨上下文的汇总视图；只读不破坏「每张表只有一个写入方」，同 AD-21 |
| AD-26 | v1 记忆转换只有一处：记忆模块的 `migrateLegacyMemory`（hub/src/v2/memory/legacy.ts）。迁移上下文只调用它、核对数量、出报告。已归档的普通记忆不搬；全部决定进 decision_records；其余进 memory_entries | 两边各写一套会重复导入、口径不一；转换要懂坐标、分面和注册表，这是记忆上下文的知识 |
| AD-27 | 已发布的迁移不再原地改；要改就加一条新的 | v2_migrations 只按 id 记，改内容不会重跑 |
| AD-29 | itemCreate 在 start=true 但没给 employeeId 时，仍加 draft 暂停、不起会话；交给员工时才释放 | 没有人接手的线，起了会话也没人做 |
| AD-30 | 自愈规则默认每个目标只做一次，第二次命中进收件箱一次，不再重试；「进展」只算线自己的动作 | 演练发现自愈会自己触发自己，形成死循环；修不好的问题重试也没用，交给人更快 |
| AD-31 | 常驻线（main、key）连续起会话失败 5 次：加一条 reason='spawn_failed' 的暂停，并报一条 fault 进收件箱；不转 blocked。退避 1 分钟、5 分钟，之后每次 10 分钟。非常驻线失败 3 次判 failed 并通知上游 | 契约里 opening 不能转 blocked；暂停机制现成，用户恢复后自动重试，不用改状态机 |
| AD-32 | MATEMIND_LINES_AUTOSPAWN_DISABLED 打开时，放行的入口：compose、itemAssign、scheduleRunNow，以及正在工作的线自己开的分身或 ask。不放行：repair、revive、系统写入的排队消息、普通恢复、草稿。恢复暂停时只有线上有待办才起会话 | 开关要挡的是调度器自己起会话；用户交办的活往下拆，不该被挡；目录另由 MATEMIND_ALLOWED_WORKDIRS 限定 |
| AD-33 | 时钟规则发出的告警，在问题消失后自动关闭（params.autoResolve，默认开）；事件规则的告警不自动关。机器离线只告警本实例 24 小时内见过它上线的机器 | 时钟规则能确认问题已消失，留着只会占用收件箱；迁移来的旧机器行不该反复告警 |
| AD-34 | 工作线给新会话写交接时，只读 inbox_items 取还没拍板的 decision，规则同 AD-21；line.revive 只在线没有会话或会话离线时起新会话，活会话只提醒；rebound 事件只记交接摘要（previousSessionId、turns、truncated、chars、sha256），全文是新会话的第一条消息 | 事件数据上限 512 字节，全文写进事件会让事务回滚；交接要有「还没拍板的事」，只读不破坏单一写入方 |
| AD-35 | 每件事项必须有负责的员工（owner），子线继承根线的 owner。没选员工的事归「主管」（position=supervisor）；小哈（position=overseer）只跟员工要总结、跟用户对话，不接活。职位存在 employee_roles（没有行就是 staff） | 没有负责人的事没人收尾 |
| AD-36 | 启动时先跑一次 `scheduler.recover()` 再接流量。recover 处理 claimed 轮次时，和 tick 走同一个函数：注入过的先查 CLI 账本，按账本补状态或收尾，账本里没有才用原 roundId 重发 | 直接重发会绕过账本检查，同一轮可能做两遍 |
| AD-37 | 删除员工 = employees.status 改成 retired，名字加「（已删除）」，行不删。未完的事由用户选：交给别人（带走问题和定时，暂停的仍暂停），或一起关掉（定时停用并记到主管名下）。之后关 main/key 线，撤下没人能处理的问题和故障，告诉在等他答复的线。报告、记忆、身份文件都保留。主管和小哈不能删。旧接口 DELETE /api/employees/:id 改为拒绝 | v1 的删除只删行：会话还在跑，主线、事项、定时没有主人，报告和记忆失去名字 |
| AD-38 | 工作线插件：一个插件给员工加一种做事方式，每位员工单独选配（表 employee_plugins，没有行就用插件的默认）。插件能做三件事：写开工说明、限制工具、提醒。hub 决定规则，随每一轮下发（meta.linePlugins，只有 hub 能设）；CLI 不认识具体插件，只照规则拦工具。加插件：在 hub/src/v2/plugins/ 写一个文件，登记进 PLUGINS。第一个插件 dispatch（只对话、分发、合并）管用户直接说话的每条线 | 每个事项的负责人都应该先对话、再分发；工作线做成插件机制，每人选配。只写进说明不管用，所以规则要在工具调用前强制。随轮下发，切换后下一句就生效，不用重开会话 |
| AD-17 | 「记一件事」= 开一条 task 线并立刻加一条 reason='draft' 的暂停；「交给员工」= 设员工并释放这条暂停 | 复用暂停机制，不加新状态；暂停期间调度器不起会话 |

## 11. 旧工具名 → 新工具名

迁移改写员工 AGENTS.md 和定时提示词时，按这张表替换；「删除」的写法要改成右栏的做法。

| 旧工具名 / 用法 | v2 | 说明 |
|---|---|---|
| employee_log、log(goal/done/decision/todo/note) | `log`（同样的 kind） | 运行日志 |
| log(issue_open / issue_close) | `log`（issue_open / issue_close） | 遗留问题，写 issues 表 |
| log(memory_add)、memory_propose | `memory_write` | 一个入口，走写入流水线（AD-11） |
| log(memory_drop) | 删除 | 代理不再归档记忆；用户在记忆页归档 |
| log(inbox_done) | 删除 | 员工收件箱退役 |
| spawn | `line_open` kind=clone | machine、directory 放进 placement |
| clone_end | `line_update` op=close | |
| task_escalate | `line_open` kind=task | |
| task_decision_answer | `send` kind=result（回 ask 的 thread） | 只有用户能定的事改用 `ask_user` |
| scheduled_run_done | `line_deliver` | 定时运行本身就是一条 run 线 |
| send | `send` | to 增加 line/<id>；group/<id> 仍可用 |
| ask_user | `ask_user` | 进收件箱 decision |
| find、get | `find`、`get` | kind 改为 line / employee / machine / report / schedule（task、group、session 合并为 line） |
| whoami | `whoami` | |
| report_create、report_update、report_add_asset、report_create_share、handoff_folders | 不变 | 身份与账号上下文沿用 v1 实现 |
| subtask_done、task_plan_submit、task_review_submit、task_integrated、review_loop_* | `line_deliver`（kind=result / plan / review / integrated） | |
| schedule_create、schedule_update | 不变 | 员工只管自己这条线名下的定时 |
| change_title、memory_search | `memory_search` 不变；change_title 删除 | 标题来自线的 title |

## 12. 数据位置和原始材料层

- hub 的库：`$MATEMIND_HOME/matemind.db`。从旧版搬数据用 `bun hub/scripts/v2-migrate.ts`，只认参数里给的路径，不自己猜。
- 原始材料层（第 1 层，只检索不注入）：reports（报告）、deliveries（交付）、decision_records（决定）、messages（对话原文，v1 表）。旧库里「其实是一次决定」的记忆，迁成 decision_records，legacy_ref 指回原记忆。
