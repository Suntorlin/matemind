import type { Turn } from './model'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { API_V2_BASE, BACKGROUND_MARK, V2_ROUTES, type V2RouteName } from '@matemind/protocol/v2'
import type { Ask } from '@matemind/protocol/v2'
import { askTitle, cleanTitle, createHubSource, domainName, goneWords, hintOf, minuteOf, saidWords, isMachineTitle, lineTitle, lineStatusLine, refusalWords, residentMeta, toTurns, untitledLine, unwrapEnvelope, waited, when, wholeRole } from './hub'
import { draftFromSentence } from './draft'
import { goneStaff } from './gone'

const now = Date.now()
const line = (id: string, status: string, extra: Record<string, unknown> = {}) => ({
    id, namespace: 'default', kind: 'task', parentId: null, rootId: id, upstream: 'user', status, statusVersion: 1,
    expectedDelivery: 'report', currentSessionId: 's1', createdAt: now - 3_600_000, updatedAt: now - 60_000, closedAt: null, ...extra,
})
/** What the hub says of a line that nothing holds. Where it stands is its judgement (hub lines/standing.test.ts), not the page's. */
const stands = (status: string): { place: string; out?: string } => (status === 'closed' || status === 'failed' ? { place: 'none', out: 'over' } : { place: ({ blocked: 'ask', delivered: 'given' } as Record<string, string>)[status] ?? 'doing' })
const summary = (id: string, status: string, title: string, employeeId: string | null = 'e1') => ({
    standing: stands(status),
    line: line(id, status), title, employeeId, employeeName: employeeId ? '店面设计师' : null, paused: false,
    childCount: 1, activeChildCount: status === 'running' ? 1 : 0, lastDelivery: null, lastActivityAt: now - 60_000,
})
const spec = (lineId: string, extra: Record<string, unknown> = {}) => ({
    lineId, employeeId: null, assigneeLineId: null, linkedAskLineId: null, successorLineId: null, title: null, brief: null, goal: null,
    acceptance: null, lifetime: 'once', placement: { worktree: false, agent: 'claude' }, coordinates: {}, deadlineAt: null,
    timeoutNotifiedAt: null, finalDeliveryId: null, groupId: null, legacyRef: null, ...extra,
})
const decision = {
    id: 'ib1', namespace: 'default', kind: 'decision', title: '第一期在哪里办？', lineId: 'L1', employeeId: 'e1', status: 'open',
    dedupeKey: null, count: 1, createdAt: now - 86_400_000, updatedAt: now - 86_400_000,
    payload: { question: '第一期在哪里办？', options: [{ id: 'main', label: '用二楼', recommended: true }, { id: 'new', label: '用院子' }], source: 'ask_user' },
}

/** Every fake hub answer must pass the contract's response schema, so a contract change breaks these tests. */
function routeOf(method: string, path: string): V2RouteName | null {
    // Fixed paths first (/memory/book before /memory/:id), like a router should.
    const defs = Object.entries(V2_ROUTES).sort(([, a], [, b]) => Number(a.path.includes(':')) - Number(b.path.includes(':')))
    for (const [name, def] of defs) {
        if (def.method !== method) continue
        const re = new RegExp(`^${API_V2_BASE}${def.path.replace(/:[a-zA-Z]+/g, '[^/]+')}$`)
        if (re.test(path)) return name as V2RouteName
    }
    return null
}

function fakeHub(routes: Record<string, unknown>) {
    for (const [key, body] of Object.entries(routes)) {
        const [method, path] = key.split(' ')
        const name = routeOf(method, path)
        if (!name) throw new Error(`fake route ${key} is not in V2_ROUTES`)
        V2_ROUTES[name].response.parse(body)
    }
    const calls: { method: string; url: string; body: unknown }[] = []
    vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit = {}) => {
        const u = new URL(url, 'http://hub')
        const key = `${init.method ?? 'GET'} ${u.pathname}`
        calls.push({ method: init.method ?? 'GET', url: u.pathname + u.search, body: init.body ? JSON.parse(String(init.body)) : undefined })
        if (!(key in routes)) return new Response(JSON.stringify({ ok: false, code: 'not_found', message: `no ${key}` }), { status: 404 })
        return new Response(JSON.stringify(routes[key]), { status: 200 })
    }))
    return calls
}

afterEach(() => vi.unstubAllGlobals())

describe('refusalWords: what the page says of a refused call', () => {
    it('no English half, no double full stop, the limit of a long text, and one sentence for the trial', () => {
        expect(refusalWords('这件你已经定过了。', '想改就先撤回，再重新选。')).toBe('这件你已经定过了（想改就先撤回，再重新选）')
        expect(refusalWords('没建成', 'Try again later.')).toBe('没建成')
        expect(refusalWords('Too many.', '等一下再试')).toBe('等一下再试')
        expect(refusalWords('试用冻结期，确认放开前不起会话', 'The instance is frozen for the trial; the line stays paused.')).toBe('还在试用，员工先都暂停着，等你放开')
        const long = V2_ROUTES.employeePatch.body.safeParse({ role: 'x'.repeat(2001) })
        expect(refusalWords(long.error!.message)).toBe('太长了，最多 2,000 个字')
        expect(refusalWords(V2_ROUTES.employeePatch.body.safeParse({ role: '' }).error!.message)).toContain('too_small')
    })
})

describe('hub source', () => {
    const link = { url: (p: string) => `http://hub${p}`, token: () => 't0' }

    it('words to an item: a new item is named only when the hub opened one', async () => {
        const calls = fakeHub({ 'POST /api/v2/compose': { ok: true, lineId: 'L7', queueIds: ['q1'] } }), s = createHubSource(link)
        expect(await s.reply('L7', '再大一点', [], 'r')).toBeUndefined()
        expect(await s.reply('L1', '再大一点', [], 'r')).toBe('L7')
        expect(calls.map((c) => (c.body as { to: unknown }).to)).toEqual([{ kind: 'line', lineId: 'L7' }, { kind: 'line', lineId: 'L1' }])
    })
    it('what can go on after it is over: also a run of a schedule, never one that failed', async () => {
        const item = async (kind: string, status: string) => {
            const s = summary('L1', status, '巡检')
            fakeHub({ 'GET /api/v2/items/L1': { item: { ...s, line: { ...s.line, kind } }, tree: { line: { ...s.line, kind }, spec: spec('L1'), paused: false, pauseReason: null, children: [] }, deliveries: [], injectedMemories: [] }, 'GET /api/v2/inbox': { items: [], nextCursor: null } })
            return (await createHubSource(link).item('L1')).reopens
        }
        expect([await item('clone', 'closed'), await item('task', 'closed'), await item('run', 'closed'), await item('run', 'failed'), await item('session', 'closed')]).toEqual([true, true, true, false, false])
    })
    it('the dialogue of an employee among the items: the hub says if words came after 关闭, and it can always be opened again', async () => {
        const main = (id: string, standing: object) => { const s = summary(id, 'running', '在吗（和橱窗编辑的对话）'); return { ...s, line: { ...s.line, kind: 'main', parentId: null }, standing } }
        fakeHub({ 'GET /api/v2/items': { items: [main('m1', { place: 'given' }), main('m2', { place: 'none', out: 'over' })], nextCursor: null }, 'GET /api/v2/item-marks': { items: ['m1', 'm2'].map((lineId) => ({ lineId, pinnedAt: null, archivedAt: 5, snoozedUntil: null })) }, 'GET /api/v2/item-groups': { items: [] }, 'GET /api/v2/employees': { items: [] } })
        const items = (await createHubSource(link).items()).items
        expect(items.map((i) => [i.id, i.title, i.side, i.resident, i.reopens, i.group])).toEqual([['m1', '在吗（和橱窗编辑的对话）', 'given', true, true, undefined], ['m2', '在吗（和橱窗编辑的对话）', 'done', true, true, undefined]])
    })
    it('what an employee sent out by itself says what it is for, and is in no number', async () => {
        const base = (id: string) => ({ ...summary(id, 'running', id), standing: { place: 'doing' } })
        fakeHub({ 'GET /api/v2/items': { items: [base('x'), { ...base('h'), helper: { of: 'x' } }, { ...base('o'), helper: { of: null } }], nextCursor: null }, 'GET /api/v2/item-marks': { items: [] }, 'GET /api/v2/item-groups': { items: [] }, 'GET /api/v2/employees': { items: [] } })
        const r = await createHubSource(link).items()
        expect(Object.fromEntries(r.items.map((i) => [i.id, i.helper]))).toEqual({ x: undefined, h: { of: 'x' }, o: { of: null } })
        expect(r.summary).toContain('1 件在做')
    })
    it('keeps the order and the pins of the staff on the routes the hub had already', async () => {
        const sent: unknown[] = []
        vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit = {}) => { sent.push([init.method, new URL(url).pathname, JSON.parse(String(init.body))]); return new Response('{}', { status: 200 }) }))
        const hub = createHubSource(link)
        await hub.arrangeStaff({ ids: ['b', 'a'] }); await hub.arrangeStaff({ ids: [] }); await hub.arrangeStaff({ id: 'a', pinned: true })
        expect(sent).toEqual([['POST', '/api/employees/order', { ids: ['b', 'a'] }], ['POST', '/api/employees/order', { ids: [] }], ['PATCH', '/api/employees/a', { pinned: true }]])
    })

    it('home: the oldest open decision becomes the big block; items sort waiting first', async () => {
        fakeHub({
            'GET /api/v2/inbox': { items: [decision], nextCursor: null },
            'GET /api/v2/items': { items: [summary('L2', 'running', '书讯'), summary('L1', 'blocked', '读书会第一期'), { ...summary('L3', 'opening', '问律师', null), standing: { place: 'none', out: 'noted' } }], nextCursor: null },
        })
        const s = createHubSource(link)
        const h = await s.home()
        expect(h.now?.decision?.options.map((o) => o.label)).toEqual(['用二楼', '用院子'])
        expect(h.items.map((i) => i.title)).toEqual(['读书会第一期', '书讯'])
        expect(h.notes.map((i) => i.title)).toEqual(['问律师'])
    })

    it('answer and undo go through inboxAct; refusals come back as plain messages', async () => {
        const calls = fakeHub({ 'POST /api/v2/inbox/ib1/act': { ok: true, item: decision } })
        const s = createHubSource(link)
        await s.decide('ib1', 'main')
        await s.undoDecision('ib1')
        expect(calls.map((c) => c.body)).toEqual([{ action: 'answer', choice: 'main' }, { action: 'reopen' }])
        await expect(s.pauseItem('L9', true)).rejects.toMatchObject({ code: 'not_found' })
        vi.stubGlobal('fetch', vi.fn(async () => new Response('', { status: 501 })))
        await expect(s.gallery()).rejects.toMatchObject({ message: 'hub 还没做好这一块（501）' })
    })

    describe('a question that is not there any more', () => {
        const at = new Date(2026, 11, 25, 18, 57).getTime(), G = { id: 'report:R1:0123456789abcdef', reportId: 'R1', title: '麻薯', employeeId: 'e1', updatedAt: at }
        it('what the user wrote in the dialogue leaves no note on a card, on any page; an answer in another report does', () => {
            const said = { reportId: 'R2', title: '毛绒风格', answer: '奶油米', at, picked: true }
            const talk: Partial<Ask> = { replied: { at: 5 }, guess: { optionId: 'a', quote: '都做吧', at: 5 } }
            expect(hintOf(talk)).toBeUndefined()
            expect(hintOf({ ...talk, said })).toBe(saidWords(said))
        })
        it('the words are what is on record: who and when, else less; never a guess', () => {
            expect(minuteOf(at, at + 60_000)).toBe('18:57'); expect(minuteOf(at, at + 86_400_000)).toBe('12-25 18:57')
            expect(goneWords(G, '小设')).toMatch(/^小设 (12-25 )?18:57 更新了报告，里面没有这道题了$/)
            expect(goneWords(G)).toMatch(/^报告 (12-25 )?18:57 更新过，里面没有这道题了$/)
            expect(goneWords({ ...G, updatedAt: null }, '小设')).toBe('报告里没有这道题')
            expect(goneWords({ ...G, title: null })).toBe('这道题所在的报告已经删掉了')
            expect(goneWords({ ...G, reportId: null })).toBe('服务器上没有这道题了')
        })
        const hub = (status: number, body: unknown) => vi.stubGlobal('fetch', vi.fn(async (url: string) => (url.endsWith('/employees') ? new Response(JSON.stringify({ items: [], gone: [{ id: 'e1', name: '小设' }] })) : url.includes('/memory/registry') ? new Response('{}') : new Response(JSON.stringify(body), { status }))))
        it('不用定了 comes back as done, with the reason; an answer is refused with it', async () => {
            hub(200, { ok: true, changed: ['b'], gone: [G] })
            expect(await createHubSource(link).markAsks([G.id, 'b'], { op: 'close' })).toEqual({ gone: [{ id: G.id, why: goneWords(G, '小设') }], decided: [] })
            hub(404, { ok: false, code: 'not_found', message: '报告更新过，里面没有这道题了，你的选择没记下。', gone: G })
            await expect(createHubSource(link).answerAsk(G.id, { optionId: 'a' })).rejects.toMatchObject({ code: 'not_found', message: `${goneWords(G, '小设')}，你的选择没记下` })
        })
        it('what became of questions on a page, and what the user said to the same one elsewhere', async () => {
            const said = { reportId: 'R0', title: '毛绒风格', answer: '奶油米', picked: true, at }
            hub(200, { items: [{ id: 'a', state: 'answered', answer: '甲' }, { id: G.id, state: 'gone', gone: { ...G, said } }] })
            expect(await createHubSource(link).askStates(['a', G.id])).toEqual([{ id: 'a', state: 'answered', answer: '甲' }, { id: G.id, state: 'gone', lost: { why: goneWords(G, '小设'), said: saidWords(said) } }])
            expect(saidWords(said)).toMatch(/^你 (12-25 )?18:57 在《毛绒风格》里选了「奶油米」$/)
            expect(saidWords({ ...said, picked: false })).toContain('里说了「奶油米」')
            // An older hub has no such address: the page leaves the questions as they are.
            vi.stubGlobal('fetch', vi.fn(async () => new Response('Not found', { status: 404 })))
            expect(await createHubSource(link).askStates(['a'])).toEqual([])
        })
        it('an older hub refuses it: still nothing to do, so no failure. A server error stays one', async () => {
            hub(404, { ok: false, code: 'not_found', message: '这个问题改过了，或者已经不在了。', next: '刷新后再看。' })
            expect(await createHubSource(link).markAsks(['a'], { op: 'close' })).toEqual({ gone: [{ id: 'a', why: '' }], decided: [] })
            hub(409, { ok: false, code: 'invalid_transition', message: '这件你已经定过了。' })
            expect(await createHubSource(link).markAsks(['a'], { op: 'close' })).toEqual({ gone: [], decided: ['a'] })
            vi.stubGlobal('fetch', vi.fn(async () => new Response('', { status: 500 })))
            await expect(createHubSource(link).markAsks(['a'], { op: 'close' })).rejects.toMatchObject({ code: 'unavailable' })
            vi.stubGlobal('fetch', vi.fn(async () => new Response('Not found', { status: 404 })))
            await expect(createHubSource(link).markAsks(['a'], { op: 'close' })).rejects.toMatchObject({ code: 'not_found' })
        })
        it('other things that are not there are named', async () => {
            hub(404, { ok: false, code: 'not_found', message: 'Schedule s1 not found.' })
            await expect(createHubSource(link).deleteSchedule('s1')).rejects.toMatchObject({ message: '服务器上没有这个定时，可能已经删掉了' })
            await expect(createHubSource(link).archiveMemory('m1')).rejects.toMatchObject({ message: '服务器上没有这条记忆，可能已经删掉了' })
        })
    })

    it('dispatch opens a new item for the employee with the uploaded files', async () => {
        const calls = fakeHub({ 'POST /api/v2/compose': { ok: true, lineId: 'L7', queueIds: ['q1'] } })
        const s = createHubSource(link)
        const r = await s.dispatch({ text: '写首帖', employeeId: 'e1', attachments: [{ id: 'a1', name: 'x.pdf', size: 1, ref: '/a1' }] })
        expect(r).toEqual({ itemId: 'L7', conversationId: 'L7' })
        expect(calls[0].body).toMatchObject({ text: '写首帖', attachmentIds: ['a1'], to: { kind: 'new_item', employeeId: 'e1' } })
    })
})

