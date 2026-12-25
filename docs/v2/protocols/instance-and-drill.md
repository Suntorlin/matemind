# 协议四：实例开关和故障演练

总览和决策记录在 [ARCHITECTURE.md](../ARCHITECTURE.md)。

## 1. 实例开关（`hub/src/v2/kernel/flags.ts`，启动时读一次，默认全关）

| 开关 | 作用 |
|---|---|
| `MATEMIND_SCHEDULES_PAUSED=1` | 定时都不触发 |
| `MATEMIND_OUTBOUND_DISABLED=1` | 不发推送、Telegram、告警 webhook；收件箱照常 |
| `MATEMIND_LINES_AUTOSPAWN_DISABLED=1` | 调度器不自己起会话，只在用户交活时起 |
| `MATEMIND_PUBLIC_SHARES_DISABLED=1` | `/share/**` 要登录令牌，否则 404 |
| `MATEMIND_TRIAL_FROZEN=1` | 试用冻结，见协议一第 3 节 |

启动日志 `[Hub] Instance: …` 打出每个开关的状态。

## 2. 故障演练接口

- 代码位置：框架和场景在 `hub/src/v2/drill/chaos/`（hub 的 tsc 和测试覆盖得到），hub 侧适配在 `hub/src/v2/drill/`，入口 `bun run chaos`。
- 契约：`shared/src/v2/drill.ts`。`DRILL_HOOK_NAMES` 是 11 个事务内故障点；工作线在每个点调 `kernel.drillHook(name, phase)`，生产里是空函数。`SchedulerPort` 由工作线模块用 `wiring.provide('scheduler', …)` 提供。
- 组合根：`MATEMIND_DRILL=1` 时，`hub/src/index.ts` 用 `drill/clock.ts` 的 `createDrillClock()`，不起实时 ticker，并装载 drill 模块（最后装载，所以能拿到 `kernel.scheduler`，也能替换 `kernel.drillHook`、登记 `executors['drill']`）。
- 派发方式：演练和生产一样，写完立即派发。`MATEMIND_DRILL=1` 不影响派发方式。只有设 `MATEMIND_DRILL_DISPATCH=tick` 时，派发才改到 tick 里做。
- 演练客户端的写操作只走真实接口：
  - 线的操作（开线、投递、交付、暂停和恢复、关闭）：`POST /cli/v2/mcp/:tool`，请求体按 `shared/src/v2/mcp.ts` 的 `MCP_V2_TOOLS[tool].input`，请求头带 `x-matemind-line`、`x-matemind-session`、`x-matemind-binding-version`，鉴权用 CLI 令牌。
  - 用户的操作：`POST /api/v2/compose`、`POST /api/v2/lines/:lineId/update`，请求体按 `shared/src/v2/api.ts` 的 `V2_ROUTES`，鉴权用网页登录。
  - 换号没有公开接口：演练走 `/__drill` 调 `scheduler.onSessionReplaced`，真实流程由 runner 经 socket 触发。
- 执行器回调（`/__drill/executor/ack`、`ready`、`replaced`、`reconnect`）先处理回调本身，再等在途的发送，但最多等 500ms（`serve.ts` 的 `CALLBACK_DRAIN_CAP_MS`）。socket 层也不等别的发送。场景 21c 会压住一次 inject 的返回，不设上限的话，回执会跟着卡住。正常运行时几毫秒就等完，所以这个上限不改变结果。
