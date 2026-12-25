import { describe, expect, test } from 'bun:test'
import { HEAL_ESCALATE_PER_DAY, CORE_RULE_KEYS } from '@matemind/protocol/v2'
import { insertRule, loadRules, SEED_RULES } from './rules'
import { bootMonitor, count, line, MIN, pause, queueItem, round, T0 } from './fixtures.test-util'

const outbox = (db: import('bun:sqlite').Database, topic: string) => count(db, 'SELECT COUNT(*) AS n FROM outbox WHERE topic = ?', topic)

describe('rule table', () => {
    test('seeds the core rules and every seed row validates', async () => {
        const { db } = await bootMonitor()
        const keys = (db.query('SELECT key FROM monitor_rules').all() as { key: string }[]).map((r) => r.key)
        for (const k of CORE_RULE_KEYS) expect(keys).toContain(k)
        expect(keys).toHaveLength(SEED_RULES.length)
    })

    test('a user change to a seeded row survives the next boot', async () => {
        const { db, app } = await bootMonitor()
        db.query("UPDATE monitor_rules SET params = '{\"waitMs\":1}' WHERE key = 'patrol.queue_wait'").run()
        await app.kernel.db.query('SELECT 1').get()
        const { seedRules } = await import('./rules')
        seedRules(db, T0 + 1)
        expect(JSON.parse((db.query("SELECT params FROM monitor_rules WHERE key = 'patrol.queue_wait'").get() as { params: string }).params)).toEqual({ waitMs: 1 })
    })
})

describe('open-closed drill: a new rule is a config row, no code change', () => {
    test('insert a rule row that reuses a registered predicate; it fires on the next tick', async () => {
        const { app, db, clock } = await bootMonitor()
        line(db, 'P', { kind: 'clone' })
        round(db, 'r1', 'P', 'running', T0)
        // A "交付超时" style rule: same predicate as patrol.stuck, different threshold and outlet.
        insertRule(
            db,
            { key: 'patrol.drill_silent', kind: 'patrol', trigger: 'clock', everyMs: MIN, predicate: 'line_silent', params: { silentMs: 5 * MIN }, action: 'alert', heal: null, outlet: 'inbox', cooldownMs: 0, enabled: true, description: '演练' },
            T0,
        )
        await app.tick(clock.advance(4 * MIN))
        expect(count(db, "SELECT COUNT(*) AS n FROM inbox_items WHERE dedupe_key = 'rule:patrol.drill_silent:line:P'")).toBe(0)
        await app.tick(clock.advance(2 * MIN))
        expect(count(db, "SELECT COUNT(*) AS n FROM inbox_items WHERE dedupe_key = 'rule:patrol.drill_silent:line:P'")).toBe(1)
        expect(count(db, "SELECT hits AS n FROM monitor_rule_daily WHERE rule_key = 'patrol.drill_silent'")).toBe(1)
    })

    test('a threshold patch through the API takes effect without restart; disabling stops it', async () => {
        const { app, db, clock } = await bootMonitor()
        line(db, 'Q', { kind: 'clone' })
        queueItem(db, 'q1', 'Q', 'pending', T0)
        await app.tick(clock.advance(3 * MIN))
        expect(outbox(db, 'line.revive')).toBe(0)
        const patch = await app.router['handlers'].get('opsRulePatch')!({ params: { key: 'patrol.queue_wait' }, body: { params: { waitMs: 2 * MIN } }, query: undefined, raw: new Request('http://x') } as never)
        expect(patch).toEqual({ ok: true })
        await app.tick(clock.advance(MIN))
        expect(outbox(db, 'line.revive')).toBe(1)
        await app.router['handlers'].get('opsRulePatch')!({ params: { key: 'patrol.queue_wait' }, body: { enabled: false }, query: undefined, raw: new Request('http://x') } as never)
        await app.tick(clock.advance(60 * MIN))
        expect(outbox(db, 'line.revive')).toBe(1)
        const bad = await app.router['handlers'].get('opsRulePatch')!({ params: { key: 'nope.x' }, body: {}, query: undefined, raw: new Request('http://x') } as never)
        expect((bad as { code: string }).code).toBe('not_found')
    })

    test('a row with an invalid shape is ignored, not fatal', async () => {
        const { app, db, clock } = await bootMonitor()
        db.query("INSERT INTO monitor_rules (key, kind, trigger, every_ms, predicate, params, action, outlet, created_at, updated_at) VALUES ('Bad Key', 'patrol', 'clock', 1000, 'line_silent', '{}', 'alert', 'ops', 0, 0)").run()
        expect(loadRules(db).invalid).toContain('Bad Key')
        await app.tick(clock.advance(MIN))
    })
})

