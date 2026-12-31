import { describe, expect, test } from 'bun:test'
import type { Actor } from '@matemind/protocol/v2'
import { bootMonitor, line, MIN } from '../monitor/fixtures.test-util'
import { healthOf } from '../monitor/health'
import { writeLog, type LogIn } from './log'
import { listItems } from './store'

type App = Awaited<ReturnType<typeof bootMonitor>>
const RULE = 'guard.danger_command'
const by = (lineId: string) => ({ kind: 'line', lineId }) as unknown as Actor
const log = ({ app }: App, lineId: string, text: string, ref = '依据：01-01 他说「小改动可以直接做」', id = `r${Math.random()}`, kind: LogIn['kind'] = 'done') => writeLog(app.kernel, by(lineId), { kind, text, ref, request_id: id }, null)
const run = async ({ app, clock }: App, lineId: string, command: string, later = 1000) => {
    app.kernel.events.append({ type: 'tool_call', lineId: lineId as never, data: { sessionId: 's', tool: 'Bash', command }, actor: `line:${lineId}` })
    await app.tick(clock.advance(later))
}
const listOf = ({ app }: App, under?: string) => listItems(app.kernel, { status: 'all', limit: 100, per: 'kind', rule: RULE, under })
/** Title and how many of its times nobody gave a reason for. */
const seen = (t: App) => { const r = listOf(t); return Object.fromEntries(r.items.map((i) => [i.title, r.unsaid?.[i.id] ?? 0])) }
const boot = async () => {
    const t = await bootMonitor()
    line(t.db, 'M', { kind: 'main', employee: 'E' }); line(t.db, 'I', { kind: 'clone', parent: 'M', employee: 'E' }); line(t.db, 'H', { kind: 'clone', parent: 'I', employee: 'E' }); line(t.db, 'J', { kind: 'clone', parent: 'M', employee: 'E' })
    return t
}
const PUSH = '危险命令：推送代码（git push）', LIVE = '危险命令：部署', MERGE = '危险命令：合并 PR'

describe('what an employee did on a word the user gave before', () => {
    test('one line in the log is one record: what, how much or which version, on which words, and the way back', async () => {
        const t = await boot()
        expect(log(t, 'H', '上线新菜单「雪夜」，定价 $2。退回：在后台下架')).toEqual({ ok: true })
        const { items, itemOf } = listOf(t), [r] = items
        expect(items.length).toBe(1)
        expect(r).toMatchObject({ kind: 'fault', title: '上线新菜单「雪夜」，定价 $2', lineId: 'H', employeeId: 'E' })
        expect(r!.payload).toMatchObject({ ruleKey: RULE, detail: '依据：01-01 他说「小改动可以直接做」\n退回：在后台下架' })
        expect((r!.payload as { target: string }).target).toStartWith('record:')
        expect(itemOf).toEqual({ H: 'I' })
        expect(listOf(t, 'I').items.length).toBe(1)
    })

    test('a record is not in the inbox and no interruption, and the same call twice is one record', async () => {
        const t = await boot()
        log(t, 'I', '试印 3 张，花了 $1。退回：不用退', undefined, 'same'); log(t, 'I', '试印 3 张，花了 $1。退回：不用退', undefined, 'same')
        log(t, 'I', '试印 3 张，花了 $1。退回：不用退', undefined, 'other')
        expect(listOf(t).items.length).toBe(2)
        expect(listItems(t.app.kernel, { status: 'open', limit: 100, per: 'kind' }).items).toEqual([])
        expect(healthOf(t.db, 'default', '2026-12-22').interruptions).toBe(0)
    })

    test('what is missing is asked for, and nothing half is kept', async () => {
        const t = await boot()
        for (const [text, word] of [['上线 abc1234', '退回'], ['改了价格。退回：改回去', '版本'], ['上线 1.2，用的是 sk-abcdefgh12345678abcd。退回：1.1', '密钥']] as const) {
            const r = log(t, 'I', text) as { ok: boolean; message: string; next?: string }
            expect(r.ok).toBe(false)
            expect(`${r.message}${r.next}`).toContain(word)
        }
        expect(listOf(t).items).toEqual([])
    })

    test('a hundred pushes do not push it out of the list', async () => {
        const t = await boot()
        log(t, 'I', '改价格：$2 改成 $3。退回：改回 $2')
        for (let i = 0; i < 101; i++) t.app.kernel.inbox.put({ kind: 'fault', title: `${i}`, lineId: null, employeeId: null, dedupeKey: `d${i}`, payload: { ruleKey: RULE, target: `event:${i}`, detail: '' } })
        const { items } = listOf(t)
        expect([items.length, items.filter((i) => i.title.startsWith('改价格')).length]).toEqual([101, 1])
    })

    test('every other line of the log stays what it was', async () => {
        const t = await boot()
        log(t, 'I', '改好了草稿', '见 abc'); log(t, 'I', '选了方案二', '依据：更省', 'x', 'decision'); log(t, 'I', '查完了', '')
        expect(listOf(t).items).toEqual([])
    })
})

