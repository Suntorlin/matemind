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
        expect(JSON.parse((db.query("SELECT params FROM monitor_rules WHERE key = 'patrol.queue_wait'").get() as { params: string }).params)).toEqual({ waitMs: 1, inboxGroup: 'line_stuck' })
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
        const items = db.query("SELECT employee_id, kind FROM inbox_items WHERE dedupe_key = 'rule:line_stuck:line:A'").all()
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
        const item = db.query("SELECT title FROM inbox_items WHERE dedupe_key = 'rule:watch.run_watchdog:schedule:s1'").get() as { title: string }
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

    test('one card for a line and a kind of command: it counts, and lists them; each stays on record as an event', async () => {
        const { app, db, clock } = await bootMonitor()
        const call = (lineId: string, command: string) => app.kernel.events.append({ type: 'tool_call', lineId: lineId as never, data: { sessionId: 's', tool: 'Bash', command }, actor: `line:${lineId}` })
        line(db, 'A', { kind: 'clone' }); line(db, 'B', { kind: 'clone' })
        call('A', 'git push origin one'); call('A', 'git push origin two'); call('A', 'npm publish')
        call('B', 'git push -o header="bearer abcd1234"')
        await app.tick(clock.advance(1000))
        call('A', 'git push origin three')
        await app.tick(clock.advance(1000))
        const cards = db.query("SELECT line_id AS line, title, count, json_extract(payload, '$.detail') AS detail FROM inbox_items ORDER BY line_id, title").all() as { line: string; title: string; count: number; detail: string }[]
        expect(cards.map((c) => [c.line, c.title, c.count])).toEqual([['A', '危险命令：发布包', 1], ['A', '危险命令：推送代码（git push）', 3], ['B', '危险命令：推送代码（git push）', 1]])
        expect(cards[1]!.detail.split('\n').map((l) => l.replace(/^\S+ \S+ /, ''))).toEqual(['git push origin three', 'git push origin two', 'git push origin one'])
        expect(cards[2]!.detail).not.toContain('abcd1234')
        expect(count(db, "SELECT COUNT(*) AS n FROM line_events WHERE type = 'rule_hit' AND json_extract(data, '$.ruleKey') = 'guard.danger_command'")).toBe(5)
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

    test('a run that handed in is not asked why it stands still; its line is put away, unless it works or the user went on in it', async () => {
        const { app, db, clock } = await bootMonitor()
        db.query("INSERT INTO schedules (id, namespace, name, cron, mode, prompt, created_at, updated_at) VALUES ('s1', 'default', '晨报', '0 8 * * *', 'isolated', 'p', 0, 0)").run()
        const add = (n: number, id: string, status: string) => { line(db, id, { kind: 'run', status: 'delivered' }); db.query("INSERT INTO schedule_runs (id, schedule_id, slot_at, line_id, status, created_at, updated_at) VALUES (?, 's1', ?, ?, ?, ?, ?)").run(`x${n}`, n, id, status, T0, T0) }
        add(1, 'A', 'started'); add(2, 'Over', 'done'); add(3, 'Works', 'done'); add(4, 'Talks', 'done')
        round(db, 'r', 'Works', 'running', T0)
        queueItem(db, 'q', 'Talks', 'completed', T0)
        for (let i = 0; i < 5; i++) await app.tick(clock.advance(20 * MIN))
        expect(db.query("SELECT json_extract(payload, '$.lineId') AS l FROM outbox WHERE topic = 'line.remind' AND payload LIKE '%晨报%'").all()).toEqual([])
        expect(db.query("SELECT DISTINCT json_extract(payload, '$.lineId') AS l FROM outbox WHERE topic = 'line.close'").all()).toEqual([{ l: 'Over' }])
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
        expect(count(db, "SELECT count AS n FROM inbox_items WHERE dedupe_key = 'rule:line_stuck:line:B'")).toBe(1)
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
        expect(count(db, "SELECT COUNT(*) AS n FROM inbox_items WHERE dedupe_key = 'rule:line_stuck:line:C'")).toBe(0)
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
        expect(count(db, "SELECT count AS n FROM inbox_items WHERE dedupe_key = 'rule:line_stuck:line:Q'")).toBe(1)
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
        expect(JSON.parse((db.query("SELECT params FROM monitor_rules WHERE key = 'patrol.queue_wait'").get() as { params: string }).params)).toEqual({ waitMs: 1, inboxGroup: 'line_stuck' })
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

describe('inbox items carry the employee and the line (v2-web)', () => {
    test('the same issue told twice, also by two employees, has one card; one that has its own card keeps it', async () => {
        const { app, db, clock } = await bootMonitor()
        const issue = (id: string, employee: string, text: string, at: number) => db.query("INSERT INTO issues (id, namespace, employee_id, text, status, source, created_at, updated_at) VALUES (?, 'default', ?, ?, 'open', 'log', ?, ?)").run(id, employee, text, at, at)
        const cards = () => db.query("SELECT dedupe_key AS k, count FROM inbox_items WHERE status = 'open' AND dedupe_key LIKE 'rule:patrol.issue_escalate:%' ORDER BY k").all()
        issue('a', 'e1', '本机日历授权（example cli）已过期，需用户重跑 example login。', T0)
        issue('b', 'e2', '日历读不了：本机 example cli 授权过期，需 sam 跑 example login', T0 + 1)
        issue('c', 'e1', '首页菜单打开后偏到一边', T0 + 2)
        await app.tick(clock.advance(3 * 24 * 60 * MIN + MIN))
        expect(cards()).toEqual([{ k: 'rule:patrol.issue_escalate:issue:a', count: 2 }, { k: 'rule:patrol.issue_escalate:issue:c', count: 1 }])
        // From before cards were shared: it stays.
        app.kernel.inbox.put({ kind: 'fault', title: '遗留问题', lineId: null, employeeId: 'e2', dedupeKey: 'rule:patrol.issue_escalate:issue:b', payload: { ruleKey: 'patrol.issue_escalate', target: 'issue:b', detail: 'x' } })
        await app.tick(clock.advance(10 * MIN))
        await app.tick(clock.advance(10 * MIN))
        expect(cards()).toHaveLength(3)
        // The oldest is solved: its card goes.
        db.query("UPDATE issues SET status = 'closed' WHERE id IN ('a','b')").run()
        await app.tick(clock.advance(10 * MIN))
        expect(cards()).toEqual([{ k: 'rule:patrol.issue_escalate:issue:c', count: 1 }])
    })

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

describe('one stuck line, one card, in words of a person', () => {
    const cards = (db: import('bun:sqlite').Database) => db.query("SELECT title, status, count, json_extract(payload, '$.detail') AS detail FROM inbox_items WHERE line_id = 'S' ORDER BY rowid").all() as { title: string; status: string; count: number; detail: string }[]
    const setup = async () => {
        const t = await bootMonitor()
        t.db.exec("CREATE TABLE IF NOT EXISTS employees (id TEXT PRIMARY KEY, name TEXT)")
        t.db.query("INSERT INTO employees (id, name) VALUES ('sn', '小文')").run()
        line(t.db, 'S', { kind: 'main', employee: 'sn' })
        const go = async (min: number) => { for (let i = 0; i < min; i++) await t.app.tick(t.clock.advance(MIN)) }
        const step = () => t.app.kernel.events.append({ type: 'tool_call', lineId: 'S' as never, data: { sessionId: 's', tool: 'Bash' } as never, actor: 'system:v1' })
        return { ...t, go, step }
    }

    test('a turn that hangs with words behind it: one card, its time goes on, and it closes by itself', async () => {
        const t = await setup()
        round(t.db, 'r', 'S', 'running', T0)
        queueItem(t.db, 'q', 'S', 'pending', T0)
        await t.go(60)
        expect(cards(t.db)).toHaveLength(1)
        expect(cards(t.db)[0]).toMatchObject({ title: '小文卡住 60 分钟了，1 条消息在等', status: 'open' })
        expect(cards(t.db)[0]!.detail).toContain('放开它')
        await t.go(330)
        expect(cards(t.db)).toHaveLength(1)
        expect(cards(t.db)[0]!.title).toBe('小文卡住 6 小时了，1 条消息在等')
        t.db.query("UPDATE line_rounds SET status = 'aborted'").run()
        t.db.query("UPDATE line_queue SET status = 'completed'").run()
        await t.go(2)
        expect(cards(t.db).map((c) => c.status)).toEqual(['done'])
        expect(JSON.stringify(cards(t.db))).not.toMatch(/line-|revive|注入|自愈|patrol/)
    })

    test('let go and hung again within the hour: a second card at once, not after the 6 hours', async () => {
        const t = await setup()
        round(t.db, 'r', 'S', 'running', T0)
        await t.go(40)
        t.db.query("UPDATE line_rounds SET status = 'aborted'").run()
        t.db.query("UPDATE inbox_items SET status = 'done' WHERE line_id = 'S'").run() // what 放开它 does
        await t.go(2)
        round(t.db, 'r2', 'S', 'running', t.clock.now())
        await t.go(40)
        expect(cards(t.db).map((c) => c.status)).toEqual(['done', 'open'])
    })

    test('words behind a turn that goes on are no problem: no card, no heal', async () => {
        const t = await setup()
        round(t.db, 'r', 'S', 'running', T0)
        queueItem(t.db, 'q', 'S', 'pending', T0)
        for (let i = 0; i < 12; i++) { await t.go(10); t.step() }
        expect(cards(t.db)).toEqual([])
        expect(outbox(t.db, 'line.revive')).toBe(0)
    })

    test('nobody takes the words up: woken once, then a card that says so', async () => {
        const t = await setup()
        queueItem(t.db, 'q', 'S', 'pending', T0)
        await t.go(25)
        expect(outbox(t.db, 'line.revive')).toBe(1)
        expect(cards(t.db).map((c) => c.title)).toEqual(['小文有 1 条消息等了 25 分钟，还没开始看'])
    })

    test('a card from before the rules shared one closes too', async () => {
        const t = await setup()
        t.app.kernel.inbox.put({ kind: 'fault', title: '线 line-main-x 已 35 分钟没有进展', lineId: 'S' as never, employeeId: 'sn', dedupeKey: 'rule:patrol.stuck:line:S', payload: { ruleKey: 'patrol.stuck', target: 'line:S', detail: 'x' } })
        await t.go(2)
        expect(cards(t.db).map((c) => c.status)).toEqual(['done'])
    })
})

describe('one card for one schedule, however many of its runs went wrong', () => {
    const KEY = 'rule:watch.run_watchdog:schedule:'
    const HOUR = 60 * MIN
    async function hourly() {
        const { app, db, clock } = await bootMonitor()
        const schedule = (id: string, name: string, max = 30) => db.query("INSERT INTO schedules (id, namespace, name, cron, mode, prompt, enabled, max_minutes, employee_id, created_at, updated_at) VALUES (?, 'default', ?, '0 * * * *', 'isolated', 'p', 1, ?, 'E', 0, 0)").run(id, name, max)
        const run = (id: string, status = 'started', s = 's1') => {
            const at = clock.now(), up = status === 'started'
            if (up) line(db, `L-${id}`, { kind: 'run', at })
            db.query('INSERT INTO schedule_runs (id, schedule_id, slot_at, line_id, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)').run(id, s, at, up ? `L-${id}` : null, status, at, at)
        }
        const over = (id: string, status = 'done', note: string | null = null) => db.query('UPDATE schedule_runs SET status = ?, note = ?, updated_at = ? WHERE id = ?').run(status, note, clock.now(), id)
        const cards = (s = 's1') => db.query("SELECT id, title, line_id AS line, status, count FROM inbox_items WHERE dedupe_key = ? ORDER BY created_at, id").all(KEY + s) as { id: string; title: string; line: string | null; status: string; count: number }[]
        const open = (s = 's1') => cards(s).filter((c) => c.status === 'open')
        const wait = (minutes: number) => app.tick(clock.advance(minutes * MIN))
        const dismiss = (id: string) => app.router['handlers'].get('inboxAct')!({ params: { id }, body: { action: 'dismiss' }, query: undefined, raw: new Request('http://x') } as never)
        schedule('s1', '巡检')
        return { app, db, clock, schedule, run, over, cards, open, wait, dismiss }
    }

    test('three too long in a row: the same card says 3 and opens the newest; another schedule has its own', async () => {
        const t = await hourly()
        t.schedule('s2', '巡检')
        t.run('a'); t.run('z', 'started', 's2'); await t.wait(31)
        expect(t.open()).toMatchObject([{ title: '定时「巡检」超过 30 分钟还没结束', line: 'L-a' }])
        await t.wait(29); t.run('b'); await t.wait(31)
        await t.wait(29); t.run('c'); await t.wait(31)
        const [card] = t.cards()
        expect(t.cards()).toHaveLength(1)
        expect(card).toMatchObject({ title: '连续 3 次出问题：定时「巡检」超过 30 分钟还没结束', line: 'L-c', status: 'open' })
        expect(t.open('s2')).toMatchObject([{ title: '定时「巡检」超过 30 分钟还没结束', line: 'L-z' }])
        expect(t.db.query("SELECT json_extract(payload, '$.target') AS t FROM inbox_items WHERE id = ?").get(card!.id)).toEqual({ t: 'run:c' })
    })

    test('one that goes well closes the card and starts the count anew', async () => {
        const t = await hourly()
        t.run('a'); await t.wait(60); t.run('b'); await t.wait(31)
        expect(t.open()[0]!.title).toStartWith('连续 2 次')
        await t.wait(29); t.run('c'); await t.wait(5)
        expect(t.open()).toHaveLength(1)
        t.over('c'); await t.wait(1)
        expect(t.cards()).toMatchObject([{ status: 'done' }])
        await t.wait(54); t.run('d'); await t.wait(31)
        expect(t.open()).toMatchObject([{ title: '定时「巡检」超过 30 分钟还没结束', line: 'L-d' }])
    })

    test('late, failed and never up all count; not over yet, skipped and closed by somebody do not', async () => {
        const t = await hourly()
        t.run('late'); await t.wait(40); t.over('late'); await t.wait(1)
        expect(t.open()).toHaveLength(0)
        t.run('skip', 'skipped'); await t.wait(1); t.run('shut'); await t.wait(1); t.over('shut', 'failed', 'closed')
        t.run('fail'); await t.wait(1); t.over('fail', 'failed', 'line_failed'); await t.wait(1)
        expect(t.open()).toMatchObject([{ title: '连续 2 次出问题：定时「巡检」没做成', line: 'L-fail' }])
        t.run('going'); await t.wait(1); t.run('down', 'claimed'); await t.wait(6)
        expect(t.open()).toMatchObject([{ title: '连续 3 次出问题：定时「巡检」6 分钟没起来', line: null }])
        // Switched off: no run will come that closes it.
        t.over('down', 'skipped'); t.over('going'); t.db.query("DELETE FROM schedule_runs WHERE id = 'going'").run()
        t.db.query("UPDATE schedules SET enabled = 0 WHERE id = 's1'").run(); await t.wait(1)
        expect(t.open()).toHaveLength(0)
    })

    test('failed at once: a card with the reason, also of one that runs only once; it stays until one goes well', async () => {
        const t = await hourly()
        t.db.query("UPDATE schedules SET cron = '@once 2027-01-01T00:00:00.000Z', enabled = 0 WHERE id = 's1'").run()
        t.run('a'); await t.wait(1); t.over('a', 'failed', '额度用完了'); await t.wait(1); await t.wait(60)
        expect(t.open()).toMatchObject([{ title: '定时「巡检」没做成', line: 'L-a' }])
        expect(t.db.query("SELECT json_extract(payload, '$.detail') AS d FROM inbox_items WHERE status = 'open' AND dedupe_key LIKE '%:schedule:s1'").get()).toEqual({ d: '额度用完了' })
        t.run('b'); await t.wait(1); t.over('b'); await t.wait(1)
        expect(t.open()).toHaveLength(0)
    })

    test('asked again hours after it had handed in: no card', async () => {
        const t = await hourly()
        for (const id of ['c', 'd']) {
            t.run(id); await t.wait(2)
            t.db.query("INSERT INTO deliveries (id, namespace, line_id, kind, text, created_at) VALUES (?, 'default', ?, 'result', 'x', ?)").run(id, `L-${id}`, t.clock.now())
            t.clock.advance(HOUR); t.over(id); await t.wait(1)
        }
        expect(t.cards()).toHaveLength(0)
    })

    test('知道了: the same run stays away, also after days; the next bad one is told at once, with the new count', async () => {
        const t = await hourly()
        t.run('a'); await t.wait(31)
        await t.dismiss(t.open()[0]!.id)
        for (let i = 0; i < 20; i++) await t.wait(12 * 60)
        expect(t.open()).toHaveLength(0)
        t.run('b'); await t.wait(31)
        await t.dismiss(t.open()[0]!.id)
        // Within the hour of the last one: the cooldown of a run is its own.
        t.run('c'); await t.wait(31)
        expect(t.open()).toMatchObject([{ title: '连续 3 次出问题：定时「巡检」超过 30 分钟还没结束', line: 'L-c' }])
        await t.wait(1)
        expect(t.cards()).toHaveLength(3)
    })

    test('it came up late, its card closed by itself, then it ran too long: told again', async () => {
        const t = await hourly()
        t.run('a', 'claimed'); await t.wait(6)
        expect(t.open()).toHaveLength(1)
        line(t.db, 'L-a', { kind: 'run' }); t.over('a', 'started'); t.db.query("UPDATE schedule_runs SET line_id = 'L-a' WHERE id = 'a'").run(); await t.wait(1)
        expect(t.open()).toHaveLength(0)
        await t.wait(31)
        expect(t.open()).toMatchObject([{ title: '定时「巡检」超过 30 分钟还没结束', line: 'L-a' }])
    })

    test('the cards from before, one for each run, close; what still runs too long gets the new one', async () => {
        const t = await hourly()
        t.run('a'); t.clock.advance(31 * MIN)
        for (const id of ['a', 'gone']) t.app.kernel.inbox.put({ kind: 'fault', title: 't', lineId: null, employeeId: null, dedupeKey: `rule:watch.run_watchdog:run:${id}`, payload: { ruleKey: 'watch.run_watchdog', target: `run:${id}`, detail: 'd' } } as never)
        t.db.query("INSERT INTO monitor_cooldowns (rule_key, target, until_at) VALUES ('watch.run_watchdog', 'run:a', ?)").run(t.clock.now() + HOUR)
        await t.wait(1); await t.wait(1)
        expect(count(t.db, "SELECT COUNT(*) AS n FROM inbox_items WHERE dedupe_key LIKE 'rule:watch.run_watchdog:run:%' AND status IN ('open','seen')")).toBe(0)
        expect(t.open()).toHaveLength(1)
    })
})