describe('core rules', () => {
    test('stuck: remind at 20 min, inbox at 35 min, nothing while paused', async () => {
        const { app, db, clock } = await bootMonitor()
        line(db, 'A', { kind: 'clone', employee: 'emp1' })
        round(db, 'ra', 'A', 'running', T0)
        line(db, 'B', { kind: 'clone' })
        round(db, 'rb', 'B', 'running', T0)
        pause(db, 'B', T0)
        await app.tick(clock.advance(21 * MIN))
        expect(outbox(db, 'line.remind')).toBe(1)
        await app.tick(clock.advance(15 * MIN))
        const items = db.query("SELECT employee_id, kind FROM inbox_items WHERE dedupe_key = 'rule:patrol.stuck:line:A'").all()
        expect(items).toEqual([{ employee_id: 'emp1', kind: 'fault' }])
        expect(count(db, "SELECT COUNT(*) AS n FROM line_events WHERE type = 'rule_hit' AND line_id = 'B'")).toBe(0)
        // cooldown: no second remind within the hour
        await app.tick(clock.advance(MIN))
        expect(outbox(db, 'line.remind')).toBe(1)
    })

    test('orphan line: closed parent → close heal via outbox, heal event logged', async () => {
        const { app, db, clock } = await bootMonitor()
        line(db, 'P', { kind: 'task', status: 'closed' })
        line(db, 'C', { kind: 'subtask', parent: 'P' })
        await app.tick(clock.advance(MIN))
        expect(outbox(db, 'line.close')).toBe(1)
        const heal = db.query("SELECT data FROM line_events WHERE type = 'heal'").get() as { data: string }
        expect(JSON.parse(heal.data)).toEqual({ ruleKey: 'patrol.orphan_line', action: 'close_line', target: 'line:C', ok: true })
        expect(count(db, "SELECT heals AS n FROM monitor_rule_daily WHERE rule_key = 'patrol.orphan_line'")).toBe(1)
    })

    test('the same problem is healed once; the next hit goes to the inbox once (chaos M2)', async () => {
        const { app, db, clock } = await bootMonitor()
        line(db, 'P', { kind: 'task', status: 'closed' })
        line(db, 'C', { kind: 'subtask', parent: 'P' })
        db.query("UPDATE monitor_rules SET cooldown_ms = 0, every_ms = 1000 WHERE key = 'patrol.orphan_line'").run()
        for (let i = 0; i < 8; i++) await app.tick(clock.advance(MIN))
        expect(outbox(db, 'line.close')).toBe(1)
        expect(count(db, "SELECT count AS n FROM inbox_items WHERE dedupe_key = 'rule:patrol.orphan_line:line:C'")).toBe(1)
    })

    test(`more than ${HEAL_ESCALATE_PER_DAY} different problems of one target in a day become an issue and stop the heals`, async () => {
        const { app, db, clock } = await bootMonitor()
        line(db, 'Q', { kind: 'clone' })
        db.query("UPDATE monitor_rules SET cooldown_ms = 0, every_ms = 1000, params = '{\"waitMs\":60000}' WHERE key = 'patrol.queue_wait'").run()
        for (let i = 0; i < 8; i++) {
            // Each round a new oldest message waits: a new episode of the same target.
            db.query("UPDATE line_queue SET status = 'completed' WHERE destination_line_id = 'Q'").run()
            queueItem(db, `q${i}`, 'Q', 'pending', clock.now())
            await app.tick(clock.advance(2 * MIN))
        }
        expect(outbox(db, 'line.revive')).toBe(HEAL_ESCALATE_PER_DAY)
        expect(count(db, "SELECT COUNT(*) AS n FROM issues WHERE source = 'rule:patrol.queue_wait:line:Q' AND status = 'open'")).toBe(1)
        expect(count(db, "SELECT escalations AS n FROM monitor_rule_daily WHERE rule_key = 'patrol.queue_wait'")).toBe(1)
    })

    test('queue backstop and lost delivery heal through outbox', async () => {
        const { app, db, clock } = await bootMonitor()
        line(db, 'U', { kind: 'main' })
        line(db, 'W', { kind: 'clone', parent: 'U' })
        queueItem(db, 'q-old', 'W', 'enqueued', T0)
        db.query("INSERT INTO deliveries (id, namespace, line_id, to_line_id, kind, text, created_at) VALUES ('d1', 'default', 'W', 'U', 'result', 'x', ?)").run(T0)
        await app.tick(clock.advance(2 * MIN))
        expect(outbox(db, 'delivery.resend')).toBe(1)
        expect(outbox(db, 'queue.settle')).toBe(0)
        await app.tick(clock.advance(72 * 60 * MIN))
        expect(outbox(db, 'queue.settle')).toBe(1)
    })

    test('flood: pause a sub line, only alert on a main line, ignore user events', async () => {
        const { app, db, clock } = await bootMonitor()
        line(db, 'M', { kind: 'main' })
        line(db, 'S', { kind: 'clone', parent: 'M' })
        const ev = (lineId: string, actor: string) =>
            app.kernel.events.append({ type: 'enqueued', lineId: lineId as never, data: { queueId: 'q', kind: 'message', from: null }, actor })
        for (let i = 0; i < 45; i++) ev('S', 'line:M')
        for (let i = 0; i < 45; i++) ev('M', 'line:S')
        for (let i = 0; i < 100; i++) ev('U', 'user')
        await app.tick(clock.advance(1000))
        expect(db.query("SELECT json_extract(payload, '$.lineId') AS l FROM outbox WHERE topic = 'line.pause'").all()).toEqual([{ l: 'S' }])
        expect(count(db, "SELECT COUNT(*) AS n FROM inbox_items WHERE dedupe_key = 'rule:watch.flood:line:M'")).toBe(1)
        expect(count(db, "SELECT COUNT(*) AS n FROM line_events WHERE type = 'rule_hit' AND line_id = 'U'")).toBe(0)
    })

    test('scheduled run watchdog', async () => {
        const { app, db, clock } = await bootMonitor()
        db.query("INSERT INTO schedules (id, namespace, name, cron, mode, prompt, created_at, updated_at) VALUES ('s1', 'default', '晨报', '0 8 * * *', 'isolated', 'p', 0, 0)").run()
        db.query("INSERT INTO schedule_runs (id, schedule_id, slot_at, status, created_at, updated_at) VALUES ('run1', 's1', ?, 'claimed', ?, ?)").run(T0, T0, T0)
        await app.tick(clock.advance(6 * MIN))
        const item = db.query("SELECT title FROM inbox_items WHERE dedupe_key = 'rule:watch.run_watchdog:run:run1'").get() as { title: string }
        expect(item.title).toContain('晨报')
    })
})