describe('hub source: employees come and go', () => {
    const link = { url: (p: string) => `http://hub${p}`, token: () => 't0' }
    const card = (id: string, name: string) => ({ id, name, avatar: null, role: null, machineId: 'm', mainLineId: `line-main-${id}`, state: 'offline', domains: [], residentUsed: 0, residentLimit: 20, latestMemory: null, openItems: 0 })

    it('creates, shows what is on hand and removes, each on its own route', async () => {
        const calls = fakeHub({
            'POST /api/v2/employees': { ok: true, card: card('n1', '新人') },
            'GET /api/v2/employees/n1/leaving': { removable: true, items: [], schedules: 0, asks: { withItems: 0, other: 0 }, reports: 0, memories: 0 },
            'POST /api/v2/employees/n1/remove': { ok: true, handed: 0, closed: 0, schedules: 0 },
        }), s = createHubSource(link)
        expect(await s.createEmployee({ name: '新人', role: '测', machineId: 'm', model: null, effort: 'high' }, 'r1')).toEqual({ id: 'n1', mainConversationId: 'line-main-n1' })
        expect((await s.leaving('n1')).items).toEqual([])
        await s.removeEmployee('n1', '新人', null, 'r2')
        expect(calls.map((c) => c.body)).toEqual([{ name: '新人', role: '测', machineId: 'm', model: null, effort: 'high', requestId: 'r1' }, undefined, { name: '新人', work: null, requestId: 'r2' }])
    })

    it('a removed employee is in no list, but its old work still has its name', async () => {
        fakeHub({ 'GET /api/v2/employees': { items: [card('e1', '店面设计师')], gone: [{ id: 'e2', name: '小秘书（已删除）' }] } })
        expect((await createHubSource(link).employees()).map((e) => e.id)).toEqual(['e1'])
        expect(goneStaff.get('e2')).toBe('小秘书（已删除）')
    })
})

describe('hub source: 记一件事 and giving it later', () => {
    const link = { url: (p: string) => `http://hub${p}`, token: () => 't0' }

    it('keeps the order and the pins of the staff on the routes the hub had already', async () => {
        const sent: unknown[] = []
        vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit = {}) => { sent.push([init.method, new URL(url).pathname, JSON.parse(String(init.body))]); return new Response('{}', { status: 200 }) }))
        const hub = createHubSource(link)
        await hub.arrangeStaff({ ids: ['b', 'a'] }); await hub.arrangeStaff({ ids: [] }); await hub.arrangeStaff({ id: 'a', pinned: true })
        expect(sent).toEqual([['POST', '/api/employees/order', { ids: ['b', 'a'] }], ['POST', '/api/employees/order', { ids: [] }], ['PATCH', '/api/employees/a', { pinned: true }]])
    })
    it('note creates a draft item; dispatch on it assigns the employee', async () => {
        const noted = { ...summary('L5', 'opening', '续费域名', null), standing: { place: 'none', out: 'noted' }, paused: true }
        const calls = fakeHub({
            'POST /api/v2/items': { ok: true, item: noted },
            'GET /api/v2/items/L5': { item: noted, tree: { line: noted.line, spec: spec('L5'), paused: true, children: [] }, deliveries: [], injectedMemories: [] },
            'POST /api/v2/items/L5/assign': { ok: true, item: { ...noted, employeeId: 'e1', paused: false } },
        })
        const s = createHubSource(link)
        const n = await s.note('续费域名')
        expect(n.side).toBe('note')
        expect(calls[0].body).toMatchObject({ title: '续费域名', start: false, employeeId: null })
        await s.dispatch({ text: '续费域名', employeeId: 'e1', attachments: [], itemId: 'L5' })
        expect(calls.at(-1)).toMatchObject({ url: '/api/v2/items/L5/assign', body: { employeeId: 'e1' } })
    })

    it('runPlan passes the id on and brings back what failed, the notes and the merged mark', async () => {
        const started = [{ partId: 'p1', lineId: 'L1', memoryId: null, note: '已经建好，员工还暂停着，放开后开工' }, { partId: 'p2', lineId: null, memoryId: 'm1', merged: true }]
        const calls = fakeHub({ 'POST /api/v2/compose/run': { ok: true, started, failed: [{ partId: 'p3', message: '这件没建成' }] } })
        const r = await createHubSource(link).runPlan([], [], 'op-1')
        expect(r).toEqual({ started, failed: [{ partId: 'p3', message: '这件没建成' }] })
        expect(calls[0].body).toMatchObject({ requestId: 'op-1' })
    })

    it('dispatch on work that has an owner hands it to the new employee', async () => {
        const owned = summary('L6', 'running', '写首帖', 'e1')
        const calls = fakeHub({
            'GET /api/v2/items/L6': { item: owned, tree: { line: owned.line, spec: spec('L6'), paused: false, children: [] }, deliveries: [], injectedMemories: [] },
            'POST /api/v2/items/L6/assign': { ok: true, item: { ...owned, employeeId: 'e2' } },
        })
        await createHubSource(link).dispatch({ text: '换你来做', employeeId: 'e2', attachments: [], itemId: 'L6' })
        expect(calls.at(-1)).toMatchObject({ url: '/api/v2/items/L6/assign', body: { employeeId: 'e2', note: '换你来做' } })
    })
})

describe('hub source: a question that is not with the user any more', () => {
    const own = { url: (p: string) => `http://hub${p}`, token: () => null }
    const q = (id: string, status: string, payload: object = {}) => ({ ...decision, id, status, payload: { ...decision.payload, ...payload } })
    /** all: every one, as the hub keeps it. open: what it says is with the user now; undefined = that read fails. */
    const hub = (all: object[], open?: object[]) => vi.stubGlobal('fetch', vi.fn(async (url: string) => {
        const u = new URL(url), send = (body: unknown) => new Response(JSON.stringify(body), { status: 200 })
        if (u.pathname.endsWith('/inbox')) return u.searchParams.get('status') === 'all' ? send({ items: all, nextCursor: null }) : open ? send({ items: open, nextCursor: null }) : new Response('{}', { status: 500 })
        if (u.pathname.endsWith('/messages')) return send({ items: [{ id: 'm1', role: 'agent', text: '修好了', createdAt: now, attachments: [] }], hasMore: false })
        if (u.pathname.endsWith('/memory/book')) return send({ chapters: [], pendingDecisions: 0 })
        return new Response('{}', { status: 404 })
    }))
    const asked = async () => (await createHubSource(own).conversation('L1')).turns.flatMap((t) => (t.role === 'agent' ? t.blocks.flatMap((b) => (b.kind === 'ask' ? [`${b.decision.id}${b.decision.answer ? `：${b.decision.answer}` : ''}`] : [])) : []))

    it('the page of the item has the open ones and the answered ones: not one closed, taken back, or put off', async () => {
        hub([q('closed', 'dismissed'), q('taken', 'done'), q('later', 'open'), q('said', 'done', { answer: 'new' }), q('open', 'open')], [q('open', 'open')])
        expect((await asked()).sort()).toEqual(['open', 'said：用院子'])
        // Without the list of open ones at least what is closed stays away.
        hub([q('closed', 'dismissed'), q('taken', 'done'), q('open', 'seen')])
        expect(await asked()).toEqual(['open'])
    })
    it('nor has the page of the memory', async () => {
        const source = 'memory:conflict:m1:m2'
        hub([q('closed', 'dismissed', { source }), q('taken', 'done', { source }), q('later', 'open', { source }), q('open', 'open', { source })], [q('open', 'open', { source })])
        expect((await createHubSource(own).memory()).asks.map((a) => a.id)).toEqual(['open'])
    })
})

describe('hub source: memory decisions', () => {
    it('reads the kind from memory:<kind>:<id>, facet_value included', async () => {
        const ask = (id: string, src: string) => ({ ...decision, id, lineId: null, payload: { ...decision.payload, source: src } })
        fakeHub({
            'GET /api/v2/memory/book': { chapters: [], pendingDecisions: 2 },
            'GET /api/v2/inbox': { items: [ask('a1', 'memory:facet_value:m1'), ask('a2', 'memory:conflict:m2'), ask('a3', 'line:L1')], nextCursor: null },
            'GET /api/v2/employees': { items: [] },
        })
        const m = await createHubSource({ url: (p) => `http://hub${p}`, token: () => null }).memory()
        expect(m.asks.map((a) => [a.id, a.kind, a.tag])).toEqual([['a1', 'facet', '新分面值'], ['a2', 'conflict', '冲突']])
    })
})

describe('hub source: schedules', () => {
    it('reads @once and 5-field crons in plain words', async () => {
        const sch = (id: string, cron: string) => ({ id, name: id, cron, timezone: 'Asia/Shanghai', enabled: false, mode: 'isolated', ownerLineId: null, targetLineId: null, employeeId: 'e1', prompt: 'x', nextRunAt: null, lastRun: null })
        fakeHub({ 'GET /api/v2/schedules': { items: [sch('a', '@once 2026-12-19T09:00:00.000Z'), sch('b', '0 9 * * 1'), sch('c', '30 18 * * 1-5')] } })
        const r = await createHubSource({ url: (p) => `http://hub${p}`, token: () => null }).schedules()
        // One-time ones come after the ones that repeat.
        expect(r.schedules.map((s) => s.id)).toEqual(['b', 'c', 'a'])
        expect(r.schedules[2].when).toMatch(/^(2026-)?12-19 17:00$/) // on the clock of the schedule, not of this device
        expect(r.schedules[2]).toMatchObject({ kind: 'once', past: true })
        expect(r.schedules.slice(0, 2).map((s) => s.when)).toEqual(['每周一 09:00', '工作日 18:30'])
        // A stopped row says it once: it is planned after the user turns it on.
        expect(r.schedules.slice(0, 2).map((s) => [s.next, s.nextSub])).toEqual([['打开后才排', undefined], ['打开后才排', undefined]])
    })
})

