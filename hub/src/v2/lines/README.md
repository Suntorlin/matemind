# lines 上下文（工作线）

负责：开线、投递、轮次、交付、暂停、定时触发、线树。依据 `docs/v2/ARCHITECTURE.md`。

## 文件

| 文件 | 内容 |
|---|---|
| `scheduler.ts` | LineScheduler：唯一写线表的地方。open / post / deliver / update / tick / recover，以及 CLI 回调 onRoundAck / onReady / onSessionReplaced / onRunnerReconnect |
| `goOn.ts` | 用户对已经结束的事项说话（compose 用）：分身、任务、定时的一次都重开，在原来那件里接着说；开不回来的（没做成、session、任务的子任务）给同一位员工新开一件。返回实际收下这句话的 lineId |
| `quotaWait.ts` | 没有账号有额度时：这一轮算没做成，话退回队里，等到恢复时间再送一次。等到几点记在 line_queue.error（`quota:<毫秒>`） |
| `store.ts` | 线表的行读写，没有业务规则 |
| `usages.ts` | 分身、ask、tell、群聊、任务、定时都是线的不同用法 |
| `schedules.ts` | 定时：按（schedule, slot）占位，再用 request id `sched:<id>:<slot>` 开线 |
| `tools.ts` / `routes.ts` | MCP 工具和 HTTP 路由 |
| `runtime.ts` | 一个 kernel 一份运行时：scheduler、usages、在线状态跟踪 |
| `module.ts` | 装进 bootV2：注册工具、路由、outbox 处理器、两个 tick（lines、schedules） |
| `executors/v1Session.ts` | ExecutorPort 包 v1 sync engine |
| `executors/connectV1.ts` | hub 启动时调用：注册执行器、订阅轮次事件、群 @ 走 chat 线、会话上线时给它线、把线身份写进会话 metadata |
| `attachments.ts` | 附件上传和读取（文件存在 hub 上） |
| `render.ts` | 把一轮渲染成代理读的文字 |

## 接线

1. `bootV2` 之后：`connectLinesToV1(app.kernel, syncEngine)`。它注册 v1 执行器，订阅会话上下线、round-ack、ready、会话合并，接管群 @，绑定后把 `v2Line {lineId, bindingVersion}` 写进会话 metadata（CLI 用它填身份头），员工主会话上线时建或重绑主线，普通会话上线 30 秒后收养成 session 线。
2. MCP：默认的 `callerFromHeaders` 就够用，CLI 会带齐三个头。
3. kernel：本模块 provide `scheduler`（SchedulerPort + open/drain/isPaused）和默认 `liveness`；drill 后装，覆盖 liveness。
4. 演练默认和正式环境一样，写完立即派发；设 MATEMIND_DRILL_DISPATCH=tick 时只在 tick 里占位派发、跑 outbox。

## 写入口的顺序

事务开头查 line_commands → 校验调用方绑定（会话 + 版本）和权限 → 状态 CAS（status_version）→ 同事务写事件 → 提交后执行副作用。spawn、abort、archive 写进 outbox（`lines.*` 主题），提交后立即执行一次，失败按 1s/5s/30s/2m/10m 退避，tick 会排空到期的行。dispatch 和 send 在内存里做，崩溃后由 tick 和 recover 补。

## 做过的决定

| 决定 | 理由 |
|---|---|
| 轻量线（ask、tell、run_light）取父线的 depth，不加一层 | 深度 3 的子任务仍能问别的员工；ask 是消息，不是一层工作 |
| line_queue 没有发送者名字列；没有发送线时，标签并进正文 `[label] text` | 契约表没有这列；有发送线时从线的 title 和员工推出来 |
| 压缩、恢复换会话时，进行中的轮次跟着会话走，保留原绑定版本 | CLI 回 ready 时带的是注入时的版本 |
| 换号时：没开始的轮次、额度拒绝且没跑工具的轮次回到 pending；已开始的转 uncertain 并通知发送方 | 恢复决策表 |
| revive = 同一条线的新一次 spawn（attempt+1），用 revive_lease_until 单飞 | spawn_operations 统一管起会话 |
| 分身交回后，父线读完结果就自动验收并关闭；任务下的 subtask / review 等负责人 accept 或 rework | 上游决定验收 |
| send to=user / xiaoha 写一条 acceptance=n/a 的交付和一个收件箱项，不改线状态 | v2 收件箱是唯一的用户出口 |
| 群回复不自动镜像；代理用 send to=group/<id> 显式回 | 一轮只回一个目标 |
| 会话只是离线时，队列和已发的轮次原地等；重连后用原 roundId 重发；不自动起新会话（revive 只走 outbox line.revive） | 离线不等于死了，起第二个会话会两边干活 |
| 会话连续报「忙」35 分钟（falseBusyMs），却没有进行中的轮次，也没调用过工具：按空闲派活，不另起会话。line.revive 之后消息还在等，就补记一条 ok:false 的 heal | 压缩被额度拒绝后，CLI 可能一直报忙，主线就收不到消息 |
| uncertain 只来自监测的 queue.settle 兜底，或换号时旧会话账本说不清的已开始轮次 | 恢复决策表：能证明没收到就重发 |
| 通知带标记 [failed:x]/[uncertain:x]/[timeout:x]，引用原文时去掉 [m:x] | 人读句子，规则和演练读标记 |
| 分身交回后停在 delivered，等上游 accept / rework / close；闲置的由监测规则归档 | 和演练一致；上游决定验收 |
| 暂停级联到所有子线：暂停中的线不起会话、不注入。开线、revive、tick 重试都不起；已登记还没交给执行器的 op 等恢复再发；暂停前已交给 runner、暂停期间才回来的会话不绑定，直接停掉，恢复时重新起 | AD-17；s16 |
| 会话刷新群笔记不再支持 | 它依赖已删的群任务队列；v2 没有对应契约 |

## 已知缺口

- v1 runner 不报 operationId：`listAlive` 对 v1 会话返回空，hub 重启后的孤儿会话只能靠租约过期后的「迟到即停」处理。
- 附件只存在 hub 上：别的机器上的会话拿到的是 URL，不是文件本身。
- v1 的 group_tasks、review_loops、session_tasks、protocol_threads、scheduled_tasks 表 DDL 和部分 store 函数还在 `hub/src/store`（老迁移会 ALTER 它们）。
- 群里 @ 一个还没有线的会话（不是员工主线、也不是 v2 开的线）会被跳过。

## 实例开关和退避

- `MATEMIND_LINES_AUTOSPAWN_DISABLED=1`（kernel.flags.linesAutospawnDisabled）：调度器不自己起会话。主线、常驻线、revive、tick 重试、恢复补起都不起。只有三种情况起：用户开的线、线上有用户亲手交的待办（line_commands.actor_id = 'user'）、正在工作的线显式开的子线（分身、ask），以及 drill 执行器。
- 起会话失败退避：同一条线连续失败后，下次至少等 1 分钟、5 分钟，之后每次 10 分钟。只算立即失败的；租约超时放弃的已经等过一个租约，不计入。
- 常驻线（main、key）连续失败 5 次：加一条 reason=spawn_failed 的暂停，并 kernel.inbox.put 一条 fault；用户恢复后再试。非常驻线仍是失败 3 次判 failed 并通知上游。契约里 opening 不能转 blocked，所以用暂停表达「停下等人」。
- 带暂停的线（含试用期 reason=trial）：修复主线、revive、tick 重试、起会话都不动它；暂停期间回来的会话停掉不绑定。