describe('ops read models', () => {
    test('overview counts lines, queue and rule hits', async () => {
        const { app, db, clock } = await bootMonitor()
        line(db, 'A', { kind: 'clone' })
        line(db, 'B', { kind: 'clone', status: 'blocked' })
        pause(db, 'B', T0)
        queueItem(db, 'q1', 'A', 'pending', T0)
        queueItem(db, 'q2', 'A', 'uncertain', T0)
        clock.advance(3 * MIN)
        const out = (await app.router['handlers'].get('opsOverview')!({} as never)) as import('@matemind/protocol/v2').V2Response<'opsOverview'>
        expect(out.lines).toEqual({ active: 2, paused: 1, blocked: 1, stuck: 0 })
        expect(out.queue).toEqual({ pending: 1, oldestPendingMs: 3 * MIN, uncertain: 1 })
        const rules = (await app.router['handlers'].get('opsRules')!({} as never)) as { items: { key: string; hits7d: number }[] }
        expect(rules.items.length).toBeGreaterThan(0)
    })
})

describe('guards on executor events (contract .7)', () => {
    test('all seeded rules load', async () => {
        const { db } = await bootMonitor()
        expect(loadRules(db).invalid).toEqual([])
    })

    test('quota → rebind heal; auth failed → one inbox item per account', async () => {
        const { app, db, clock } = await bootMonitor()
        line(db, 'A', { kind: 'clone' })
        app.kernel.events.append({ type: 'account_state', lineId: 'A' as never, data: { accountId: 'acc1', state: 'quota', resetsAt: null }, actor: 'system:executor' })
        app.kernel.events.append({ type: 'account_state', lineId: null, data: { accountId: 'acc2', state: 'auth_failed', resetsAt: null }, actor: 'system:executor' })
        app.kernel.events.append({ type: 'account_state', lineId: null, data: { accountId: 'acc2', state: 'auth_failed', resetsAt: null }, actor: 'system:executor' })
        await app.tick(clock.advance(1000))
        const ob = db.query("SELECT payload FROM outbox WHERE topic = 'account.rebind'").get() as { payload: string }
        expect(JSON.parse(ob.payload)).toMatchObject({ lineId: 'A', fromAccountId: 'acc1' })
        expect(count(db, "SELECT COUNT(*) AS n FROM inbox_items WHERE dedupe_key = 'rule:account_auth:account:acc2'")).toBe(1)
        // Nobody can sign in to an account nobody knows, and nothing would ever clear it.
        app.kernel.events.append({ type: 'account_state', lineId: null, data: { accountId: 'unknown', state: 'auth_failed', resetsAt: null }, actor: 'system:executor' })
        const ops = (await app.router['handlers'].get('opsOverview')!({} as never)) as import('@matemind/protocol/v2').V2Response<'opsOverview'>
        expect(ops.accounts.map((a) => `${a.id}:${a.state}`)).toEqual(['acc1:quota', 'acc2:auth_failed'])
    })

    test('danger command and approval wait go to the inbox; a safe command does not', async () => {
        const { app, db, clock } = await bootMonitor()
        const call = (command: string) => app.kernel.events.append({ type: 'tool_call', lineId: 'A' as never, data: { sessionId: 's', tool: 'Bash', command }, actor: 'line:A' })
        line(db, 'A', { kind: 'clone' })
        call('git status')
        call('cd x && git push origin main')
        app.kernel.events.append({ type: 'approval_wait', lineId: 'A' as never, data: { sessionId: 's', requestId: 'p1', tool: 'Bash' }, actor: 'line:A' })
        await app.tick(clock.advance(1000))
        const titles = (db.query("SELECT title FROM inbox_items ORDER BY title").all() as { title: string }[]).map((r) => r.title)
        expect(titles).toEqual(['会话在等你批准：Bash', '危险命令：推送代码（git push）'])
    })

    test('machine offline for 5 minutes alerts once per hour', async () => {
        const { app, db, clock } = await bootMonitor()
        app.kernel.events.append({ type: 'machine_state', lineId: null, data: { machineId: 'm1', online: true }, actor: 'system:socket' })
        app.kernel.events.append({ type: 'machine_state', lineId: null, data: { machineId: 'm1', online: false }, actor: 'system:socket' })
        await app.tick(clock.advance(4 * MIN))
        expect(count(db, "SELECT COUNT(*) AS n FROM inbox_items")).toBe(0)
        await app.tick(clock.advance(2 * MIN))
        expect(count(db, "SELECT count AS n FROM inbox_items WHERE dedupe_key = 'rule:watch.machine_offline:machine:m1'")).toBe(1)
        await app.tick(clock.advance(30 * MIN))
        expect(count(db, "SELECT count AS n FROM inbox_items WHERE dedupe_key = 'rule:watch.machine_offline:machine:m1'")).toBe(1)
        await app.tick(clock.advance(31 * MIN))
        expect(count(db, "SELECT count AS n FROM inbox_items WHERE dedupe_key = 'rule:watch.machine_offline:machine:m1'")).toBe(2)
    })
})