describe('hub source: memory book', () => {
    it('reads compound chapter coordinates into you, employee and domain chapters', async () => {
        fakeHub({
            'GET /api/v2/memory/book': { chapters: [
                { coordinate: '@user:default', label: '你', resident: 15, total: 31, summary: null },
                { coordinate: '@user:default,@employee:e7', label: '你 / 员工:e7', resident: 20, total: 20, summary: null },
                { coordinate: '@user:default,@domain:读书会', label: 'X', resident: 3, total: 9, summary: null },
            ], pendingDecisions: 0 },
            'GET /api/v2/inbox': { items: [], nextCursor: null },
        })
        const m = await createHubSource({ url: (p) => `http://hub${p}`, token: () => null }).memory()
        expect(m.chapters.map((c) => [c.kind, c.name, c.employeeId])).toEqual([['you', '你', undefined], ['employee', '员工 e7', 'e7'], ['domain', '读书会', undefined]])
    })
})

describe('hub source: a failed read is not kept', () => {
    it('employee names come back after the first read failed', async () => {
        const link = { url: (p: string) => `http://hub${p}`, token: () => null }
        const book = { chapters: [{ coordinate: '@user:default,@employee:e7', label: 'e7', resident: 1, total: 1, summary: null }], pendingDecisions: 0 }
        fakeHub({ 'GET /api/v2/memory/book': book, 'GET /api/v2/inbox': { items: [], nextCursor: null } })
        const s = createHubSource(link)
        expect((await s.memory()).chapters[0].name).toBe('员工 e7')
        const before = globalThis.fetch
        vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => (url.includes('/employees') ? new Response(JSON.stringify({ items: [{ id: 'e7', name: '橱窗编辑' }] })) : before(url, init)))
        expect((await s.memory()).chapters[0].name).toBe('橱窗编辑')
    })

    it('a decision without a recommended option has none, not the first one', async () => {
        const bare = { ...decision, payload: { ...decision.payload, options: [{ id: 'a', label: 'A' }, { id: 'b', label: 'B' }] } }
        fakeHub({ 'GET /api/v2/inbox': { items: [bare], nextCursor: null }, 'GET /api/v2/items': { items: [], nextCursor: null } })
        const h = await createHubSource({ url: (p) => `http://hub${p}`, token: () => null }).home()
        expect(h.now?.decision?.options.map((o) => o.primary)).toEqual([false, false])
    })
})

describe('hub source: memory versions', () => {
    it('reads back the new version by the id the hub returns', async () => {
        const entry = (id: string, text: string, version: number) => ({ id, namespace: 'default', text, coordinates: { user: 'default' }, facets: { maturity: [{ value: 'experience', confidence: 1 }] }, maturity: 'experience', origin: 'user_edit', sourceRefs: [], version, validFrom: now, validTo: null, status: 'active', tier: 'on_demand', pinned: false, support: 1, recallCount: 0, usedCount: 0, createdAt: now, updatedAt: now })
        fakeHub({
            'PATCH /api/v2/memory/m1': { ok: true, entry: entry('m2', '新的', 2) },
            'GET /api/v2/memory/m2': { entry: entry('m2', '新的', 2), versions: [entry('m1', '旧的', 1)], sources: [], recalls: { recalled: 0, used: 0 } },
            'GET /api/v2/employees': { items: [] },
        })
        const m = await createHubSource({ url: (p) => `http://hub${p}`, token: () => null }).editMemory('m1', { text: '新的' })
        expect(m.id).toBe('m2')
        expect(m.versions.map((v) => v.version)).toEqual([2, 1])
    })
})

describe('hub source: names a person can read', () => {
    it('a migrated memory says 从旧版迁来, not legacy:v1:<uuid>', async () => {
        const e = { id: 'm1', namespace: 'default', text: 't', coordinates: { user: 'default' }, facets: {}, maturity: 'experience', origin: 'agent', sourceRefs: ['legacy:v1:0b3c-uuid', 'report:r1'], version: 1, validFrom: now, validTo: null, status: 'active', tier: 'on_demand', pinned: false, support: 1, recallCount: 0, usedCount: 0, createdAt: now, updatedAt: now }
        fakeHub({
            'GET /api/v2/memory/m1': { entry: e, versions: [], sources: ['legacy:v1:0b3c-uuid', 'report:r1'], recalls: { recalled: 0, used: 0 } },
            'GET /api/v2/employees': { items: [] },
        })
        const m = await createHubSource({ url: (p) => `http://hub${p}`, token: () => null }).memoryEntry('m1')
        expect(m.srcRefs.map((r) => r.label)).toEqual(['从旧版迁来', '报告'])
    })
    it('an employee chapter shows resident used/limit from its card', () => {
        expect(residentMeta({ resident: 9, summary: null }, { residentUsed: 17, residentLimit: 20 })).toBe('常驻 17/20')
        expect(residentMeta({ resident: 9, summary: null })).toBe('常驻 9 条')
    })
    it('a line with no title is named by its kind and employee', () => {
        expect(untitledLine('task', '橱窗编辑')).toBe('橱窗编辑的任务')
        expect(untitledLine('run', '')).toBe('定时运行')
        expect(untitledLine('whatever', 'X')).toBe('X的一件事')
    })
})

describe('hub source: recent events', () => {
    it('reads the newest page in one call (order=desc)', async () => {
        const ev = (id: number) => ({ id, type: 'line_opened', lineId: null, at: id, actor: 'user', data: {} })
        const all = Array.from({ length: 5000 }, (_, i) => ev(i + 1))
        const calls: string[] = []
        vi.stubGlobal('fetch', vi.fn(async (url: string) => {
            const u = new URL(url); calls.push(u.pathname + u.search)
            if (u.pathname !== '/api/v2/ops/events') return new Response(JSON.stringify(u.pathname.endsWith('/lines') ? { roots: [] } : { items: [] }))
            const items = all.slice(-Number(u.searchParams.get('limit'))).reverse()
            return new Response(JSON.stringify({ items, cursor: items.at(-1)!.id }))
        }))
        const s = createHubSource({ url: (p) => `http://hub${p}`, token: () => null })
        const first = await s.recentEvents(30)
        expect(first).toHaveLength(30)
        expect(first.map((e) => e.id).slice(0, 2)).toEqual([5000, 4999])
        const ev1 = calls.filter((c) => c.startsWith('/api/v2/ops/events'))
        expect(ev1).toEqual(['/api/v2/ops/events?order=desc&limit=30'])
        all.push(ev(5001))
        expect((await s.recentEvents(30))[0].id).toBe(5001)
    })
})

describe('hub source: an undone decision', () => {
    it('is open again even though the hub kept the old answer', async () => {
        fakeHub({
            'GET /api/v2/inbox': { items: [{ ...decision, status: 'open', payload: { ...decision.payload, answer: 'main' } }], nextCursor: null },
            'GET /api/v2/items': { items: [], nextCursor: null },
        })
        const h = await createHubSource({ url: (p) => `http://hub${p}`, token: () => null }).home()
        expect(h.now?.decision?.answer).toBeUndefined()
        expect(h.now?.decision?.options.map((o) => o.label)).toEqual(['用二楼', '用院子'])
    })
})

describe('helpers', () => {
    it('when() speaks in short Chinese', () => {
        expect(when(now - 10_000, now)).toBe('刚刚')
        expect(when(now - 5 * 60_000, now)).toBe('5 分钟前')
    })

    it('a schedule sentence turns into who, when and a cron', () => {
        const d = draftFromSentence('每周一 9 点，让店面设计师出上周的设计周报', [{ id: 'ds', name: '店面设计师', role: null, domains: 'Spaces', texture: 'rose', state: 'done', now: '', lastDelivery: null }])
        expect(d.employeeId).toBe('ds')
        expect(d.whenLine).toBe('每周一 09:00')
        expect(d.cron).toBe('0 9 * * 1')
        expect(draftFromSentence('每晚 11 点看评论', []).cron).toBe('0 23 * * *')
    })
})

describe('toTurns', () => {
    it('hides the injected memory block, shows the trigger as the user\'s ask, counts memories on the answer', () => {
        const msg = (id: string, role: string, text: string) => ({ id, role, text, from: null, createdAt: now, attachments: [] })
        const turns = toTurns([
            msg('1', 'user', '## 记忆（带上了 23 条，还有 8 条可查：用 memory_search）\n### 你：default\n- [原则] … <!-- m:mem_v1_852eed8e -->'),
            msg('2', 'line', '[trigger] line/00000000-0000-4000-8000-00000000c313 测试：请只回复一句「收到」'),
            msg('3', 'agent', '收到'),
            msg('4', 'line', '测试：再回一句「好的」'),
            msg('5', 'agent', '好的'),
            { ...msg('6', 'line', '另一条线问：要不要等？'), from: 'line-x' },
        ], 'e1')
        expect(turns.map((t) => [t.role, t.text])).toEqual([
            ['me', '测试：请只回复一句「收到」'],
            ['agent', '收到'],
            ['me', '测试：再回一句「好的」'],
            ['agent', '好的'],
            ['me', '另一条线问：要不要等？'],
        ])
        expect(turns[1].role === 'agent' && turns[1].memories).toBe(23)
        expect(turns[3].role === 'agent' && turns[3].memories).toBe(0)
    })
})

describe('hub source: maturity facet', () => {
    it('reads fact as 事实 (Radar 仓库 showed as 经验)', async () => {
        const e = (id: string, maturity: string) => ({ id, namespace: 'default', text: id, coordinates: { user: 'default' }, facets: { maturity: [{ value: maturity, confidence: 1 }] }, maturity, origin: 'agent', sourceRefs: [], version: 1, validFrom: now, validTo: null, status: 'active', tier: 'on_demand', pinned: false, support: 1, recallCount: 0, usedCount: 0, createdAt: now, updatedAt: now })
        for (const [maturity, label] of [['fact', '事实'], ['experience', '经验'], ['principle', '原则']]) {
            fakeHub({
                [`GET /api/v2/memory/${maturity}`]: { entry: e(maturity, maturity), versions: [], sources: [], recalls: { recalled: 0, used: 0 } },
                'GET /api/v2/employees': { items: [] },
            })
            expect((await createHubSource({ url: (p) => `http://hub${p}`, token: () => null }).memoryEntry(maturity)).facet).toBe(label)
        }
    })
})

describe('what one line sends another', () => {
    it('is shown without its address and without notes for the one who gets it', () => {
        const id = '00000000-0000-4000-8000-0000000fb0d8'
        expect(unwrapEnvelope(`[result] from 列两种常见的花 (employee/e1, line/${id}) line/${id} thread=${id} delivery=${id}\n【系统代交】它在对话里答了，没有自己交付。下面是它最后说的话。\n\n1. 玫瑰 2. 牡丹`)).toEqual(['1. 玫瑰 2. 牡丹'])
        expect(unwrapEnvelope(`[ask] from 去问主管 (employee/e1, line/${id}) line/${id} thread=${id}\n你在吗？\n(Answer with send kind=result thread=${id}.)`)).toEqual(['你在吗？'])
        expect(unwrapEnvelope(`[deliver] line/${id}\n做好了，见 line/x`)).toEqual(['做好了，见 line/x'])
    })
})

describe('lineStatusLine', () => {
    it('says the session dropped when a running line has none (not for resident lines)', () => {
        const sum = (kind: string, sid: string | null) => ({ employeeId: 'e1', paused: false, activeChildCount: 0, lastDelivery: null, line: { kind, status: 'running', currentSessionId: sid } }) as unknown as Parameters<typeof lineStatusLine>[0]
        expect(lineStatusLine(sum('clone', null))).toBe('断了，正在重新接上')
        expect(lineStatusLine(sum('clone', 's1'))).toBe('在做')
        expect(lineStatusLine(sum('main', null))).toBe('在做')
        // Quiet since its answer: the session was ended, nothing is broken. Handed over a moment ago: it starts.
        expect(lineStatusLine({ ...sum('clone', null), standing: { place: 'given' } })).toBe('答完了，等你说')
        const waits = { who: 'Matemind', what: '今晚上线', since: 1, until: 2 }
        expect((['doing', 'given'] as const).map((place) => lineStatusLine({ ...sum('clone', null), standing: { place, waits } }))).toEqual(['在等Matemind：今晚上线', '还没等到Matemind：今晚上线'])
        expect(lineStatusLine({ ...sum('clone', null), standing: { place: 'doing' } })).toBe('断了，正在重新接上')
        const opening = { ...sum('task', null), line: { kind: 'task', status: 'opening', currentSessionId: null } } as unknown as Parameters<typeof lineStatusLine>[0]
        expect(lineStatusLine({ ...opening, standing: { place: 'doing' } })).toBe('正在开工')
    })
})

