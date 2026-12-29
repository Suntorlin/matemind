# 协议二：注入

总览和决策记录在 [ARCHITECTURE.md](../ARCHITECTURE.md)。

1. 入队：一个事务写 line_commands 和每个收件人一行 line_queue（pending）。
2. 占位：目标线有当前会话，并且会话空闲、会话和目标线都没有活动轮次、目标线的祖先链和每个队列项的 controlLineId 都没有暂停时（每次发送前再查一次），插 line_rounds（claimed），同 scope 的 pending 改 enqueued。
3. 发送：`inject(session, {roundId, attemptId, bindingVersion, items})`，成功后 sent。
4. CLI 账本：先落盘「已收到」再动手，保留 7 天（比 72 小时兜底长，过期不能当成「没执行」）。CLI 重启后，上一个进程留下的「已收到」直接执行；留下的「执行中」回 failed，不重跑。
5. 回执：`roundAck(running)` → running。
6. 完成：`ready({roundId, bindingVersion, outcome, turnMessageId})`，三者全匹配才更新。aborted 时：没开始（没收到 running 回执）或 executedTools 明确为 false，队列项回 pending；开始后执行情况为 true 或不知道，转 uncertain 并通知发送方。failed 通知发送方。failed 带 `quota: { resetsAt }` 表示没有账号有额度：队列项回 pending，到恢复时间（不知道就一小时后）用新的 roundId 再送，发送方收到一次说明（quotaWait.ts）。换得到账号时 CLI 不发 ready，同一轮接着算。
7. 超时：claimed 或 sent 的租约到期，用原 roundId 重发，最多 3 次；之后查 CLI 账本：received / running 补状态，done / failed 收尾，账本明确回答 unknown 且会话在线就转 uncertain 并通知发送方；查账本失败（runner 不可达）继续等。启动时 recover() 走同一条路（AD-36）。

一轮只合并同一条线、同一 scope、同一回复目标的消息。

## 轮次和队列项的联合转换

| 轮次 | 队列项 | 场景 |
|---|---|---|
| claimed → sent | enqueued 不变 | 注入发出 |
| claimed → running / completed | enqueued → running / completed | hub 写 sent 前崩溃，凭有效回执补转 |
| claimed → uncertain | enqueued → uncertain | 占位租约到期，账本说已收到或执行中，一直没有 ready |
| sent → running | enqueued → running | roundAck(running) |
| sent → completed | enqueued → completed | running 回执丢了，ready 直接到 |
| sent → uncertain | enqueued → uncertain | 重发 3 次无回执，查账本仍说不清 |
| running → completed / failed / uncertain | running → 同名状态 | ready 或超时 |
| 任一活动 → aborted | enqueued / running → pending | 强停；已执行过工具的转 uncertain |
| 任一活动 → aborted（停下） | enqueued / running → canceled | 用户按「停下」（lineUpdate stop）：不回 pending，不转 uncertain，不通知，任何路径都不再发 |
| — | pending → uncertain | 72 小时兜底（C2） |

同一事务里一起改，轮次 CAS 不成功就都不改。