describe('plan §12 rows added without lines code (rows 4, 7, 13, 14, 17, 18)', () => {
    const inbox = (db: import('bun:sqlite').Database, key: string) => count(db, 'SELECT COUNT(*) AS n FROM inbox_items WHERE dedupe_key = ?', key)

    test('row 4: auth sweep alerts while the newest state is auth_failed, not after it recovers', async () => {
        const { app, db, clock } = await bootMonitor()
        db.query("UPDATE monitor_rules SET enabled = 0 WHERE key = 'guard.auth_failed'").run()
        app.kernel.events.append({ type: 'account_state', lineId: null, data: { accountId: 'a1', state: 'auth_failed', resetsAt: null }, actor: 'system:executor' })
        app.kernel.events.append({ type: 'account_state', lineId: null, data: { accountId: 'a2', state: 'auth_failed', resetsAt: null }, actor: 'system:executor' })
        app.kernel.events.append({ type: 'account_state', lineId: null, data: { accountId: 'a2', state: 'ok', resetsAt: null }, actor: 'system:executor' })
        await app.tick(clock.advance(1000))
        expect(inbox(db, 'rule:account_auth:account:a1')).toBe(1)
        expect(inbox(db, 'rule:account_auth:account:a2')).toBe(0)
    })

    test('row 7: run idle reminds; run done without delivery alerts', async () => {
        const { app, db, clock } = await bootMonitor()
        line(db, 'R1', { kind: 'run' })
        line(db, 'R2', { kind: 'run' })
        db.query("INSERT INTO schedules (id, namespace, name, cron, mode, prompt, created_at, updated_at) VALUES ('s1', 'default', '晨报', '0 8 * * *', 'isolated', 'p', 0, 0)").run()
        db.query("INSERT INTO schedule_runs (id, schedule_id, slot_at, line_id, status, created_at, updated_at) VALUES ('x1', 's1', 1, 'R1', 'started', ?, ?)").run(T0, T0)
        db.query("INSERT INTO schedule_runs (id, schedule_id, slot_at, line_id, status, created_at, updated_at) VALUES ('x2', 's1', 2, 'R2', 'done', ?, ?)").run(T0, T0)
        await app.tick(clock.advance(4 * MIN))
        expect(outbox(db, 'line.remind')).toBe(0)
        expect(inbox(db, 'rule:watch.run_no_result:run:x2')).toBe(0)
        await app.tick(clock.advance(17 * MIN))
        expect(db.query("SELECT json_extract(payload, '$.lineId') AS l FROM outbox WHERE topic = 'line.remind'").all()).toEqual([{ l: 'R1' }])
        expect(inbox(db, 'rule:watch.run_no_result:run:x2')).toBe(1)
    })

    test('row 13: a line past its deadline goes to the inbox once', async () => {
        const { app, db, clock } = await bootMonitor()
        line(db, 'T', { kind: 'task' })
        db.query("INSERT INTO line_specs (line_id, namespace, title, deadline_at) VALUES ('T', 'default', '出方案', ?)").run(T0 + 10 * MIN)
        await app.tick(clock.advance(9 * MIN))
        expect(inbox(db, 'rule:patrol.deliver_timeout:line:T')).toBe(0)
        await app.tick(clock.advance(2 * MIN))
        await app.tick(clock.advance(2 * MIN))
        expect(count(db, "SELECT count AS n FROM inbox_items WHERE dedupe_key = 'rule:patrol.deliver_timeout:line:T'")).toBe(1)
    })

    test('row 14: a delivered clone idle 24 h is closed; a fresh one is not', async () => {
        const { app, db, clock } = await bootMonitor()
        line(db, 'C1', { kind: 'clone', status: 'delivered' })
        clock.advance(23 * 60 * MIN)
        line(db, 'C2', { kind: 'clone', status: 'delivered', at: clock.now() })
        await app.tick(clock.advance(61 * MIN))
        expect(db.query("SELECT json_extract(payload, '$.lineId') AS l FROM outbox WHERE topic = 'line.close'").all()).toEqual([{ l: 'C1' }])
    })

    test('row 17: run line still open 30 min after done (6 h after failed) is closed', async () => {
        const { app, db, clock } = await bootMonitor()
        line(db, 'D', { kind: 'run' })
        line(db, 'F', { kind: 'run' })
        db.query("INSERT INTO schedules (id, namespace, name, cron, mode, prompt, created_at, updated_at) VALUES ('s1', 'default', 'n', '* * * * *', 'isolated', 'p', 0, 0)").run()
        db.query("INSERT INTO deliveries (id, namespace, line_id, kind, text, created_at) VALUES ('dd', 'default', 'D', 'result', 'x', ?)").run(T0)
        db.query("INSERT INTO schedule_runs (id, schedule_id, slot_at, line_id, status, created_at, updated_at) VALUES ('d', 's1', 1, 'D', 'done', ?, ?)").run(T0, T0)
        db.query("INSERT INTO schedule_runs (id, schedule_id, slot_at, line_id, status, created_at, updated_at) VALUES ('f', 's1', 2, 'F', 'failed', ?, ?)").run(T0, T0)
        await app.tick(clock.advance(31 * MIN))
        expect(db.query("SELECT json_extract(payload, '$.lineId') AS l FROM outbox WHERE topic = 'line.close'").all()).toEqual([{ l: 'D' }])
        await app.tick(clock.advance(6 * 60 * MIN))
        // No lines handler runs in this test, so D stays open and is retried after its cooldown; F joins.
        expect((db.query("SELECT DISTINCT json_extract(payload, '$.lineId') AS l FROM outbox WHERE topic = 'line.close' ORDER BY l").all() as { l: string }[]).map((r) => r.l)).toEqual(['D', 'F'])
    })

    test('row 18: an issue untouched 3 days is raised once; after 7 days it expires', async () => {
        const { app, db, clock } = await bootMonitor()
        db.query("INSERT INTO issues (id, namespace, text, status, created_at, updated_at) VALUES ('is1', 'default', 'vm 内存不足', 'open', ?, ?)").run(T0, T0)
        await app.tick(clock.advance(3 * 24 * 60 * MIN + MIN))
        expect(inbox(db, 'rule:patrol.issue_escalate:issue:is1')).toBe(1)
        expect(db.query("SELECT status FROM issues WHERE id = 'is1'").get()).toEqual({ status: 'open' })
        await app.tick(clock.advance(4 * 24 * 60 * MIN))
        expect(db.query("SELECT status FROM issues WHERE id = 'is1'").get()).toEqual({ status: 'expired' })
        const heal = db.query("SELECT data FROM line_events WHERE type = 'heal' AND json_extract(data, '$.ruleKey') = 'patrol.issue_expire'").get() as { data: string }
        expect(JSON.parse(heal.data).ok).toBe(true)
    })
})