describe('unwrapEnvelope (seen on line-main-e1)', () => {
    it('splits a batched round into the user\'s lines without routing heads', () => {
        const text = '[message] line/line-main-e1 thread=line-main-e1\n[user] [decision] a\n\n---\n\n[message] line/line-main-e1 thread=line-main-e1\n[user] [decision] a\n\n---\n\n[message] line/line-main-e1\n测试（部署分身 03:33）：请只回复一句收到'
        expect(unwrapEnvelope(text)).toEqual(['你定了：a', '你定了：a', '测试（部署分身 03:33）：请只回复一句收到'])
        expect(unwrapEnvelope('[trigger] line/0000c313 测试：只回「收到」')).toEqual(['测试：只回「收到」'])
        expect(unwrapEnvelope('普通的一句话')).toEqual(['普通的一句话'])
    })
})

describe('names a person reads', () => {
    it('「[decision] a」 reads the option words when the line\'s decision is known', () => {
        expect(unwrapEnvelope('[message] line/x thread=x\n[user] [decision] a', new Map([['a', '选 A']]))).toEqual(['你定了：选 A'])
    })
    it('waited() is a duration, not a time of day', () => {
        const now = Date.parse('2026-12-22T03:44:00+09:00')
        expect(waited(now - 5 * 60_000, now)).toBe('5 分钟')
        expect(waited(now - 62 * 60_000, now)).toBe('1 小时')
        expect(waited(now - 3 * 86_400_000, now)).toBe('3 天')
    })
})

describe('askTitle (item 3)', () => {
    it('the question is the title and the memory is the quote', () => {
        expect(askTitle('这条经验要升为原则吗？（9 次）', 'Acme 结账只在 build-vm 上跑…')).toEqual({ title: '这条经验要升为原则吗？（9 次）', context: 'Acme 结账只在 build-vm 上跑…' })
        expect(askTitle('两条说法相反', '留哪条？')).toEqual({ title: '留哪条？', context: '两条说法相反' })
        expect(askTitle('同一句？', '同一句？')).toEqual({ title: '同一句？' })
    })
})

describe('hub source: 我 › 记忆 with a domain memory decision (item 5)', () => {
    it('no employee on the decision: plain orb, and the domain names who asks', async () => {
        const ask = { ...decision, id: 'a1', lineId: null, employeeId: null, title: '这条经验要升为原则吗？（9 次）', payload: { ...decision.payload, source: 'memory:promote:m1' } }
        const entry = { id: 'm1', namespace: 'default', text: 'Acme 结账只在 build-vm 上跑', coordinates: { user: 'default', domain: 'acme' }, facets: { maturity: [{ value: 'experience', confidence: 1 }] }, maturity: 'experience', origin: 'agent', sourceRefs: [], version: 1, validFrom: now, validTo: null, status: 'active', tier: 'on_demand', pinned: false, support: 1, recallCount: 0, usedCount: 0, createdAt: now, updatedAt: now }
        fakeHub({
            'GET /api/v2/me': { name: 'sam', namespace: 'default', instance: 'v2', version: 'x' },
            'GET /api/v2/inbox': { items: [ask], nextCursor: null },
            'GET /api/v2/memory/m1': { entry, versions: [], sources: [], recalls: { recalled: 0, used: 0 } },
            'GET /api/v2/employees': { items: [] },
        })
        const m = await createHubSource({ url: (p) => `http://hub${p}`, token: () => null }).me()
        expect(m.memory.employeeId).toBeNull()
        expect(m.memory.asking).toBe(true)
        expect(m.memory.peek).toMatch(/^Acme 领域想让你定：这条经验要升为原则吗？/)
    })
})

describe('domainName ', () => {
    it('capitalizes a Latin name and leaves Chinese and cased names alone', () => {
        expect(domainName('acme')).toBe('Acme')
        expect(domainName('读书会')).toBe('读书会')
        expect(domainName('growth lab')).toBe('Growth lab')
        expect(domainName('Matemind')).toBe('Matemind')
    })
})

describe('lineTitle (「shop-ops」 on 运行情况)', () => {
    it('skips id-like titles and falls back to words, then to 「<employee>的<kind>」', () => {
        expect(isMachineTitle('shop-ops')).toBe(true)
        expect(isMachineTitle('key:shop-ops')).toBe(true)
        expect(isMachineTitle('main')).toBe(true)
        // The hub sends the kind when a line has no words at all.
        expect(isMachineTitle('session')).toBe(true)
        expect(lineTitle({ title: 'session' }, 'session', '主管')).toBe('主管的对话')
        expect(isMachineTitle('session 列表改版')).toBe(false)
        expect(isMachineTitle('读书会第一期')).toBe(false)
        expect(isMachineTitle('书讯 · 第 1 周')).toBe(false)
        expect(lineTitle({ title: 'shop-ops', brief: null, goal: null }, 'key', 'Book MKT')).toBe('Book MKT的常驻线')
        expect(lineTitle({ title: 'shop-ops', brief: '每天看读者的新留言', goal: null }, 'key', 'Book MKT')).toBe('每天看读者的新留言')
        expect(lineTitle({ title: '读书会第一期', brief: null, goal: null }, 'task', 'qh')).toBe('读书会第一期')
    })
})

describe('a line moved from v1 under a draft hold', () => {
    const link = { url: (p: string) => `http://hub${p}`, token: () => 't0' }

    it('keeps the order and the pins of the staff on the routes the hub had already', async () => {
        const sent: unknown[] = []
        vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit = {}) => { sent.push([init.method, new URL(url).pathname, JSON.parse(String(init.body))]); return new Response('{}', { status: 200 }) }))
        const hub = createHubSource(link)
        await hub.arrangeStaff({ ids: ['b', 'a'] }); await hub.arrangeStaff({ ids: [] }); await hub.arrangeStaff({ id: 'a', pinned: true })
        expect(sent).toEqual([['POST', '/api/employees/order', { ids: ['b', 'a'] }], ['POST', '/api/employees/order', { ids: [] }], ['PATCH', '/api/employees/a', { pinned: true }]])
    })
    it('reads 暂停：从旧系统迁来，还没继续 on the item page and in 运行情况; a plain draft stays 先记下', async () => {
        const moved = { ...summary('L1', 'opening', '四大主线总路线图'), paused: true, pauseReason: 'draft' }
        const sp = spec('L1', { employeeId: 'e1', legacyRef: 'v1:item:1' })
        fakeHub({
            'GET /api/v2/items/L1': { item: moved, tree: { line: moved.line, spec: sp, paused: true, pauseReason: 'draft', children: [] }, deliveries: [], injectedMemories: [] },
            'GET /api/v2/inbox': { items: [], nextCursor: null },
            'GET /api/v2/ops': { lines: { active: 0, paused: 1, blocked: 0, stuck: 0 }, queue: { pending: 0, oldestPendingMs: null, uncertain: 0 }, accounts: [], machines: [], heals24h: 0, ruleHits24h: [] },
            'GET /api/v2/ops/lines': { roots: [{ line: moved.line, spec: sp, paused: true, pauseReason: 'draft', children: [] }] },
        })
        const s = createHubSource(link)
        expect((await s.item('L1')).status).toBe('暂停：从旧系统迁来，还没继续')
        expect((await s.runtime()).tree[0]!.now).toBe('暂停：从旧系统迁来，还没继续')
    })
})

describe('titles, roles and handing over', () => {
    it('cleans the wrapping of titles moved from the old system', () => {
        expect(cleanTitle('【大重构：在新分支做出一个新版本，验证通过后切换】')).toBe('大重构：在新分支做出一个新版本，验证通过后切换')
        expect(cleanTitle('【调研 + 设计方案任务，这一期不改代码】Matemind（产品名，线上 example.co…')).toBe('调研 + 设计方案任务：Matemind')
        expect(cleanTitle('【已合并到 https://example.com/x】圣诞比赛复盘')).toBe('圣诞比赛复盘')
        expect(cleanTitle('官网落地页转化率优化')).toBe('官网落地页转化率优化')
    })
    it('reads the whole role behind a cut one, so an edit does not lose its end', () => {
        expect(wholeRole('我管很多…', '# 甲\n- 我是谁：我管很多事，还有别的。')).toBe('我管很多事，还有别的。')
        expect(wholeRole('我管很多…', '没有这一行')).toBe('我管很多…')
        expect(wholeRole(null, '')).toBeNull()
    })
    it('handed: the owner changed and the parent line did not', async () => {
        const card = (id: string) => ({ id, name: id, avatar: null, role: null, machineId: null, mainLineId: `main-${id}`, state: 'paused', domains: [], residentUsed: 0, residentLimit: 20, latestMemory: null, openItems: 0 })
        const held = (id: string, owner: string, parentId: string | null) => ({ ...summary(id, 'opening', id, owner), line: line(id, 'opening', { parentId }), paused: true, pauseReason: 'draft', legacyRef: 'v1' })
        vi.stubGlobal('fetch', vi.fn(async (url: string) => new Response(JSON.stringify(new URL(url).pathname.endsWith('/item-groups') ? { items: [] } : new URL(url).pathname.endsWith('/employees')
            ? { items: [card('a'), card('b')] } : { items: [held('same', 'a', 'main-a'), held('moved', 'b', 'main-a'), held('alone', 'b', null)], nextCursor: null }), { status: 200, headers: { 'content-type': 'application/json' } })))
        const { items } = await createHubSource({ url: (p) => `http://hub${p}`, token: () => null }).items()
        expect(items.map((i) => i.handed)).toEqual([undefined, true, undefined])
    })
    it('a noted item with an owner is assigned, not messaged; taking it back holds it as a draft again', async () => {
        const sent: { path: string; body: unknown }[] = []
        const noted = { ...summary('L9', 'opening', '【订蛋糕】', 'e9'), standing: { place: 'none', out: 'noted' }, paused: true, pauseReason: 'draft' }
        vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
            const path = new URL(url).pathname.replace(API_V2_BASE, '')
            if (init?.method === 'POST') sent.push({ path, body: JSON.parse(String(init.body)) })
            return new Response(JSON.stringify(path === '/items/L9' ? { item: noted, tree: { line: line('L9', 'opening'), spec: spec('L9'), paused: true, children: [] }, deliveries: [], injectedMemories: [] } : { ok: true, item: noted, line: line('L9', 'opening') }), { status: 200, headers: { 'content-type': 'application/json' } })
        }))
        const s = createHubSource({ url: (p) => `http://hub${p}`, token: () => null })
        await s.dispatch({ text: '订蛋糕', employeeId: 'e1', attachments: [], itemId: 'L9' })
        expect(sent).toMatchObject([{ path: '/items/L9/assign', body: { employeeId: 'e1' } }])
        expect(sent[0].body).not.toHaveProperty('note')
        sent.length = 0
        noted.pauseReason = null as never // the assign let go of the draft hold
        await s.takeBackItem('L9', 'e9', 'draft')
        expect(sent).toMatchObject([{ path: '/items/L9/assign', body: { employeeId: 'e9' } }, { path: '/lines/L9/update', body: { op: 'pause', reason: 'draft' } }])
        // On trial the hold is still there: no second one. Handed over before: no hold of its own.
        for (const [now, hold] of [['migrated', 'migrated'], ['trial', null]] as const) {
            sent.length = 0
            noted.pauseReason = now
            await s.takeBackItem('L9', 'e9', hold)
            expect(sent.map((x) => x.path)).toEqual(['/items/L9/assign'])
        }
    })
    it('taking back 记下 asks for discard, and a thing that is gone already is fine', async () => {
        let status = 200
        const sent: unknown[] = []
        vi.stubGlobal('fetch', vi.fn(async (_: string, init?: RequestInit) => { sent.push(JSON.parse(String(init?.body))); return new Response(JSON.stringify({ ok: status === 200, code: status === 404 ? 'not_found' : 'invalid_transition', message: '这件事后来动过了' }), { status, headers: { 'content-type': 'application/json' } }) }))
        const s = createHubSource({ url: (p) => `http://hub${p}`, token: () => null })
        await s.discardNote('L9')
        expect(sent).toMatchObject([{ op: 'discard' }])
        status = 404
        await s.discardNote('L9')
        status = 409
        await expect(s.discardNote('L9')).rejects.toThrow('这件事后来动过了')
    })
})