describe('a push or a release nobody wrote a reason for says so', () => {
    test('no record: every time counts. A record of the same thing within two hours covers it', async () => {
        const t = await boot()
        await run(t, 'I', 'git push origin a'); await run(t, 'I', 'git push origin b')
        expect(seen(t)).toEqual({ [PUSH]: 2 })
        t.clock.advance(20 * MIN)
        log(t, 'I', '推送 a、b 两个分支，版本 abc1234。退回：git revert')
        expect(seen(t)[PUSH]).toBe(0)
        await run(t, 'I', 'git push origin c', 3 * 60 * MIN)
        expect(seen(t)[PUSH]).toBe(1)
    })

    test('a record of the item counts for its helpers; the one of another item, of money, or one that came too late does not', async () => {
        const t = await boot()
        await run(t, 'H', 'CI=1 npx wrangler deploy')
        log(t, 'J', '上线网站 abc1234。退回：重新部署上一版')
        log(t, 'I', '试测花了 $1。退回：不用退')
        expect(seen(t)[LIVE]).toBe(1)
        log(t, 'I', '上线网站 abc1234。退回：重新部署上一版')
        expect(seen(t)[LIVE]).toBe(0)
        const late = await boot()
        await run(late, 'I', 'git push'); late.clock.advance(121 * MIN)
        log(late, 'I', '推送 abc1234。退回：revert')
        expect(seen(late)[PUSH]).toBe(1)
    })

    test('a push is no release: a record that only speaks of the push leaves the release without a reason', async () => {
        const t = await boot()
        await run(t, 'I', 'git push origin x && npx wrangler deploy')
        log(t, 'I', '推送 abc1234。退回：revert')
        expect(seen(t)).toMatchObject({ [PUSH]: 0, '危险命令：部署': 1 })
    })

    test('a merge of a pull request needs a reason; a record that speaks of the merge, or of a release, covers it; one of a push or of money does not', async () => {
        const t = await boot()
        await run(t, 'I', 'gh pr merge 1 --auto --squash')
        expect(seen(t)).toEqual({ [MERGE]: 1 })
        log(t, 'I', '推送 abc1234。退回：revert'); log(t, 'I', '试测花了 $1。退回：不用退')
        expect(seen(t)[MERGE]).toBe(1)
        log(t, 'I', '合并 PR 1 到 main，版本 abc1234。退回：git revert -m 1 abc1234')
        expect(seen(t)[MERGE]).toBe(0)
        const other = await boot()
        await run(other, 'I', 'gh pr merge 9 -R a/b'); log(other, 'I', '上线网站 abc1234。退回：重新部署上一版')
        expect(seen(other)[MERGE]).toBe(0)
        const eng = await boot()
        await run(eng, 'I', 'gh pr merge 5 --auto'); log(eng, 'I', 'merged PR 5 at abc1234。退回：revert')
        expect(seen(eng)[MERGE]).toBe(0)
    })

    test('no reason is asked for a dry run, for deleted files, for words that only speak of a push, or for what was there before', async () => {
        const t = await boot()
        await run(t, 'I', 'npx wrangler deploy --dry-run'); await run(t, 'I', 'rm -rf /Users/me/x'); await run(t, 'I', 'grep -rn "git push" .')
        await run(t, 'I', 'gh pr merge 5 --disable-auto'); await run(t, 'I', 'gh pr view 5')
        expect(listOf(t).items.length).toBe(3)
        t.db.query("INSERT INTO line_events (namespace, type, line_id, actor, at, data) VALUES ('default', 'rule_hit', 'I', 'rule:x', 1, ?)").run(JSON.stringify({ ruleKey: RULE, target: 'event:1', outlet: 'inbox' }))
        expect(listOf(t).unsaid).toEqual({})
    })

    test('a card of a closed item, and a new card of the same line, count their own times', async () => {
        const t = await boot()
        await run(t, 'I', 'git push origin a'); t.clock.advance(10_000)
        t.db.query("UPDATE inbox_items SET status = 'done' WHERE line_id = 'I'").run()
        await run(t, 'I', 'git push origin b'); await run(t, 'I', 'git push origin c')
        const r = listOf(t)
        expect(r.items.map((i) => [i.count, r.unsaid![i.id]])).toEqual([[2, 2], [1, 1]])
    })
})