describe('chaos M1: reminders do not pile up', () => {
    const MACHINE_DOWN = (app: import('../boot').V2App, m: string) => {
        app.kernel.events.append({ type: 'machine_state', lineId: null, data: { machineId: m, online: true }, actor: 'system:socket' })
        app.kernel.events.append({ type: 'machine_state', lineId: null, data: { machineId: m, online: false }, actor: 'system:socket' })
    }
    const bind = (db: import('bun:sqlite').Database, lineId: string, machine: string) =>
        db.query("INSERT INTO spawn_operations (id, line_id, attempt, machine_id, status, lease_until, created_at, updated_at) VALUES (?, ?, 1, ?, 'bound', 0, ?, ?)").run(`op-${lineId}`, lineId, machine, T0, T0)

    test('a silent line gets one remind and one stuck item over 73 hours; new progress starts a new episode', async () => {
        const { app, db, clock } = await bootMonitor()
        line(db, 'B', { kind: 'clone' })
        round(db, 'rb', 'B', 'running', T0)
        for (let i = 0; i < 73 * 6; i++) await app.tick(clock.advance(10 * MIN))
        expect(outbox(db, 'line.remind')).toBe(1)
        expect(count(db, "SELECT count AS n FROM inbox_items WHERE dedupe_key = 'rule:patrol.stuck:line:B'")).toBe(1)
        app.kernel.events.append({ type: 'user_message', lineId: 'B' as never, data: { messageId: 'm' }, actor: 'user' })
        for (let i = 0; i < 4; i++) await app.tick(clock.advance(10 * MIN))
        expect(outbox(db, 'line.remind')).toBe(2)
    })

    test('a line on an offline machine gets no remind and no stuck item; the machine alert covers it', async () => {
        const { app, db, clock } = await bootMonitor()
        line(db, 'C', { kind: 'main' })
        round(db, 'rc', 'C', 'running', T0)
        bind(db, 'C', 'm3')
        MACHINE_DOWN(app, 'm3')
        for (let i = 0; i < 73 * 6; i++) await app.tick(clock.advance(10 * MIN))
        expect(outbox(db, 'line.remind')).toBe(0)
        expect(count(db, "SELECT COUNT(*) AS n FROM inbox_items WHERE dedupe_key = 'rule:patrol.stuck:line:C'")).toBe(0)
        expect(count(db, "SELECT COUNT(*) AS n FROM inbox_items WHERE dedupe_key = 'rule:watch.machine_offline:machine:m3'")).toBe(1)
    })
})