describe('hub source: the memory page', () => {
    const link = { url: (p: string) => `http://hub${p}`, token: () => null }
    const entry = (id: string, extra: Record<string, unknown> = {}) => ({
        id, namespace: 'default', text: '规矩', coordinates: { user: 'default' }, facets: { maturity: [{ value: 'fact', confidence: 1 }] }, maturity: 'fact', origin: 'agent',
        sourceRefs: ['legacy:v1:x'], version: 1, validFrom: now, validTo: null, status: 'active', tier: 'on_demand', pinned: false, support: 2, recallCount: 4, usedCount: 0, createdAt: now, updatedAt: now, ...extra,
    })

    it('lists a whole stage without a query; 停用 is archived and superseded', async () => {
        const calls = fakeHub({ 'GET /api/v2/memory/search': { hits: [{ entry: entry('m1', { status: 'superseded' }), score: 0, via: [] }], total: 1 }, 'GET /api/v2/employees': { items: [] } })
        const r = await createHubSource(link).memorySearch('', { stage: 'stopped' })
        const url = new URL(calls.find((c) => c.url.includes('/memory/search'))!.url, 'http://hub')
        expect(Object.fromEntries(url.searchParams)).toEqual({ status: 'archived,superseded', limit: '2000' })
        expect(r.groups[0].entries[0]).toMatchObject({ stage: 'stopped', replaced: true, uses: '被新的一条取代了', facet: '事实' })
    })

    it('an edited memory is one entry: its old versions are not listed, a memory replaced by another one is', async () => {
        const v = (id: string, version: number, status: string, at: number, text = id) => entry(id, { version, status, text, updatedAt: at })
        const got = (id: string, versions: ReturnType<typeof entry>[]) => ({ entry: versions.find((x) => x.id === id), versions, sources: [], recalls: { recalled: 0, used: 0 } })
        // a: edited once, a2 in use. b: edited and taken back, b1 in use. c: merged into another memory. d: edited, then stopped.
        const a = [v('a1', 1, 'superseded', 5), v('a2', 2, 'active', 5)], b = [v('b1', 1, 'active', 6), v('b2', 2, 'archived', 6)], c = [v('c1', 1, 'superseded', 7)], d = [v('d1', 1, 'superseded', 3), v('d2', 2, 'archived', 8)]
        const stopped = [a[0], b[1], c[0], ...d]
        fakeHub({
            'GET /api/v2/memory/search': { hits: stopped.map((e) => ({ entry: e, score: 0, via: [] })), total: 5 }, 'GET /api/v2/employees': { items: [] },
            'GET /api/v2/memory/stages': { candidate: 0, active: 2, stopped: 5, nightly: [] },
            ...Object.fromEntries([a, b, c, d].flatMap((chain) => chain.map((e) => [`GET /api/v2/memory/${e.id}`, got(e.id, chain)]))),
        })
        const s = createHubSource(link)
        expect((await s.memorySearch('', { stage: 'stopped' })).groups.flatMap((g) => g.entries.map((e) => e.id))).toEqual(['c1', 'd2'])
        expect((await s.memoryStages()).stopped).toBe(2)
        // A link to an old version leads to the memory; after an edit was taken back, the text in use is the current one.
        expect((await s.memoryEntry('a1')).id).toBe('a2')
        expect((await s.memoryEntry('b2')).versions.map((x) => [x.text, x.current])).toEqual([['b2', false], ['b1', true]])
    })

    it('does not say an entry started when the hub left it superseded', async () => {
        fakeHub({ 'PATCH /api/v2/memory/m1': { ok: true, entry: entry('m1', { status: 'superseded' }) } })
        await expect(createHubSource(link).editMemory('m1', { status: 'active' } as never)).rejects.toMatchObject({ message: '它已经被新的一条取代了' })
    })
})

describe('what the user picked, and work after a hand-over', () => {
    it('an answer the system queued for the user reads as theirs, in a few words', () => {
        const t = toTurns([{ id: 'd', role: 'system', text: '[user] [decision] 问题：写哪种风格？选好后我再动笔。\n下面选一个。\n你的决定：现代诗（推荐：自由；代价：不讲格律）（b）', createdAt: 1, attachments: [] }], 'e1')
        expect(t).toMatchObject([{ role: 'me', text: '写哪种风格？\n我定了：现代诗' }])
        expect(unwrapEnvelope('[user] 《咖啡店起名》我定了：用哪个名字？ → 半窗山色。')).toEqual(['用哪个名字？\n我定了：半窗山色'])
        expect(unwrapEnvelope('[user] 《汇总：系列《纸灯笼》3 部已写完》我定了：定哪个？ → 先给我看图')).toEqual(['定哪个？\n我定了：先给我看图'])
        expect(unwrapEnvelope('[user] 《方案》我定了：先放一放，下周再看')).toEqual(['《方案》我定了：先放一放，下周再看'])
    })
    it('what was handed in without a report can be read whole; said in the answer already, it is not shown twice', () => {
        const m = (id: string, role: string, text: string, createdAt: number) => ({ id, role, text, createdAt, attachments: [] })
        const items = [m('q1', 'user', '列三种树', 10), m('a1', 'agent', '已交回上游。', 30), m('q2', 'user', '谢谢', 40)], given = (text: string) => toTurns(items, 'e1', undefined, undefined, [], [{ id: 'd', text, at: 20 }]).map((t) => [t.id, t.text])
        expect(given('松树：四季常青。\n柳树：长在水边。')).toEqual([['q1', '列三种树'], ['a1', '已交回上游。'], ['given:d', '松树：四季常青。\n柳树：长在水边。'], ['q2', '谢谢']])
        items[1] = m('a1', 'agent', '三种：\n- 松树：四季常青\n- 柳树：长在水边', 30)
        expect(given('松树：四季常青。\n柳树：长在水边。')).toHaveLength(3)
    })
    it('an open item that is older than the whole list goes stays in it', async () => {
        const page = (items: object[]) => new Response(JSON.stringify({ items, nextCursor: null }), { headers: { 'content-type': 'application/json' } })
        vi.stubGlobal('fetch', vi.fn(async (url: string) => (url.includes('/items?') ? page(url.includes('status=active') ? [summary('new', 'running', '新的'), summary('old', 'delivered', '旧的')] : [summary('new', 'running', '新的')]) : page([]))))
        expect((await createHubSource({ url: (p: string) => `http://hub${p}`, token: () => null }).items()).items.map((i) => i.id)).toEqual(['new', 'old'])
    })
    it('in the list: working, answered and working again after the hand-over are told apart', async () => {
        const stuck = { why: 'quiet', since: Date.now() - 40.5 * 60_000, lineId: 'helper' }
        const row = (id: string, status: string, place?: string, more: object = {}) => ({ ...summary(id, status, id), employeeId: 'e1', activeChildCount: 0, line: { ...line(id, status), kind: 'clone', currentSessionId: 's' }, standing: place ? { place, ...more } : undefined })
        fakeHub({ 'GET /api/v2/items': { items: [row('works', 'running', 'doing'), row('answered', 'running', 'given'), row('again', 'delivered', 'doing'), row('done', 'delivered', 'given'), row('hangs', 'delivered', 'stuck', { stuck }), row('asks', 'delivered', 'ask', { stuck }), row('nobody', 'opening', 'stuck', { stuck: { ...stuck, why: 'unopened' } }), row('older hub', 'running')], nextCursor: null }, 'GET /api/v2/employees': { items: [] }, 'GET /api/v2/item-marks': { items: [] } })
        const got = (await createHubSource({ url: (p: string) => `http://hub${p}`, token: () => null }).items()).items
        expect(Object.fromEntries(got.map((i) => [i.id, `${i.side}, ${i.state}, ${i.status}`]))).toEqual({
            works: 'team, busy, 在做', answered: 'given, wait, 答完了，等你说', again: 'team, busy, 在接着做', done: 'given, wait, 交了，等你看', hangs: 'stuck, stuck, 卡住 40 分钟了', asks: 'ask, wait, 等你定，也卡住 40 分钟了', nobody: 'stuck, stuck, 交出去了，还没人开工', 'older hub': 'team, busy, 在做',
        })
        expect(got.find((i) => i.id === 'asks')!.hangs).toMatchObject({ line: 'helper', why: 'quiet' })
    })
    it('a report stands with the answer of the question it was written for, also when no link names it', () => {
        const m = (id: string, role: string, text: string, createdAt: number) => ({ id, role, text, createdAt, attachments: [] })
        const items = [m('q1', 'user', '起三个名字', 10), m('a1', 'agent', '起好了，报告在 Matemind 里', 30), m('q2', 'user', '第二个再短一点', 40), m('a2', 'agent', '改好了', 60), m('q3', 'user', '谢谢', 70)]
        const reports = (at: number[]) => toTurns(items, 'e1', undefined, undefined, [{ id: 'R', title: '咖啡店起名', at }]).flatMap((t) => (t.role === 'agent' ? t.blocks.map(() => t.id) : []))
        expect(reports([20])).toEqual(['a1'])
        expect(reports([20, 50])).toEqual(['a1', 'a2'])
        expect(reports([25, 26])).toEqual(['a1'])
        expect(reports([80])).toEqual([])
    })
    it('busy after it handed in: the last question says 在做了 and can be stopped', async () => {
        const it2 = { ...summary('L-new', 'delivered', '写诗'), line: { ...line('L-new', 'delivered'), kind: 'clone', parentId: 'L-main', rootId: 'L-main' } }
        const said = (id: string, more: object = {}) => ({ id, lineId: 'L-new', sessionId: 's', roundId: 'r', role: 'user', from: null, text: id, attachments: [], createdAt: 1, ...more })
        const hub = (busy: boolean, items: object[] = [said('q')]) => fakeHub({
            'GET /api/v2/items/L-new': { item: it2, tree: { line: it2.line, spec: spec('L-new'), paused: false, pauseReason: null, children: [] }, deliveries: [], injectedMemories: [] },
            'GET /api/v2/lines/L-new/messages': { items, hasMore: false, busy },
            'GET /api/v2/inbox': { items: [], nextCursor: null }, 'GET /api/v2/employees': { items: [] },
        })
        const open = () => createHubSource({ url: (p: string) => `http://hub${p}`, token: () => null }).conversation('L-new')
        hub(true); expect(await open()).toMatchObject({ busy: true, turns: [{ role: 'me' }, { role: 'agent', thinking: true }] })
        hub(false); const c = await open(); expect(c.busy).toBeUndefined(); expect(c.turns).toHaveLength(1)
        // Words said meanwhile wait behind it: what runs still says so, on its own question.
        hub(true, [said('q'), said('q2', { waiting: true }), said('q3', { waiting: true })]); expect((await open()).turns.map((t) => t.id)).toEqual(['q', 'thinking', 'q2', 'q3'])
    })
    it('how an answer came about stands with its last words, also when those are what was handed in; what runs stands with 在做', async () => {
        const it2 = { ...summary('L-new', 'delivered', '写诗'), line: { ...line('L-new', 'delivered'), kind: 'clone', parentId: 'L-main', rootId: 'L-main' } }
        const m = (id: string, role: string, text: string, createdAt: number) => ({ id, lineId: 'L-new', sessionId: 's', roundId: null, role, from: null, text, attachments: [], createdAt })
        const w = (roundId: string, since: number, until: number | null) => ({ roundId, since, until, steps: [{ at: since, tool: 'WebSearch', about: roundId, done: true }] })
        const hub = (work: object[], busy: boolean) => fakeHub({
            'GET /api/v2/items/L-new': { item: it2, tree: { line: it2.line, spec: spec('L-new'), paused: false, pauseReason: null, children: [] }, injectedMemories: [],
                deliveries: [{ id: 'd1', namespace: 'default', commandId: 'c', lineId: 'L-new', toLineId: null, kind: 'result', status: 'ok', verdict: null, text: '完整的一段，回答里没有说过', reportId: null, links: [], memories: [], fromSessionId: null, fromBindingVersion: null, sourceRef: null, queueId: null, late: false, acceptance: 'n/a', createdAt: 9_000, decidedAt: null }] },
            'GET /api/v2/lines/L-new/messages': { items: [m('q1', 'user', '一', 1_000), m('a1', 'agent', '好了', 8_000), m('q2', 'user', '二', 20_000)], hasMore: false, busy, work },
            'GET /api/v2/inbox': { items: [], nextCursor: null }, 'GET /api/v2/employees': { items: [] },
        })
        hub([w('r1', 1_000, 9_500), w('r2', 20_000, null)], true)
        const c = await createHubSource({ url: (p: string) => `http://hub${p}`, token: () => null }).conversation('L-new')
        expect(c.turns.map((t) => [t.id, t.role === 'agent' ? t.work?.steps[0]!.about : undefined])).toEqual([['q1', undefined], ['a1', undefined], ['given:d1', 'r1'], ['q2', undefined], ['thinking', 'r2']])
    })
})