describe('chaos re-test: M1 reminders that enqueue, M2 heal loop', () => {
    test('M1: the reminder\'s own enqueued/round_claimed events are not progress; 73 h → one remind', async () => {
        const { app, db, clock } = await bootMonitor()
        line(db, 'B', { kind: 'clone' })
        round(db, 'rb', 'B', 'running', T0)
        for (let i = 0; i < 73 * 6; i++) {
            await app.tick(clock.advance(10 * MIN))
            // What the lines handler does with each line.remind: a notice into B's queue.
            const n = outbox(db, 'line.remind')
            app.kernel.events.append({ type: 'enqueued', lineId: 'B' as never, data: { queueId: `q${i}`, kind: 'notice', from: null }, actor: 'rule:patrol.silent_remind', dedupeKey: `enq:${n}` })
        }
        expect(outbox(db, 'line.remind')).toBe(1)
    })

    test('M2: a heal that does not fix the problem runs once, then one inbox item, no more heals', async () => {
        const { app, db, clock } = await bootMonitor()
        line(db, 'Q', { kind: 'clone' })
        queueItem(db, 'q1', 'Q', 'pending', T0)
        for (let i = 0; i < 73 * 6; i++) await app.tick(clock.advance(10 * MIN))
        expect(outbox(db, 'line.revive')).toBe(1)
        expect(count(db, "SELECT count AS n FROM inbox_items WHERE dedupe_key = 'rule:patrol.queue_wait:line:Q'")).toBe(1)
        expect(count(db, "SELECT COUNT(*) AS n FROM line_events WHERE type = 'heal'")).toBe(1)
        // A new problem on the same line (a newer oldest message) is healed again.
        db.query("UPDATE line_queue SET status = 'completed' WHERE id = 'q1'").run()
        queueItem(db, 'q2', 'Q', 'pending', clock.now())
        for (let i = 0; i < 3; i++) await app.tick(clock.advance(10 * MIN))
        expect(outbox(db, 'line.revive')).toBe(2)
    })
})