describe('the item of a conversation', () => {
    const link = { url: (p: string) => `http://hub${p}`, token: () => null }
    const open = async (id: string, kind: string, parentId: string, rootId: string) => {
        const it = { ...summary(id, 'opening', '旧系统迁来的事'), line: { ...line(id, 'opening'), kind, parentId, rootId } }
        fakeHub({
            [`GET /api/v2/items/${id}`]: { item: it, tree: { line: it.line, spec: spec(id), paused: true, pauseReason: 'draft', children: [] }, deliveries: [], injectedMemories: [] },
            [`GET /api/v2/lines/${id}/messages`]: { items: [], hasMore: false },
            'GET /api/v2/inbox': { items: [], nextCursor: null },
        })
        return (await createHubSource(link).conversation(id)).itemId
    }
    // 继续 on a moved item released the main line of its employee: the page took the root for the item.
    it('is the line itself, also when it hangs under an employee main line', async () => { expect(await open('L-task', 'task', 'L-main', 'L-main')).toBe('L-task') })
    it('is the clone itself when the user handed it out: it stands right under the main line of its employee', async () => {
        const it = { ...summary('L-new', 'opening', '把新事核对一下'), line: { ...line('L-new', 'opening'), kind: 'clone', parentId: 'L-main', rootId: 'L-main' } }
        fakeHub({
            'GET /api/v2/items/L-new': { item: it, tree: { line: it.line, spec: spec('L-new'), paused: true, pauseReason: 'trial', children: [] }, deliveries: [], injectedMemories: [] },
            'GET /api/v2/lines/L-new/messages': { items: [], hasMore: false },
            'GET /api/v2/inbox': { items: [], nextCursor: null },
            'GET /api/v2/employees': { items: [{ id: 'e1', name: '阿树', avatar: null, role: null, machineId: null, mainLineId: 'L-main', state: 'paused', domains: [], residentUsed: 0, residentLimit: 20, latestMemory: null, openItems: 0 }] },
        })
        expect((await createHubSource(link).conversation('L-new')).itemId).toBe('L-new')
    })
    it('is the line a helper works for', async () => { expect(await open('L-clone', 'clone', 'L-task', 'L-main')).toBe('L-task') })
})

describe('employee settings', () => {
    let there: boolean | null = true
    const hub = (identity: () => Response) => {
        const put: unknown[] = [], patched: unknown[] = []
        const json = (x: unknown, status = 200) => new Response(JSON.stringify(x), { status, headers: { 'content-type': 'application/json' } })
        vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
            const path = new URL(url).pathname
            if (init?.method === 'PUT') { put.push(JSON.parse(String(init.body))); return json({ ok: true }) }
            if (path === '/api/employees/e1') return json({ employee: { machineId: 'm1', directory: '/work/e1', agent: 'claude', model: null, timezone: 'Asia/Tokyo' } })
            if (path === '/api/employees/e1/identity') return identity()
            if (path === '/api/employees/e1/metrics') return json({ metrics: { corrections: { count: 2 } } })
            if (path.endsWith('/paths/exists')) return there === null ? json({ error: 'offline' }, 500) : json({ exists: Object.fromEntries((JSON.parse(String(init?.body)) as { paths: string[] }).paths.map((x) => [x, there])) })
            if (init?.method === 'PATCH') { patched.push(JSON.parse(String(init.body))); return json({ ok: true, card: {} }) }
            if (path === '/api/machines') return json({ machines: [{ id: 'm1', metadata: { host: 'mini.local' } }] })
            if (path === `${API_V2_BASE}/reports`) return json({ items: [{ id: 'r1', updatedAt: Date.now() }, { id: 'r2', updatedAt: Date.now() - 40 * 86_400_000 }], nextCursor: null })
            return json({ card: {}, identity: { soul: 'copy', agents: 'copy2' }, items: [], recentMemories: [], issues: [{ id: 'i1', text: '刷两次才出图', count: 3, updatedAt: Date.now() }] })
        }))
        return { put, patched, s: createHubSource({ url: (p) => `http://hub${p}`, token: () => null }) }
    }
    const live = (soul: string) => () => new Response(JSON.stringify({ soul, agents: 'a' }), { status: 200 })

    it('reads the files through their machine, and says when they can be written', async () => {
        const c = await hub(live('live')).s.employeeConfig('e1')
        expect(c).toMatchObject({ machine: 'mini.local', model: null, directory: '/work/e1', timezone: 'Asia/Tokyo', filesOpen: true, files: { soul: 'live' }, month: { delivered: 1, corrected: 2 } })
        expect(c.issues).toMatchObject([{ text: '刷两次才出图', count: 3 }])
        const away = await hub(() => new Response(JSON.stringify({ error: '机器不在线' }), { status: 503 })).s.employeeConfig('e1')
        expect(away).toMatchObject({ filesOpen: false, files: { soul: 'copy', agents: 'copy2' } })
    })

    it('a new folder is checked on its machine: refused when it is not there, said when nobody could look; 撤回 is not checked', async () => {
        const set = async (is: boolean | null, directory: string, back?: boolean) => { there = is; const h = hub(live('x')); return { r: await h.s.setEmployeeSetup('e1', { directory }, back).catch((e: Error) => e.message), patched: h.patched } }
        expect(await set(true, '/work/a')).toEqual({ r: undefined, patched: [{ directory: '/work/a' }] })
        expect(await set(false, '/work/a')).toEqual({ r: '那台机器上没有这个目录', patched: [] })
        expect(await set(null, '/work/a')).toEqual({ r: { unchecked: true }, patched: [{ directory: '/work/a' }] })
        expect((await set(true, '~/work/a')).r).toEqual({ unchecked: true })
        expect(await set(false, '/work/old', true)).toEqual({ r: undefined, patched: [{ directory: '/work/old' }] })
    })

    it('says when there are more reports than it lists', async () => {
        expect((await hub(live('x')).s.employeeConfig('e1')).month.more).toBe(false)
    })

    it('does not write over a file that changed since the edit began', async () => {
        const same = hub(live('old')); await same.s.saveIdentity('e1', 'soul', 'new', 'old')
        expect(same.put).toEqual([{ file: 'soul', content: 'new' }])
        const moved = hub(live('someone else')); await expect(moved.s.saveIdentity('e1', 'soul', 'new', 'old')).rejects.toThrow('刚被别处改过')
        expect(moved.put).toEqual([])
    })
})

describe('splitFiles: the list of files after the words', () => {
    it('takes the list off the text and reads name and size; words without a list stay as they are', async () => {
        const { splitFiles } = await import('./hub')
        expect(splitFiles('照这张改\n\nAttachments:\n- 改稿 v2.webp (image/webp, 24910 bytes): /Users/me/att_1-改稿 v2.webp · /api/v2/attachments/att_1\n- a.txt (text/plain;charset=utf-8, 1 bytes): /p · /u')).toEqual(['照这张改', [{ name: '改稿 v2.webp', size: '24 KB', url: '/api/v2/attachments/att_1' }, { name: 'a.txt', size: '1 KB' }]])
        expect(splitFiles('看看 Attachments: 这个词')).toEqual(['看看 Attachments: 这个词', []])
    })
})

describe('toTurns: words that wait', () => {
    it('are the last thing said; a decision that waits is no page', async () => {
        const { toTurns } = await import('./hub'), m = (id: string, text: string) => ({ id, role: 'user', text, createdAt: 1, attachments: [], waiting: true })
        expect(toTurns([m('a', '《方案》我定了：用哪个？ → 甲'), m('b', '按钮只留一个')], 'e')).toEqual([{ id: 'b', role: 'me', text: '按钮只留一个', files: [], waiting: true }])
    })
})

describe('where a row of the inbox leads', () => {
    it('only a card about a line that hangs offers 放开它', async () => {
        const { toInbox } = await import('./hub')
        const of = (ruleKey: string, lineId: string | null) => toInbox({ id: 'i', kind: 'fault', title: 't', lineId, employeeId: 'e', status: 'open', count: 1, createdAt: 1, updatedAt: 1, payload: { ruleKey, target: 'line:l1', detail: 'd' } } as never).release
        expect([of('patrol.stuck', 'l1'), of('patrol.queue_wait', 'l1'), of('patrol.stuck', null), of('watch.machine_offline', 'l1')]).toEqual(['l1', 'l1', undefined, undefined])
    })
    it('the card of a schedule opens its newest bad run, or the schedule when that never came up; the count is in its title', async () => {
        const { toInbox } = await import('./hub')
        const card = (lineId: string | null) => toInbox({ id: 'i', kind: 'fault', title: '连续 3 次出问题：定时「巡检」没做成', lineId, employeeId: 'e', status: 'open', count: 3, dedupeKey: 'rule:watch.run_watchdog:schedule:s1', createdAt: 1, updatedAt: 1, payload: { ruleKey: 'watch.run_watchdog', target: 'run:r', detail: 'd' } } as never)
        expect(card('l1')).toMatchObject({ to: { kind: 'item', id: 'l1' }, say: '连续 3 次出问题：定时「巡检」没做成', schedule: 's1' })
        expect(card(null).to).toEqual({ kind: 'schedule', id: 's1' })
    })
    it('a hand-in: its item at the newest answer, not the page of the report it named; a daily one keeps its report', async () => {
        const { toInbox } = await import('./hub')
        const row = (kind: string, payload: object) => toInbox({ id: 'i', kind, title: 't', lineId: 'l1', employeeId: 'e', status: 'open', count: 1, createdAt: 1, updatedAt: 1, payload } as never).to
        expect(row('delivery', { deliveryId: 'd', reportId: 'r-first', excerpt: '第一份' })).toEqual({ kind: 'item', id: 'l1' })
        expect(row('digest', { digest: 'morning', reportId: 'r-day', stats: {} })).toEqual({ kind: 'item', id: 'l1', report: 'r-day' })
    })
})

describe('noAnswer: what the agent wrote in the place of an answer', () => {
    it('says why in words, with the time it works again', async () => {
        const { noAnswer, toTurns } = await import('./hub')
        expect(noAnswer('Failed to authenticate: this login reached its time limit. Run `claude auth login`')).toBe('员工用的 Claude 账号登录过期了，要重新登录')
        expect(noAnswer("You've hit your weekly limit · resets Dec 24, 11am (Asia/Tokyo)")).toBe('员工用的 Claude 账号额度用完了，12/24 11:00 恢复')
        expect(noAnswer("You've hit your weekly limit · resets Dec 24 at 12am (Asia/Tokyo)")).toBe('员工用的 Claude 账号额度用完了，12/24 0:00 恢复')
        expect(noAnswer('API Error: 529 overloaded')).toBe('Claude 那边太忙，没接上')
        expect(noAnswer("There's an issue with the selected model (claude-opus-5-6). It may not exist or you may not have access to it.")).toBe('员工用的 Claude 账号用不了 Opus 5.6')
        expect(noAnswer('something new', true)).toBe('Claude 那边出错了')
        const { needsAnother } = await import('./hub')
        for (const [raw, says, other] of [
            ["Codex failed: You've hit your usage limit. Try again later.", '员工用的 Codex 账号额度用完了', true],
            ['Codex failed: unexpected status 401 Unauthorized', '员工用的 Codex 账号登录过期了，要重新登录', true],
            ["Codex failed: The 'gpt-6.3-astra' model is not supported when using Codex with a ChatGPT account.", '员工用的 Codex 账号用不了 GPT-6.3 Astra', true],
            ["Gemini failed: the 'gemini-helium-low' model is not available", '员工用的 Gemini 账号用不了 Gemini Helium（低）', true],
            ['Gemini prompt failed: Rate limit exceeded. Please wait before sending more requests.', 'Gemini 那边太忙，没接上', false],
            ['Gemini prompt failed: Authentication failed. Please check your credentials', '员工用的 Gemini 账号登录过期了，要重新登录', true],
            ['Gemini response timed out and this turn was canceled. Please retry.', '和 Gemini 的连接断了', false],
            ['API Error: 500', 'Claude 那边出错了', false],
        ] as const) expect([raw, noAnswer(raw, true), needsAnother(raw)]).toEqual([raw, says, other])
        expect(noAnswer('查到了：API Error: 529 是对方太忙')).toBeNull()
        const [t] = toTurns([{ id: '1', role: 'agent', text: 'API Error: 500', createdAt: 1, attachments: [] }], 'e')
        expect(t).toMatchObject({ text: '', raw: 'API Error: 500', error: 'Claude 那边出错了', state: 'stuck' })
    })
    it('another employee is named', async () => {
        const { toTurns } = await import('./hub')
        expect(toTurns([{ id: '1', role: 'line', from: 'l9', fromEmployeeId: 'e9', text: '做完了', createdAt: 1, attachments: [] }], 'e', undefined, new Map([['e9', '店面设计师']]))[0]).toMatchObject({ role: 'me', from: '店面设计师', text: '做完了' })
    })
})