describe('machine names', () => {
    test('offline alert and ops overview use the display name, then the host, then the id', async () => {
        const { app, db, clock } = await bootMonitor()
        db.exec('CREATE TABLE IF NOT EXISTS machines (id TEXT PRIMARY KEY, namespace TEXT, created_at INTEGER, updated_at INTEGER, metadata TEXT)')
        db.query("INSERT INTO machines (id, namespace, created_at, updated_at, metadata) VALUES ('c51e', 'default', 0, 0, ?)").run(JSON.stringify({ host: 'fs76.example', displayName: 'Mac mini (M4)' }))
        db.query("INSERT INTO machines (id, namespace, created_at, updated_at, metadata) VALUES ('vm1', 'default', 0, 0, ?)").run(JSON.stringify({ host: 'vm-2' }))
        for (const m of ['c51e', 'vm1', 'ghost']) {
            app.kernel.events.append({ type: 'machine_state', lineId: null, data: { machineId: m, online: true }, actor: 'system:socket' })
            app.kernel.events.append({ type: 'machine_state', lineId: null, data: { machineId: m, online: false }, actor: 'system:socket' })
        }
        await app.tick(clock.advance(6 * MIN))
        const titles = (db.query('SELECT title FROM inbox_items ORDER BY title').all() as { title: string }[]).map((r) => r.title)
        expect(titles).toEqual(['机器 Mac mini (M4) 已离线 6 分钟', '机器 ghost 已离线 6 分钟', '机器 vm-2 已离线 6 分钟'])
        const ops = (await app.router['handlers'].get('opsOverview')!({} as never)) as import('@matemind/protocol/v2').V2Response<'opsOverview'>
        expect(ops.machines.map((m) => m.name)).toEqual(['Mac mini (M4)', 'ghost', 'vm-2'])
    })

    test('a machine nobody saw is not online, and a name that is no machine is not one', async () => {
        const { app, db } = await bootMonitor()
        db.exec('CREATE TABLE IF NOT EXISTS machines (id TEXT PRIMARY KEY, namespace TEXT, created_at INTEGER, updated_at INTEGER, metadata TEXT)')
        db.query("INSERT INTO machines (id, namespace, created_at, updated_at, metadata) VALUES ('m1', 'default', 0, 0, ?)").run(JSON.stringify({ host: 'mini' }))
        line(db, 'A'); line(db, 'B')
        const bound = db.query("INSERT INTO spawn_operations (id, line_id, attempt, machine_id, status, lease_until, created_at, updated_at) VALUES (?, ?, 1, ?, 'bound', 0, 0, 0)")
        bound.run('s1', 'A', 'default'); bound.run('s2', 'B', 'm1')
        const ops = (await app.router['handlers'].get('opsOverview')!({} as never)) as import('@matemind/protocol/v2').V2Response<'opsOverview'>
        expect(ops.machines).toEqual([{ id: 'm1', name: 'mini', online: false, sessions: 1 }])
    })
})

describe('machine alerts from the v2 deploy', () => {
    const state = (app: import('../boot').V2App, machineId: string, online: boolean) =>
        app.kernel.events.append({ type: 'machine_state', lineId: null, data: { machineId, online }, actor: 'system:socket' })
    const status = (db: import('bun:sqlite').Database, key: string) => (db.query('SELECT status FROM inbox_items WHERE dedupe_key = ?').get(key) as { status: string } | null)?.status ?? null

    test('the offline alert closes itself when the machine is back (runner restart)', async () => {
        const { app, db, clock } = await bootMonitor()
        state(app, 'm1', true)
        state(app, 'm1', false)
        await app.tick(clock.advance(6 * MIN))
        expect(status(db, 'rule:watch.machine_offline:machine:m1')).toBe('open')
        state(app, 'm1', true)
        await app.tick(clock.advance(MIN))
        expect(status(db, 'rule:watch.machine_offline:machine:m1')).toBe('done')
    })

    test('a machine never seen online by this instance (a migrated row) is never alerted', async () => {
        const { app, db, clock } = await bootMonitor()
        state(app, 'mbp', false)
        await app.tick(clock.advance(6 * MIN))
        await app.tick(clock.advance(2 * 60 * MIN))
        expect(count(db, 'SELECT COUNT(*) AS n FROM inbox_items')).toBe(0)
    })

    test('a rule with params.autoResolve = false keeps its item open', async () => {
        const { app, db, clock } = await bootMonitor()
        db.query("UPDATE monitor_rules SET params = json_set(params, '$.autoResolve', json('false')) WHERE key = 'watch.machine_offline'").run()
        state(app, 'm1', true)
        state(app, 'm1', false)
        await app.tick(clock.advance(6 * MIN))
        state(app, 'm1', true)
        await app.tick(clock.advance(MIN))
        expect(status(db, 'rule:watch.machine_offline:machine:m1')).toBe('open')
    })
})