describe('a long dialogue, part by part', () => {
    it('joins the parts, reads on over a part without words, and keeps them when new words come', async () => {
        const m = (id: string, waiting?: boolean) => ({ id, role: 'user', text: id, createdAt: 1, attachments: [], ...(waiting ? { waiting } : {}) })
        let newest = { items: [m('3'), m('4'), m('w', true)], hasMore: true, before: 'p2' }
        const parts: Record<string, unknown> = { p2: { items: [], hasMore: true, before: 'p1' }, p1: { items: [m('1'), m('2')], hasMore: false, before: null } }, asked: (string | null)[] = []
        vi.stubGlobal('fetch', async (url: string) => {
            const u = new URL(url)
            if (u.pathname.endsWith('/messages')) { const b = u.searchParams.get('before'); asked.push(b); return new Response(JSON.stringify(b ? parts[b] : newest)) }
            return new Response('{}', { status: 404 })
        })
        const s = createHubSource({ url: (p) => `http://hub${p}`, token: () => null }), ids = async () => { const c = await s.conversation('l'); return [c.turns.map((t) => t.id).join(), !!c.earlier] }
        expect(await ids()).toEqual(['3,4,w', true])
        await s.earlier('l')
        expect(asked).toEqual([null, 'p2', 'p1'])
        expect(await ids()).toEqual(['1,2,3,4,w', false])
        newest = { items: [m('4'), m('5')], hasMore: true, before: 'p3' }
        s.follow.hint({ type: 'message', lineId: 'l', messageId: '5' })
        expect(await ids()).toEqual(['1,2,3,4,5', false])
        vi.unstubAllGlobals()
    })
})

describe('refusalWords', () => {
    it('keeps the half the user can read, and says the trial in one way', async () => {
        const { refusalWords } = await import('./hub')
        expect(refusalWords('试用冻结期，确认放开前不起会话', 'The instance is frozen for the trial; the line stays paused.')).toBe('还在试用，员工先都暂停着，等你放开')
        expect(refusalWords('这件你已经定过了。', '先撤回')).toBe('这件你已经定过了（先撤回）')
        expect(refusalWords('Line is closed.', '这件事关了')).toBe('这件事关了')
    })
})

describe('关闭 and 重启 are the one pair', () => {
    it('what 归档 put away before and nobody closed reads as closed; 重启 opens it and lets every mark go', async () => {
        const mark = (lineId: string) => ({ lineId, pinnedAt: null, archivedAt: 1, snoozedUntil: null })
        const calls = fakeHub({ [`GET ${API_V2_BASE}/items`]: { items: [summary('L1', 'delivered', '交了的'), summary('L2', 'closed', '关了的'), summary('L3', 'delivered', '别的')], nextCursor: null }, [`GET ${API_V2_BASE}/item-marks`]: { items: [mark('L1'), mark('L2')] }, [`POST ${API_V2_BASE}/lines/L1/update`]: { ok: true, line: summary('L1', 'running', '交了的').line }, [`POST ${API_V2_BASE}/item-marks`]: { items: [] } })
        const s = createHubSource({ url: (p) => p, token: () => null })
        expect((await s.items()).items.map((i) => [i.id, i.side])).toEqual([['L1', 'done'], ['L2', 'done'], ['L3', 'given']])
        await s.reopenItem('L1', 'r1')
        expect(calls.filter((c) => c.method === 'POST').map((c) => c.body)).toEqual([{ op: 'reopen', requestId: 'r1' }, { lineIds: ['L1'], archived: false, snoozedUntil: null, seen: null }])
    })
})

describe('一件事 in several hands', () => {
    const source = () => createHubSource({ url: (p) => p, token: () => null }), group = { id: 'g1', title: '官网改版', lineIds: ['L1', 'L2'], summaryLineId: null, createdAt: now, closedAt: null }
    const answer = (status: number, body: unknown = {}) => vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify(body), { status })))

    it('a hub from before has no such list: null, and no error; a real fault is one', async () => {
        answer(501); expect(await source().groups()).toBeNull()
        answer(404); expect(await source().groups()).toBeNull()
        answer(500); await expect(source().groups()).rejects.toThrow()
    })
    it('every item says which one it is in, and whether its result is with the user', async () => {
        const items = { items: [summary('L1', 'delivered', '首页'), summary('L2', 'running', '文案'), summary('L3', 'closed', '别的')], nextCursor: null }
        fakeHub({ [`GET ${API_V2_BASE}/items`]: items, [`GET ${API_V2_BASE}/item-groups`]: { items: [group] } })
        expect((await source().items()).items.map((i) => [i.group?.id ?? i.group, i.handedIn])).toEqual([['g1', true], ['g1', undefined], [null, true]])
        fakeHub({ [`GET ${API_V2_BASE}/items`]: items })
        expect((await source().items()).items.every((i) => i.group === undefined)).toBe(true)
    })
    it('sends what the contract asks for, with the id of the operation', async () => {
        const calls = fakeHub({ [`POST ${API_V2_BASE}/item-groups`]: { ok: true, group }, [`POST ${API_V2_BASE}/item-groups/g1`]: { ok: true, group: null }, [`POST ${API_V2_BASE}/compose/run`]: { ok: true, started: [], groups: [group] } }), s = source()
        expect(await s.createGroup('官网改版', ['L1', 'L2'], 'r1')).toEqual(group)
        expect(await s.updateGroup('g1', { op: 'remove', lineIds: ['L2'] }, 'r2')).toBeNull()
        const part = { id: 'p', kind: 'do' as const, title: '首页', points: [], employeeId: 'e1', reason: '', lineId: null, segments: [0], carry: ['L9'] }
        expect((await s.runPlan([part], [], 'r3', [{ title: '官网改版', partIds: ['p', 'q'] }])).groups).toEqual([group])
        await s.runPlan([part], [], 'r4')
        expect(calls.map((c) => c.body)).toEqual([
            { title: '官网改版', lineIds: ['L1', 'L2'], requestId: 'r1' }, { op: 'remove', lineIds: ['L2'], requestId: 'r2' },
            { parts: [part], groups: [{ title: '官网改版', partIds: ['p', 'q'] }], attachmentIds: [], requestId: 'r3' }, { parts: [part], attachmentIds: [], requestId: 'r4' },
        ])
        for (const [i, name] of (['groupCreate', 'groupUpdate', 'composeRun', 'composeRun'] as const).entries()) V2_ROUTES[name].body.parse(calls[i]!.body)
    })
    it('the words of the user come without what went along, wherever the files stand', () => {
        const files = '\n\nAttachments:\n- a.png (image/png, 2048 bytes)', bg = '这是「官网改版」的一部分。', turn = (text: string) => toTurns([{ id: 'm', role: 'line', from: null, text, createdAt: 1, attachments: [], waiting: true, job: true }], 'e1')[0]
        for (const text of [`改首页${BACKGROUND_MARK}${bg}${files}`, `改首页${files}${BACKGROUND_MARK}${bg}`]) expect(turn(text)).toMatchObject({ text: '改首页', background: bg, files: [{ name: 'a.png' }], waiting: true, job: true })
        expect(turn('改首页')).not.toHaveProperty('background')
    })
})

describe('between employees, and what 小哈 answers', () => {
    const m = (id: string, role: string, text: string, more: object = {}) => ({ id, role, text, createdAt: Number(id.slice(1)), attachments: [], ...more }), from = { colleague: true, from: 'l2', fromEmployeeId: 'e2' }, people = new Map([['e2', '橱窗编辑']])
    const all = [
        m('a1', 'user', '夏天做什么？'), m('a2', 'agent', '我去问橱窗编辑'),
        m('a3', 'line', '[ask] from 插画 (employee/e2, line/l2) line/abc thread=t1\n要几张？', from), m('a4', 'agent', '三张', { colleague: true }),
        m('a5', 'line', '[result] from employee/e2 (line/l2) line/abc thread=t1\n做风筝', from), m('a6', 'agent', '做风筝，三张', { colleague: true }),
        m('a7', 'user', '好'),
    ]
    it('their words are steps of the page; what is said after a hand-in is still the answer to the user', async () => {
        const turns = toTurns(all, 'e1', undefined, people), { roundsOf } = await import('./rounds'), pages = roundsOf(turns)
        expect(pages.map((p) => [p.q?.text, p.a.map((t) => t.text), (p.p ?? []).map((t) => `${t.way} ${t.who} ${t.text}`)])).toEqual([
            ['夏天做什么？', ['我去问橱窗编辑', '做风筝，三张'], ['asked 橱窗编辑 要几张？', 'told 橱窗编辑 三张', 'gave 橱窗编辑 做风筝']], ['好', [], []]])
    })
    it('one round with a hand-in and words of the user: the words open a page, a line across the hand-in does not', () => {
        const text = '[trigger] line/x\n一周有几天？\n\n---\n\n[result] from employee/e2 (line/l2) line/abc thread=abc\n七天\n\n---\n\n周末两天\n\n---\n\n[message] line/x\n那两周呢？'
        const got = (given: { id: string; text: string; at: number; by?: string }[]) => toTurns([m('a5', 'line', text, from), m('a6', 'agent', '14', { colleague: true })], 'e1', undefined, people, [], given).map((t) => [t.role, t.text])
        expect(got([])).toEqual([['me', '一周有几天？'], ['peer', '七天\n\n周末两天'], ['me', '那两周呢？'], ['agent', '14']])
        // 小哈 said the same on the page already.
        expect(got([{ id: 'd', text: '七天\n\n周末两天', at: 2, by: 'xh' }])).toEqual([['me', '一周有几天？'], ['agent', '七天\n\n周末两天'], ['me', '那两周呢？'], ['agent', '14']])
    })
    it('work an employee gave opens a page that says who; a notice of the system is a step', () => {
        expect(toTurns([m('a1', 'line', '[trigger] from 主管 (employee/e2, line/l2) line/x\n写三个标题', from), m('a2', 'agent', '写好了', { colleague: true }), m('a3', 'system', '[notice] from Matemind line/x thread=y\nYour ask has no answer yet')], 'e1', undefined, people))
            .toEqual([expect.objectContaining({ role: 'me', from: '橱窗编辑', text: '写三个标题' }), expect.objectContaining({ role: 'agent', text: '写好了' }), expect.objectContaining({ role: 'peer', who: '系统' })])
    })
    it('an answer whose round began on the part before is not marked by the hub, and is folded all the same; an error is shown', () => {
        const turns = toTurns([all[2]!, m('a4', 'agent', '三张'), m('a5', 'agent', 'API Error: 500', { failed: true })], 'e1', undefined, people)
        expect(turns.map((t) => t.role)).toEqual(['peer', 'peer', 'agent'])
    })
    it('a hand-over and a report stand where they were given, also between colleagues', () => {
        const turns = toTurns(all, 'e1', undefined, people, [{ id: 'R', title: '方案', at: [6] }], [{ id: 'd', text: '一份很长的方案', at: 2 }])
        expect(turns.map((t) => t.id)).toEqual(['a1', 'a2', 'given:d', 'a3', 'a4', 'a5', 'a6', 'a7'])
        expect(turns.flatMap((t) => (t.role === 'agent' && t.blocks.length ? [t.id] : []))).toEqual(['a6'])
    })
    it('小哈 answered: under the question, also when an employee hears that question later, with the next words', () => {
        const given = [{ id: 'd', text: '新增 120 个', at: 5, by: 'xh' }], ids = (l: typeof all) => toTurns(l, 'e1', undefined, undefined, [], given).map((t) => [t.id, t.role === 'agent' ? t.employeeId : ''])
        expect(ids([m('a1', 'user', '上周怎么样？')])).toEqual([['a1', ''], ['given:d', 'xh']])
        expect(ids([m('a9', 'user', '[trigger] line/x 上周怎么样？\n\n---\n\n[message] line/x\n按渠道拆'), m('a10', 'agent', '拆好了')])).toEqual([['a9-0', ''], ['given:d', 'xh'], ['a9-1', ''], ['a10', 'e1']])
    })
    it('an answer of one character is shown (「7」 read 「还没答」)', () => {
        const got = (said: string[]) => toTurns([m('a1', 'user', '一周有几天？只回数字'), ...said.map((t, i) => m(`a${i + 2}`, 'agent', t))], 'e1', undefined, undefined, [], [{ id: 'd', text: '7', at: 8 }]).map((t) => t.text)
        expect(got([])).toEqual(['一周有几天？只回数字', '7'])
        expect(got(['7'])).toEqual(['一周有几天？只回数字', '7'])
    })
    it('in the list and on the page it waits for 小哈 and is not held', async () => {
        const row = (id: string, status: string, last: object | null) => ({ ...summary(id, status, id), employeeId: 'e1', busy: status !== 'delivered', standing: { place: status === 'delivered' ? 'given' : 'doing' }, paused: true, pauseReason: 'quick', activeChildCount: 1, line: { ...line(id, status), kind: 'task', currentSessionId: null }, lastDelivery: last })
        const given = { id: 'd', namespace: 'default', commandId: 'c', lineId: 'got', toLineId: null, kind: 'result', status: 'ok', verdict: null, text: '新增 120 个', reportId: null, links: [], memories: [], fromSessionId: null, fromBindingVersion: null, sourceRef: 'quick:overseer:d', queueId: null, late: false, acceptance: 'pending', createdAt: 5, decidedAt: null }
        const rows = [row('asked', 'opening', null), row('got', 'delivered', given)]
        fakeHub({
            'GET /api/v2/items': { items: rows, nextCursor: null }, 'GET /api/v2/employees': { items: [{ id: 'xh', name: '小哈', avatar: null, role: null, position: 'overseer', machineId: null, mainLineId: null, state: 'idle', domains: [], residentUsed: 0, residentLimit: 20, latestMemory: null, openItems: 0 }] }, 'GET /api/v2/item-groups': { items: [] }, 'GET /api/v2/item-marks': { items: [] }, 'GET /api/v2/inbox': { items: [], nextCursor: null }, 'GET /api/v2/reports': { items: [], nextCursor: null },
            ...Object.fromEntries(rows.flatMap((r) => [[`GET /api/v2/items/${r.line.id}`, { item: r, tree: { line: r.line, spec: spec(r.line.id), paused: true, pauseReason: 'quick', children: [] }, deliveries: r.lastDelivery ? [given] : [], injectedMemories: [] }],
                [`GET /api/v2/lines/${r.line.id}/messages`, { items: [{ id: 'q', lineId: r.line.id, sessionId: null, roundId: null, role: 'user', from: null, text: '上周怎么样？', attachments: [], createdAt: 1, waiting: true, job: true }], hasMore: false, busy: false }]])),
        })
        const src = createHubSource({ url: (p: string) => `http://hub${p}`, token: () => null }), got = (await src.items()).items
        expect(got.map((i) => [i.id, i.side, i.status, i.paused, i.quick, i.pauseReason])).toEqual([['asked', 'team', '等小哈回答', false, true, undefined], ['got', 'given', '小哈答的：新增 120 个', false, true, undefined]])
        const [a, b] = [await src.conversation('asked'), await src.conversation('got')]
        expect([a.asksXiaoha, a.turns.map((t) => [t.role, 'waiting' in t])]).toEqual([true, [['me', false]]])
        expect([b.asksXiaoha, b.turns.map((t) => [t.role, t.text, t.role === 'agent' ? t.employeeId : ''])]).toEqual([undefined, [['me', '上周怎么样？', ''], ['agent', '新增 120 个', 'xh']]])
    })
})