describe('auth alerts from the v2 deploy', () => {
    test('auth_failed and auth_sweep share one inbox item per account', async () => {
        const { app, db, clock } = await bootMonitor()
        app.kernel.events.append({ type: 'account_state', lineId: null, data: { accountId: 'a1', state: 'auth_failed', resetsAt: null }, actor: 'system:executor' })
        await app.tick(clock.advance(1000))
        await app.tick(clock.advance(6 * MIN))
        expect(db.query("SELECT dedupe_key, count FROM inbox_items").all()).toEqual([{ dedupe_key: 'rule:account_auth:account:a1', count: 2 }])
        // The account works again: the sweep closes the shared item.
        app.kernel.events.append({ type: 'account_state', lineId: null, data: { accountId: 'a1', state: 'ok', resetsAt: null }, actor: 'system:executor' })
        await app.tick(clock.advance(6 * MIN))
        expect(db.query('SELECT status FROM inbox_items').get()).toEqual({ status: 'done' })
    })

    test('no account id: the title says the session had no account, not "log in again"', async () => {
        const { app, db, clock } = await bootMonitor()
        app.kernel.events.append({ type: 'account_state', lineId: null, data: { accountId: 'unknown', state: 'auth_failed', resetsAt: null }, actor: 'system:executor' })
        await app.tick(clock.advance(1000))
        const title = (db.query('SELECT title FROM inbox_items').get() as { title: string }).title
        expect(title).toBe('会话没有可用账号（没选到账号就起了会话）')
        expect(title).not.toContain('重新登录')
    })

    test('a new seed param reaches an existing row; a value the user set stays', async () => {
        const { db } = await bootMonitor()
        db.query("UPDATE monitor_rules SET params = '{\"state\":\"auth_failed\",\"custom\":1}' WHERE key = 'guard.auth_sweep'").run()
        const { seedRules } = await import('./rules')
        seedRules(db, T0 + 1)
        const p = JSON.parse((db.query("SELECT params FROM monitor_rules WHERE key = 'guard.auth_sweep'").get() as { params: string }).params)
        expect(p).toEqual({ state: 'auth_failed', inboxGroup: 'account_auth', custom: 1 })
        db.query("UPDATE monitor_rules SET params = '{\"waitMs\":1}' WHERE key = 'patrol.queue_wait'").run()
        seedRules(db, T0 + 2)
        expect(JSON.parse((db.query("SELECT params FROM monitor_rules WHERE key = 'patrol.queue_wait'").get() as { params: string }).params)).toEqual({ waitMs: 1 })
    })
})

describe('auth sweep: unknown and stale accounts', () => {
    test('an unknown account is never swept; a newest state older than 24 h is not swept and its item closes', async () => {
        const { app, db, clock } = await bootMonitor()
        db.query("UPDATE monitor_rules SET enabled = 0 WHERE key = 'guard.auth_failed'").run()
        const state = (accountId: string) =>
            app.kernel.events.append({ type: 'account_state', lineId: null, data: { accountId, state: 'auth_failed', resetsAt: null }, actor: 'system:executor' })
        state('unknown')
        state('a1')
        await app.tick(clock.advance(6 * MIN))
        expect(count(db, "SELECT COUNT(*) AS n FROM inbox_items WHERE dedupe_key = 'rule:account_auth:account:unknown'")).toBe(0)
        expect(db.query("SELECT status FROM inbox_items WHERE dedupe_key = 'rule:account_auth:account:a1'").get()).toEqual({ status: 'open' })
        // A day later nothing new about a1: it is out of use, the sweep drops it and the item closes.
        await app.tick(clock.advance(24 * 60 * MIN))
        expect(db.query("SELECT status FROM inbox_items WHERE dedupe_key = 'rule:account_auth:account:a1'").get()).toEqual({ status: 'done' })
    })
})

describe('inbox items carry the employee and the line', () => {
    test('issue_escalate fills employeeId from the issue, lineId from a source that names a line', async () => {
        const { app, db, clock } = await bootMonitor()
        line(db, 'L1', { kind: 'clone', employee: 'emp-a' })
        const issue = (id: string, employee: string | null, source: string) =>
            db.query("INSERT INTO issues (id, namespace, employee_id, text, status, source, created_at, updated_at) VALUES (?, 'default', ?, ?, 'open', ?, ?, ?)").run(id, employee, `问题 ${id}`, source, T0, T0)
        issue('i-mig', 'emp-b', 'v1:employee_issues:abc')
        issue('i-log', 'emp-a', 'line:L1')
        issue('i-gone', 'emp-c', 'line:no-such-line')
        await app.tick(clock.advance(3 * 24 * 60 * MIN + MIN))
        const rows = db.query("SELECT dedupe_key, employee_id, line_id FROM inbox_items WHERE dedupe_key LIKE 'rule:patrol.issue_escalate:%' ORDER BY dedupe_key").all()
        expect(rows).toEqual([
            { dedupe_key: 'rule:patrol.issue_escalate:issue:i-gone', employee_id: 'emp-c', line_id: null },
            { dedupe_key: 'rule:patrol.issue_escalate:issue:i-log', employee_id: 'emp-a', line_id: 'L1' },
            { dedupe_key: 'rule:patrol.issue_escalate:issue:i-mig', employee_id: 'emp-b', line_id: null },
        ])
    })
})