describe('最近动静', () => {
    it('events that only tell pages to read again are no news; older ones take their place, and it does not read on for ever', async () => {
        const at = 1_798_000_000_000, all = Array.from({ length: 100 }, (_, i) => ({ id: 100 - i, type: i < 40 && i % 10 ? 'inbox_changed' : 'round_end', lineId: i < 40 && i % 10 ? null : 'L', at, actor: 'x', data: { outcome: 'success' } }))
        let events = all, asked: string[] = []
        vi.stubGlobal('fetch', async (url: string) => {
            const u = new URL(url)
            if (u.pathname !== '/api/v2/ops/events') return new Response(JSON.stringify(u.pathname.endsWith('/lines') ? { roots: [] } : { items: [] }))
            const before = Number(u.searchParams.get('before') ?? Infinity), limit = Number(u.searchParams.get('limit'))
            asked.push(u.search)
            return new Response(JSON.stringify({ items: events.filter((e) => e.id < before).slice(0, limit), cursor: 0 }))
        })
        const s = createHubSource({ url: (p) => `http://hub${p}`, token: () => null })
        // 100, 90, 80 and 70 are news among the newest 40, and every one from 60 on.
        expect((await s.recentEvents(10)).map((e) => e.id)).toEqual([100, 90, 80, 70])
        expect(asked).toHaveLength(4)
        expect((await s.recentEvents(30)).map((e) => e.id).slice(0, 6)).toEqual([100, 90, 80, 70, 60, 59])
        events = all.slice(0, 5); asked = []
        expect((await s.recentEvents(30)).map((e) => e.id)).toEqual([100])
        expect(asked).toHaveLength(1)
        vi.unstubAllGlobals()
    })
})

describe('整条换人', () => {
    const people = new Map([['ma', '小文'], ['fix', '小修'], ['des', '小图']])
    const m = (id: string, role: string, text: string, sessionId = 's1', more: object = {}) => ({ id, role, text, sessionId, createdAt: Number(id.slice(1)), attachments: [], ...more })
    const move = (from: string, to: string, by: string, note = '') => `[Matemind 换人] employee/${from} -> employee/${to} by=${by}\n${note ? `${note}\n` : ''}---\n这件事现在归你。\n这一轮先告诉用户：你接手了。`
    const seen = (items: ReturnType<typeof m>[], now: string) => toTurns(items, now, undefined, people).map((t) => [t.role === 'agent' ? people.get(t.employeeId) : t.role, 'text' in t ? t.text : '', ...(t.role === 'me' && t.moved ? [t.moved] : [])])
    it('one line says who gave it to whom and why; the words before stay with the one who said them', () => {
        expect(seen([m('a1', 'user', '返回键没反应'), m('a2', 'agent', '我看看'), m('a3', 'system', `[notice] line/x\n${move('ma', 'fix', 'employee', '整件是网页的。\n还差正式版')}`, 's2'), m('a4', 'agent', '我接手了', 's2')], 'fix'))
            .toEqual([['me', '返回键没反应'], ['小文', '我看看'], ['me', '小文把这件交给小修了：整件是网页的。\n还差正式版', 'ma'], ['小修', '我接手了']])
    })
    it('last words of the one who gave it away are not put in the mouth of the new one, also when they come late', () => {
        expect(seen([m('a1', 'user', '好', 's1'), m('a2', 'user', '## 记忆（带上了 0 条）', 's2'), m('a3', 'system', `[notice] from Matemind line/x\n${move('ma', 'fix', 'employee')}`, 's2'), m('a4', 'agent', '我接手了', 's2'), m('a5', 'agent', '交给小修了', 's1'), m('a6', 'agent', '做完了', 's2')], 'fix'))
            .toEqual([['me', '好'], ['小文', '交给小修了'], ['me', '小文把这件交给小修了', 'ma'], ['小修', '我接手了'], ['小修', '做完了']])
    })
    it('there and back, and words of the user in the same round: each stands for itself, no word is lost', () => {
        const round = `[message] line/x\n快一点\n\n---\n\n[notice] line/x\n${move('ma', 'fix', 'user')}\n\n---\n\n[notice] line/x\n${move('fix', 'ma', 'user')}`
        expect(seen([m('a1', 'user', '返回键没反应'), m('a2', 'agent', '我看看'), m('a3', 'user', round, 's3'), m('a4', 'agent', '接着做', 's3')], 'ma'))
            .toEqual([['me', '返回键没反应'], ['小文', '我看看'], ['me', '你把这件交给小修了', 'ma'], ['me', '你把这件交给小文了', 'fix'], ['me', '快一点'], ['小文', '接着做']])
    })
    it('it shows while the new owner is not up yet; words that only quote it stay words; without such a line all is as before', () => {
        expect(toTurns([m('a1', 'system', move('ma', 'fix', 'user'), undefined, { waiting: true })], 'fix', undefined, people)).toEqual([{ id: 'a1', role: 'me', text: '你把这件交给小修了', files: [], moved: 'ma', waiting: true }])
        expect(seen([m('a1', 'user', `看这句：${move('ma', 'fix', 'user')}`)], 'fix')[0]).toHaveLength(2)
        expect(toTurns([{ id: '1', role: 'user', text: '好', createdAt: 1, attachments: [] }, { id: '2', role: 'agent', text: '嗯', createdAt: 2, attachments: [] }], 'ma', undefined, people).map((t) => (t.role === 'agent' ? t.employeeId : t.role))).toEqual(['me', 'ma'])
    })
})

describe('what is said after the answer', () => {
    const MIN = 60_000, link = (c: string) => `https://r.example.com/share/r/${c.repeat(24)}`
    const user = (id: string, text: string, at: number) => ({ id, role: 'user', text, createdAt: at * MIN, attachments: [] })
    const agent = (id: string, text: string, at: number, more: object = {}) => ({ id, role: 'agent', text, createdAt: at * MIN, attachments: [], ...more })
    const from = (id: string, kind: string, text: string, at: number, role = 'line') => ({ id, role, from: 'c1', text: `[${kind}] from 分身 line/c1 \n${text}`, createdAt: at * MIN, attachments: [], colleague: true })
    const seen = (items: object[], oneThing = false) => Object.fromEntries(toTurns(items as never, 'e1', undefined, undefined, [], [], oneThing).flatMap((t) => (t.role === 'agent' ? [[t.id, t.aside ?? (t.late ? 'late' : '-')]] : [])))
    const ask = (id: string, text: string, at: number, roundId: string) => ({ ...user(id, text, at), roundId })
    const back = (id: string, at: number, rounds: string[], toUser = false, kind = 'result') => ({ ...from(id, kind, '交了', at), about: { rounds, toUser } })

    it('said on the way is not how it stands; what the tools put into the dialogue is nobody\'s word', () => {
        expect(seen([ask('q', '查一下', 1, 'R1'), agent('a', '我先看看', 2), agent('b', '在查了', 3), back('r', 4, ['R1']), agent('c', '我核对一下', 5), agent('d', '查完了', 6)])).toEqual({ a: 'step', b: '-', c: 'step', d: 'late' })
        expect(seen([ask('q', '看图', 1, 'R1'), agent('a', '[Image: original 10x10, displayed at 5x5.]', 2)])).toEqual({ a: 'step' })
    })

    it('what is about something else is not how it stands', () => {
        const page = [ask('q', '报表要不要按月分', 1, 'R1'), agent('a', '在做了', 2), back('r', 3, ['R1']), agent('b', '分好了', 4), back('s', 5, []), agent('c', '每天的链接检查正常', 6), back('n', 7, [], false, 'notice'), agent('d', '这条不用管', 8)]
        expect(seen(page)).toEqual({ a: '-', b: 'late', c: 'other', d: 'other' })
        // It asks them something there, or hands it to them: that counts.
        expect(seen([...page, back('t', 9, [], true), agent('e', '等你定', 10)]).e).toBe('late')
        // Nobody can tell where it comes from: it is not put on top either.
        expect(seen([...page, from('u', 'result', '交了', 9), agent('e', '又一份', 10)]).e).toBe('other')
    })

    it('for words of an earlier page: about something else, but 「如何了」 and 「上线吧」 are about what was said before them as well', () => {
        const page = (q: string) => [ask('q', '做一版', 1, 'R1'), agent('a', '在做了', 2), ask('q2', q, 3, 'R2'), agent('b', '还在做', 4), back('r', 5, ['R1']), agent('c', '做完了', 6)]
        for (const one of [true, false]) { expect(seen(page('标题太长了，短一点'), one).c).toBe('other'); expect(seen(page('做得怎么样了'), one).c).toBe('late'); expect(seen(page('就用这一版，上线吧'), one).c).toBe('late'); expect(seen(page('先不上线'), one).c).toBe('other'); expect(seen(page('好了吗\n\n【背景】\n他还有题没定'), one).c).toBe('late') }
    })

    it('it hands in to the user something about other words of theirs: not on top, also not as the delivery', () => {
        const page = [ask('q', '做一版', 1, 'R1'), agent('a', '在做了', 2), ask('q2', '哪三句啊', 3, 'R2'), agent('b', '这三句', 4), back('r', 5, ['R1'], true), agent('c', '做完了', 6)]
        expect(seen(page, true).c).toBe('other')
        const given = toTurns(page as never, 'e1', undefined, undefined, [], [{ id: 'g', text: '第一版交付：全部改成了蓝色。', at: 6 * MIN + 1 }]).find((t) => t.id === 'given:g')
        expect(given).toMatchObject({ aside: 'other' })
    })

    it('from before the hub knew where it comes from: in an item only a notice is about something else', () => {
        const page = [ask('q', '做一版', 1, 'R1'), agent('a', '在做了', 2), from('s', 'result', '交了', 5), agent('c', '同事交了', 6), from('n', 'notice', '到点了', 7, 'system'), agent('d', '不用管', 8)]
        expect(seen(page, true)).toEqual({ a: '-', c: 'late', d: 'other' }); expect(seen(page)).toEqual({ a: '-', c: 'other', d: 'other' })
    })

    it('a page without words of the user has nothing to be about', () => { expect(seen([agent('a', '早', 1), back('r', 2, []), agent('b', '查完了', 3)])).toEqual({ a: '-', b: 'late' }) })
})
