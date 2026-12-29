import { describe, expect, test } from 'bun:test'
import { BACKGROUND_MARK } from '@matemind/protocol/v2'
import { mkdtemp, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { BudgetError, buildQuestions, SpendLedger } from './judge'
import { mergeStep, expireStep, morningReport, rerankStep, runNightly } from './nightly'
import { listFacets, listLayers, upsertFacetValue, upsertLayer } from './registry'
import { renderEmployeeMemory, writeEmployeeMemory } from './render'
import { ftsQuery } from './search'
import { unescapeHtml } from './unescape'
import { MIGRATIONS } from '../db/schema'
import { makeService, migratedDb, OWNER, scriptedJudge } from './testkit'
import { MemoryService, promoteDecision } from './service'
import { MemoryInboxCollector, SentenceSplitter } from './ports'
import { domainOf, importLegacy, LEGACY_COUNT_KEYS, mapLegacy, migrateLegacyMemory, type LegacyMemoryRow } from './legacy'
import { Database } from 'bun:sqlite'
import { Hono } from 'hono'
import { bootV2 } from '../boot'
import { act } from '../inbox/store'
import { VirtualClock } from '../kernel/clock'
import { createMemoryModule, ingest, ingestUserMessage } from './module'
import { inboxModule } from '../inbox/module'
import { domainLabel, listDomains, memoryNode, memoryTree, type MemoryTreeNode } from './tree'
import { conflictDecision } from './pipeline'
import { memorySearchTool, memoryWriteTool, type LineContext } from './tools'

const Matemind = { ...OWNER, employee: 'matemind' }
const ACME_LINE = { ...OWNER, employee: 'acme-owner', domain: 'acme积分' }

const PROJECT_LAYER = { key: 'project', label: '项目', parent: 'user', sort: 1, instanceSource: 'projects', injectLimit: 5, maxInstancesPerLine: 1, carriedBy: ['clone'], liftRule: null, readers: 'default', status: 'active' as const }
const lineOf = (id: string, coordinates: Record<string, string>): LineContext => ({ id, coordinates, title: null, brief: null, employeeId: null })

/** Twelve CJK characters that share no bigram with the other indexes. */
const distinctText = (i: number) => Array.from({ length: 12 }, (_, k) => String.fromCodePoint(0x4e00 + i * 300 + k * 17)).join('')

const topic = (value: string, p = 0.85) => (facet: string) => facet === 'topic' ? { [value]: p, 其他: 1 - p } : null

describe('registries', () => {
    test('seed has 4 layers and 2 facets in path order', () => {
        const { db } = makeService()
        expect(listLayers(db).map((layer) => layer.key)).toEqual(['user', 'employee', 'domain', 'item'])
        const facets = listFacets(db)
        expect(facets.map((facet) => facet.key).sort()).toEqual(['maturity', 'topic'])
        expect(facets.find((facet) => facet.key === 'topic')!.values).toHaveLength(9)
    })
})

describe('open-closed: registry rows, no code change', () => {
    test('a new facet value becomes a judge option and tags new memories', async () => {
        const { db, service } = makeService({ script: { facet: (facet, _c, options) => facet === 'topic' && options.includes('客户') ? { 客户: 0.9, 其他: 0.1 } : null } })
        upsertFacetValue(db, 'topic', { value: '客户', label: '客户', covers: 'Things about one customer account.', status: 'active' })

        const questions = buildQuestions({ candidate: 'x', origin: 'agent', facets: listFacets(db), layers: listLayers(db), coordinates: OWNER, similar: [] })
        const topicQ = questions.find((question) => question.id === 'facet:topic')
        expect(topicQ && topicQ.type === 'choice' ? Object.keys(topicQ.options) : []).toContain('客户')

        const [outcome] = await service.write({ text: '客户甲的视频一律竖屏 9:16。', origin: 'user_said', coordinates: OWNER, actor: 'test' })
        expect(outcome!.action).toBe('created')
        const entry = service.get((outcome as { id: string }).id)!
        expect(entry.facets.topic!.map((tag) => tag.value)).toEqual(['客户'])
        // Filter by the new value works through the same search path.
        const hits = await service.search({ query: '竖屏视频', scope: 'all', facet: 'topic:客户', limit: 5 }, { id: null, coordinates: null })
        expect(hits.map((hit) => hit.entry.id)).toEqual([entry.id])
    })

    test('a trial facet value only shadows: visible, never used to filter', async () => {
        const { db, service } = makeService({ script: { facet: (facet) => facet === 'topic' ? { 渠道: 0.9, 其他: 0.1 } : null } })
        upsertFacetValue(db, 'topic', { value: '渠道', label: '渠道', covers: 'Distribution channel.', status: 'trial' })
        const [outcome] = await service.write({ text: '抖音的封面字要大于 60 像素。', origin: 'user_said', coordinates: OWNER, actor: 'test' })
        const entry = service.get((outcome as { id: string }).id)!
        expect(entry.shadowFacets.topic!.map((tag) => tag.value)).toEqual(['渠道'])
        expect(entry.facets.topic!.map((tag) => tag.value)).toEqual(['其他'])
    })

    test('a new address layer gets its own coordinate, injection block and scope option', async () => {
        const { db, service } = makeService()
        upsertLayer(db, PROJECT_LAYER)
        const line = { ...OWNER, project: 'acme', employee: 'matemind' }

        const questions = buildQuestions({ candidate: 'x', origin: 'agent', facets: listFacets(db), layers: listLayers(db), coordinates: line, similar: [] })
        const scope = questions.find((question) => question.id === 'scope')
        expect(scope && scope.type === 'choice' ? Object.keys(scope.options) : []).toEqual(['user', 'employee', 'project'])

        const [outcome] = await service.write({
            text: 'Acme 的 dev 环境在 dev.acme.example。', origin: 'user_said', coordinates: line, actor: 'test',
        })
        // Default scripted scope = the last option (employee); widen explicitly to the project in a second write.
        expect(outcome!.action).toBe('created')
        const { service: s2, db: db2 } = makeService({ script: { scope: () => ({ project: 0.9 }) } })
        upsertLayer(db2, PROJECT_LAYER)
        const [o2] = await s2.write({ text: 'Acme 的 dev 环境在 dev.acme.example。', origin: 'user_said', coordinates: line, actor: 'test' })
        const entry = s2.get((o2 as { id: string }).id)!
        expect(entry.coordinates).toEqual({ user: 'owner', project: 'acme' })

        const pack = await s2.statePack({ lineId: 'L1', coordinates: { ...OWNER, project: 'acme', employee: 'other' } })
        expect(pack.blocks.map((block) => block.layer)).toEqual(['user', 'employee', 'project'])
        expect(pack.blocks.find((block) => block.layer === 'project')!.entries.map((e) => e.id)).toEqual([entry.id])
        // A line of another project does not see it.
        const other = await s2.statePack({ lineId: 'L2', coordinates: { ...OWNER, project: 'sana' } })
        expect(other.injected).toBe(0)
    })
})

describe('text an agent escaped for HTML', () => {
    test('is undone on the way in; `code` and the words of the user stay', async () => {
        expect(unescapeHtml('git show &lt;sha&gt;:path，A &amp; B')).toBe('git show <sha>:path，A & B')
        expect(unescapeHtml('&amp;lt; 和 &lt;44px')).toBe('&lt; 和 <44px')
        expect(unescapeHtml('页面显示 `&lt;b&gt;`，应该是 &lt;b&gt;')).toBe('页面显示 `&lt;b&gt;`，应该是 <b>')
        expect(unescapeHtml('AT&amp;T')).toBe('AT&amp;T') // no angle mark: not sure it was escaped at all
        const { service } = makeService()
        const read = (o: unknown) => service.get((o as { id: string }).id)!.text
        const said = await service.write({ text: '按线上的提交读：git show &lt;sha&gt;，仓库在本机。', origin: 'agent', coordinates: Matemind, actor: 't' })
        expect(said.map(read)).toEqual(['按线上的提交读：git show <sha>，仓库在本机。']) // one sentence: the ; of a mark does not cut it
        expect(read(await service.pipeline.writeOne({ text: '网页里要写成 &lt;b&gt; 才看得见尖括号。', origin: 'user_said', coordinates: Matemind, actor: 't' }))).toContain('写成 &lt;b&gt; 才')
    })

    test('migration 21 does it once for the ones that are there, and the search finds them', () => {
        const { service } = makeService({ embed: false }), { db } = service.store, fix = MIGRATIONS.find((m) => m.name === 'memory_unescape_html')!
        const add = (id: string, text: string, origin: 'agent' | 'user_edit' = 'agent') => service.store.insert({ id, text, coordinates: OWNER, facets: {}, maturity: 'fact', origin, sourceRefs: [], status: 'active', tier: 'on_demand' }, 't')
        add('m1', '有 &lt;44px 点击区'); add('m2', '写成 `&lt;b&gt;`'); add('m3', '我写的 &lt;b&gt;', 'user_edit')
        db.exec(fix.sql)
        expect(['m1', 'm2', 'm3'].map((id) => service.get(id)!.text)).toEqual(['有 <44px 点击区', '写成 `&lt;b&gt;`', '我写的 &lt;b&gt;'])
        expect((db.query("SELECT count(*) AS n FROM memory_fts WHERE memory_fts MATCH '\"<44px\"'").get() as { n: number }).n).toBe(1)
    })
})

describe('write pipeline', () => {
    test('origin decides the status: user words active, agent experience candidate, agent fact active with valid_to', async () => {
        const { service } = makeService({ script: { facet: (facet, c) => facet === 'maturity' && c.includes('余额') ? { fact: 0.9 } : null } })
        const [a] = await service.write({ text: '只做本地提交，推送要用户当轮明说。', origin: 'user_said', coordinates: Matemind, actor: 't' })
        const [b] = await service.write({ text: 'iOS Safari 上旋转带圆角的元素会丢掉圆形裁切。', origin: 'agent', coordinates: Matemind, actor: 't' })
        const [c] = await service.write({ text: '余额还剩 3 份。', origin: 'agent', coordinates: ACME_LINE, actor: 't' })
        expect(a).toMatchObject({ action: 'created', status: 'active' })
        expect(b).toMatchObject({ action: 'created', status: 'candidate' })
        expect(c).toMatchObject({ action: 'created', status: 'active' })
        expect(service.get((c as { id: string }).id)!.validTo).not.toBeNull()
    })

    test('secret and non-lasting decisions are dropped; the secret text is not logged', async () => {
        const { service, db } = makeService({ script: { lasting: () => 0.1 } })
        const [s] = await service.write({ text: 'Linear token 是 sk-abcdefgh12345678。', origin: 'user_said', coordinates: OWNER, actor: 't' })
        expect(s).toEqual({ action: 'dropped', reason: 'secret' })
        const logged = db.query("SELECT detail FROM memory_changes WHERE action = 'drop'").all() as Array<{ detail: string }>
        expect(logged.some((row) => row.detail.includes('sk-abc'))).toBe(false)
        const [d] = await service.write({ text: '这次员工绑定一起做。', origin: 'decision', coordinates: OWNER, actor: 't' })
        expect(d).toEqual({ action: 'dropped', reason: 'progress' })
    })

    test('the same thing again merges; a candidate mentioned 3 times in all is promoted', async () => {
        const { service } = makeService()
        const text = '构建网页前先备份 web/dist 到 _scratch。'
        const [first] = await service.write({ text, origin: 'agent', coordinates: Matemind, actor: 't' })
        const id = (first as { id: string }).id
        expect(await service.write({ text: '构建网页前先备份 web/dist 到 _scratch 目录。', origin: 'agent', coordinates: Matemind, actor: 't' })).toEqual([{ action: 'merged', into: id as never }])
        expect(service.get(id)!.status).toBe('candidate')
        await service.write({ text: '构建网页前，先备份 web/dist 到 _scratch。', origin: 'agent', coordinates: Matemind, actor: 't' })
        expect(service.get(id)!).toMatchObject({ status: 'active', support: 3 })
    })

    test('contradiction: higher origin supersedes, same origin opens a conflict in the inbox', async () => {
        const contra = (c: string, e: string) => (c.includes('3 份') && e.includes('5 份')) || (c.includes('8 份') && e.includes('3 份')) ? 0.9 : 0.02
        const { service, inbox } = makeService({ script: { contra, same: () => 0.05, scope: () => ({ domain: 0.9 }) } })
        const [old] = await service.write({ text: '额度不够时主会话补，每次 5 份以内。', origin: 'agent', coordinates: ACME_LINE, actor: 't', maturityHint: 'fact' })
        await service.markUsed('L0', { usedIds: [] })
        const oldId = (old as { id: string }).id
        service.store.update(oldId, { status: 'active' })
        const [next] = await service.write({ text: '额度不够时主会话补，每次 3 份以内。', origin: 'user_said', coordinates: ACME_LINE, actor: 't' })
        expect(next).toMatchObject({ action: 'superseded', replaced: oldId })
        const nextId = (next as { id: string }).id
        expect(service.get(oldId)).toMatchObject({ status: 'superseded', supersededBy: nextId })
        expect(service.versions(nextId).map((entry) => entry.id as string)).toEqual([oldId, nextId])
        expect(service.get(nextId)!.coordinates).toEqual({ user: 'owner', domain: 'acme积分' })
        const widen = service.changesSince(0).find((change) => change.action === 'widen' && change.memoryId === nextId)!
        expect((widen.detail as { dropped: string[] }).dropped).toEqual(['employee'])
        expect(morningReport(service, 0).markdown).toContain('范围放大')

        const [clash] = await service.write({ text: '额度不够时主会话补，每次 8 份以内。', origin: 'user_said', coordinates: ACME_LINE, actor: 't' })
        expect(clash).toMatchObject({ action: 'conflict', with: nextId })
        expect(inbox.items).toEqual([]) // no card in the middle of the day
        await service.checkConflicts()
        expect(service.postConflicts()).toBe(1)
        expect(inbox.items.map((item) => item.kind)).toEqual(['decision'])
        expect(inbox.items[0]!.dedupeKey).toContain('memory:conflict:')
        expect(inbox.items[0]!.employeeId).toBe('acme-owner')
        expect(service.decisions().conflicts).toHaveLength(1)
        const clashId = (clash as { id: string }).id
        expect(service.applyDecision(`memory:conflict:${clashId}:${nextId}`, `keep:${clashId}`)).toBe(true)
        expect(service.get(clashId)!.status).toBe('active')
        expect(service.decisions().conflicts).toHaveLength(0)
    })

    test('an agent cannot write a principle; a user can', async () => {
        const { service } = makeService({ script: { facet: (facet) => facet === 'maturity' ? { principle: 0.9 } : null } })
        const [a] = await service.write({ text: '每次部署前先跑类型检查。', origin: 'agent', coordinates: Matemind, actor: 't' })
        const [u] = await service.write({ text: '推送只在我当轮明说时做。', origin: 'user_said', coordinates: OWNER, actor: 't' })
        expect(service.get((a as { id: string }).id)!.maturity).toBe('experience')
        expect(service.get((u as { id: string }).id)!.maturity).toBe('principle')
    })
})

describe('search', () => {
    test('fts query cuts CJK into trigrams and keeps latin words', () => {
        expect(ftsQuery('额度不够 deploy')).toBe('"额度不" OR "度不够" OR "deploy"')
        expect(ftsQuery('a 积')).toBe('')
    })

    test('coordinate filter, both routes fused, recall booked', async () => {
        const { service, db } = makeService({ script: { scope: () => ({ domain: 0.9 }) } })
        await service.write({ text: '额度不够时主会话补，每次 5 份以内。', origin: 'user_said', coordinates: ACME_LINE, actor: 't' })
        await service.write({ text: '重启服务只用系统的守护进程。', origin: 'user_said', coordinates: Matemind, actor: 't' })
        const inAcme = await service.search({ query: '额度不够怎么办', limit: 5 }, { id: 'L1', coordinates: ACME_LINE })
        expect(inAcme.map((hit) => hit.entry.text)).toEqual(['额度不够时主会话补，每次 5 份以内。'])
        expect(inAcme[0]!.via.sort()).toEqual(['keyword', 'vector'])
        // The Matemind line cannot see the Acme domain memory under scope=line, but can under scope=all.
        expect(await service.search({ query: '额度不够', limit: 5 }, { id: 'L2', coordinates: Matemind })).toHaveLength(0)
        expect(await service.search({ query: '额度不够', scope: 'all', limit: 5 }, { id: 'L2', coordinates: Matemind })).toHaveLength(1)
        const recalls = db.query("SELECT COUNT(*) AS n FROM memory_recalls WHERE mode = 'search'").get() as { n: number }
        expect(recalls.n).toBe(2)
    })

    test('two-character Chinese query still finds by substring', async () => {
        const { service } = makeService({ embed: false })
        await service.write({ text: '额度不够时主会话补，每次 5 份以内。', origin: 'user_said', coordinates: OWNER, actor: 't' })
        const hits = await service.search({ query: '额度', limit: 5 }, { id: null, coordinates: OWNER })
        expect(hits).toHaveLength(1)
    })
})

describe('injection', () => {
    test('blocks follow the registry limits, budget trims related then deepest blocks, more is reported', async () => {
        const { service, db } = makeService({ embed: false })
        for (let i = 0; i < 20; i++) service.store.insert({ text: `用户规则 ${i} 号：报告先写结论`, coordinates: OWNER, facets: {}, maturity: 'principle', origin: 'user_said', sourceRefs: [], status: 'active', tier: 'resident' }, 't')
        for (let i = 0; i < 25; i++) service.store.insert({ text: `员工经验 ${i} 号：部署前先备份`, coordinates: Matemind, facets: {}, maturity: 'experience', origin: 'agent', sourceRefs: [], status: 'active', tier: i < 20 ? 'resident' : 'on_demand' }, 't')
        const pack = await service.statePack({ lineId: 'L9', coordinates: Matemind, query: '部署前先备份', budget: 30 })
        expect(pack.blocks.map((block) => [block.layer, block.entries.length])).toEqual([['user', 15], ['employee', 15]])
        expect(pack.related).toHaveLength(0)
        expect(pack.injected).toBe(30)
        expect(pack.more).toBe(15)
        expect(pack.markdown).toContain('还有 15 条可查')
        const recalls = db.query("SELECT COUNT(*) AS n FROM memory_recalls WHERE mode = 'inject' AND line_id = 'L9'").get() as { n: number }
        expect(recalls.n).toBe(30)

        const full = await service.statePack({ lineId: 'L10', coordinates: Matemind, query: '部署前先备份' })
        expect(full.blocks.map((block) => block.entries.length)).toEqual([15, 20])
        expect(full.related.length).toBeGreaterThan(0)
        expect(full.injected).toBeLessThanOrEqual(60)
    })
})

describe('changes, undo, feedback', () => {
    test('edit makes a version, undo restores, archive and undo', async () => {
        const { service } = makeService()
        const [o] = await service.write({ text: '报告链接要先 curl 验证 200。', origin: 'user_said', coordinates: OWNER, actor: 't' })
        const id = (o as { id: string }).id
        const next = service.editText(id, '报告链接发出前先 curl 验证返回 200。')!
        expect(next.version).toBe(2)
        expect(service.get(id)!.status).toBe('superseded')
        const editEvent = service.changesSince(0).find((event) => event.action === 'edit')!
        expect(service.undo(editEvent.id)).toBe(true)
        expect(service.get(id)!.status).toBe('active')
        expect(service.get(next.id)!.status).toBe('archived')
        expect(service.undo(editEvent.id)).toBe(false)

        expect(service.setStatus(id, 'archived')).toBe(true)
        const archiveEvent = service.changesSince(0).filter((event) => event.action === 'archive').pop()!
        service.undo(archiveEvent.id)
        expect(service.get(id)!.status).toBe('active')
    })

    test('a used candidate is promoted, recalls are marked', async () => {
        const { service, db } = makeService({ script: { scope: () => ({ employee: 0.9 }) } })
        const [o] = await service.write({ text: '截图测不出手机的图层问题，要真机看。', origin: 'agent', coordinates: Matemind, actor: 't' })
        const id = (o as { id: string }).id
        service.store.recall(id, 'L5', 'search', 'x', 1)
        expect(await service.markUsed('L5', { usedIds: [id] })).toEqual([id])
        expect(service.get(id)).toMatchObject({ status: 'active', usedCount: 1 })
        expect((db.query("SELECT used FROM memory_recalls WHERE line_id = 'L5'").get() as { used: number }).used).toBe(1)
    })

    test('at delivery what was looked up is judged first, in one request of 30; what nobody judged stays open', async () => {
        const { service, db } = makeService(), asked: string[][] = []
        const put = (text: string, status: 'active' | 'candidate') => service.store.insert({ text, coordinates: Matemind, facets: {}, maturity: 'experience', origin: 'agent', sourceRefs: [], status, tier: 'on_demand' }, 't').id as string
        const rules = Array.from({ length: 40 }, (_, i) => put(`开工规矩 ${i}`, 'active')), found = put('图片先压缩再上传', 'candidate'), other = put('图片用竖版', 'candidate')
        rules.forEach((id, i) => service.store.recall(id, 'L6', 'inject', null, i + 1)); service.store.recall(found, 'L6', 'search', '图片', 1); service.store.recall(other, 'L6', 'search', '图片', 2)
        Object.assign(service, { judge: { ask: async (qs: { id: string }[]) => { asked.push(qs.map((q) => q.id)); return qs.map((q) => ({ id: q.id, probabilities: { yes: q.id === found ? 0.95 : 0.05 } })) } } })
        const state = () => Object.fromEntries((db.query("SELECT coalesce(CAST(used AS TEXT), 'open') AS u, COUNT(*) AS n FROM memory_recalls WHERE line_id = 'L6' GROUP BY u").all() as { u: string; n: number }[]).map((r) => [r.u, r.n]))
        expect(await service.markUsed('L6', { resultText: '图片都压缩过再传了' })).toEqual([found])
        expect([asked.length, asked[0]!.length, asked[0]!.slice(0, 2)]).toEqual([1, 30, [found, other]])
        expect(state()).toEqual({ '0': 29, '1': 1, open: 12 })
        expect([service.get(found)!.status, service.get(other)!.status]).toEqual(['active', 'candidate'])
        // The next delivery still asks once, and gets to rules that nobody judged.
        await service.markUsed('L6', { resultText: '又交一次' })
        expect([asked.length, asked[1]!.length, asked[1]!.includes(rules[39]!)]).toEqual([2, 30, true])
        // Nothing to judge by, or no judge: nothing is counted.
        service.store.recall(other, 'L7', 'search', '图片', 1); await service.markUsed('L7', {})
        Object.assign(service, { judge: { ask: async () => { throw new Error('budget used up') } } }); await service.markUsed('L7', { resultText: '好了' }).catch(() => null)
        expect(db.query("SELECT used FROM memory_recalls WHERE line_id = 'L7'").get()).toEqual({ used: null })
    })
})

describe('nightly', () => {
    test('merge, expire, rerank, morning report with undo', async () => {
        let now = 1_000_000_000_000
        const { service, inbox } = makeService({ embed: false, now: () => now })
        const a = service.store.insert({ text: '重启服务只用系统的守护进程。', coordinates: Matemind, facets: {}, maturity: 'principle', origin: 'user_said', sourceRefs: ['report:a'], status: 'active', tier: 'resident', id: 'mem_a' }, 't')
        const b = service.store.insert({ text: '重启服务只用系统的守护进程', coordinates: Matemind, facets: {}, maturity: 'principle', origin: 'user_said', sourceRefs: ['report:b'], status: 'active', tier: 'resident', id: 'mem_b' }, 't')
        const stale = service.store.insert({ text: '旧候选', coordinates: Matemind, facets: {}, maturity: 'experience', origin: 'agent', sourceRefs: [], status: 'candidate', tier: 'on_demand' }, 't')
        const fact = service.store.insert({ text: '余额 3 份', coordinates: Matemind, facets: {}, maturity: 'fact', origin: 'agent', sourceRefs: [], status: 'active', tier: 'on_demand', validTo: now + 1000 }, 't')
        for (let i = 0; i < 22; i++) service.store.insert({ text: distinctText(i), coordinates: Matemind, facets: {}, maturity: 'experience', origin: 'agent', sourceRefs: [], status: 'active', tier: 'resident' }, 't')
        now += 31 * 24 * 3600_000

        const { steps, report } = await runNightly(service, { since: 0 })
        expect(steps.every((step) => step.ok)).toBe(true)
        expect(service.get(b.id)).toMatchObject({ status: 'superseded', supersededBy: a.id })
        expect(service.get(a.id)!.support).toBe(2)
        expect(service.get(stale.id)!.status).toBe('archived')
        expect(service.get(fact.id)!.status).toBe('superseded')
        const residents = service.store.listMatching({ line: Matemind, statuses: ['active'] }).filter((entry) => entry.tier === 'resident')
        expect(residents).toHaveLength(20)
        expect(inbox.items.filter((item) => item.kind === 'digest')).toHaveLength(1)
        expect(report.markdown).toContain('合并')
        expect(report.markdown).toContain('降为按需')

        const mergeEvent = service.changesSince(0).find((event) => event.action === 'nightly_merge' && (event.detail as { merged: string }).merged === b.id)!
        expect(service.undo(mergeEvent.id)).toBe(true)
        expect(service.get(b.id)!.status).toBe('active')
        expect(service.get(a.id)!.support).toBe(1)
        // Steps are idempotent.
        expect(mergeStep(service)).toBe(1)
        expect(expireStep(service)).toBe(0)
        expect(rerankStep(service)).toBe(0)
    })
})

describe('generated MEMORY.md', () => {
    test('renders the resident block and domains, writes only on change', async () => {
        const { service } = makeService({ embed: false })
        service.store.insert({ text: '只做本地提交。', coordinates: Matemind, facets: {}, maturity: 'principle', origin: 'user_said', sourceRefs: [], status: 'active', tier: 'resident', pinned: true }, 't')
        service.store.insert({ text: 'iOS 上用 @property 动画渐变角度。', coordinates: Matemind, facets: {}, maturity: 'experience', origin: 'agent', sourceRefs: [], status: 'active', tier: 'resident' }, 't')
        service.store.insert({ text: '积分规则', coordinates: { ...Matemind, domain: 'acme积分' }, facets: {}, maturity: 'experience', origin: 'agent', sourceRefs: [], status: 'active', tier: 'resident' }, 't')
        const md = renderEmployeeMemory(service, { id: 'matemind', name: 'Matemind' })
        expect(md).toContain('由 Matemind 从记忆库生成')
        expect(md).toContain('## 原则\n- 📌 只做本地提交。')
        expect(md).toContain('## 经验\n- iOS 上用')
        expect(md).toContain('- acme积分（1 条）')
        const dir = await mkdtemp(join(tmpdir(), 'v2mem-'))
        expect((await writeEmployeeMemory(service, { id: 'matemind', name: 'Matemind' }, dir)).changed).toBe(true)
        expect((await writeEmployeeMemory(service, { id: 'matemind', name: 'Matemind' }, dir)).changed).toBe(false)
        expect(await readFile(join(dir, 'MEMORY.md'), 'utf8')).toContain('常驻 2/20 条')
    })
})

describe('tools and module', () => {
    test('memory_write and memory_search tools, idempotent on request_id', async () => {
        const { service } = makeService()
        const caller = { key: 'line:L1', line: lineOf('L1', Matemind) }
        const written = await memoryWriteTool(service, caller, { text: '构建前带上 web/.env.local。', origin: 'agent', source: [], request_id: 'r1' })
        expect(written).toMatchObject({ action: 'candidate' })
        expect(await memoryWriteTool(service, caller, { text: '构建前带上 web/.env.local。', origin: 'agent', source: [], request_id: 'r1' })).toEqual(written)
        await memoryWriteTool(service, caller, { text: '部署后要在真实页面刷新确认。', origin: 'user_said', source: [], request_id: 'r2' })
        const found = await memorySearchTool(service, lineOf('L1', Matemind), { query: '真实页面刷新', limit: 1 })
        expect(found.hits[0]!.text).toBe('部署后要在真实页面刷新确认。')
        // An agent tool call cannot claim a user edit.
        const edit = await memoryWriteTool(service, caller, { text: '测试前先清掉构建缓存目录。', origin: 'user_edit', source: [], request_id: 'r3' })
        expect(edit).toMatchObject({ action: 'candidate' })
    })

    test('module: routes through the V2 router, tools through the MCP router, status pack for a line', async () => {
        const db = migratedDb()
        const memory = createMemoryModule({ apiKey: null })
        const app = await bootV2({ db, modules: [memory] })
        const hono = new Hono()
        app.router.mount(hono)
        const now = Date.now()
        db.query("INSERT INTO work_lines (id, namespace, kind, root_id, status, created_at, updated_at) VALUES ('ln1', 'default', 'clone', 'ln1', 'running', ?, ?)").run(now, now)
        db.query("INSERT INTO line_specs (line_id, namespace, employee_id, title, brief, coordinates) VALUES ('ln1', 'default', 'matemind', '修部署', '部署后验证', '{}')").run()

        // The user really said it: an agent's word alone is not enough.
        db.query("INSERT INTO line_commands (id, namespace, actor_id, operation, request_id, payload_hash, created_at) VALUES ('c-said', 'default', 'user', 'post', 'c-said', 'h', ?)").run(now)
        db.query("INSERT INTO line_queue (id, namespace, command_id, work_line_id, destination_line_id, control_line_id, sender_line_id, scope, kind, text, status, created_at, updated_at) VALUES ('q-said', 'default', 'c-said', 'ln1', 'ln1', 'ln1', NULL, 'line', 'message', '以后部署完都要在真实页面刷新确认。', 'completed', ?, ?)").run(now, now)
        const caller = { kind: 'line' as const, lineId: 'ln1' as never, sessionId: 's1' as never, bindingVersion: 1 }
        const write = await app.mcp.call('memory_write', caller, { text: '以后部署完都要在真实页面刷新确认。', origin: 'user_said', request_id: 'q1' })
        expect(write.status).toBe(200)
        const id = (write.body as { id: string }).id
        const entry = memory.service!.get(id)!
        expect(entry.coordinates).toEqual({ user: 'default', employee: 'matemind' })

        const search = await app.mcp.call('memory_search', caller, { query: '真实页面' })
        expect((search.body as { hits: Array<{ id: string }> }).hits.map((hit) => hit.id)).toEqual([id])

        const pack = await app.kernel.statusPack.render('ln1')
        expect(pack).toContain('还有 1 条可查') // an experience is not carried
        expect(await app.kernel.statusPack.rules!('ln1')).not.toContain('部署后要在真实页面刷新确认')

        const book = await (await hono.request('/api/v2/memory/book')).json() as { chapters: Array<{ coordinate: string; total: number }> }
        expect(book.chapters).toEqual([expect.objectContaining({ coordinate: '@user:default,@employee:matemind', total: 1 })])
        const list = await (await hono.request('/api/v2/memory/search?scope=@user:default,@employee:matemind')).json() as { total: number }
        expect(list.total).toBe(1)
        const patched = await (await hono.request(`/api/v2/memory/${id}`, { method: 'PATCH', body: JSON.stringify({ text: '部署后必须在真实页面刷新确认。', pinned: true }), headers: { 'content-type': 'application/json' } })).json() as { entry: { id: string; version: number; pinned: boolean } }
        expect(patched.entry).toMatchObject({ version: 2, pinned: true })
        const got = await (await hono.request(`/api/v2/memory/${patched.entry.id}`)).json() as { versions: unknown[]; recalls: { recalled: number } }
        expect(got.versions).toHaveLength(2)
        expect((await hono.request(`/api/v2/memory/${patched.entry.id}/undo`, { method: 'POST' })).status).toBe(200)
        expect(memory.service!.get(patched.entry.id)!.pinned).toBe(false)
        // Undoing the edit itself returns the previous version, which is active again.
        const undone = await (await hono.request(`/api/v2/memory/${patched.entry.id}/undo`, { method: 'POST' })).json() as { entry: { id: string; status: string; version: number } }
        expect(undone.entry).toMatchObject({ id, status: 'active', version: 1 })
        expect(memory.service!.get(patched.entry.id)!.status).toBe('archived')
        const registry = await (await hono.request('/api/v2/memory/registry')).json() as { layers: unknown[]; facets: unknown[] }
        expect(registry.layers).toHaveLength(4)
        expect((await hono.request('/api/v2/memory/nope')).status).toBe(404)
    })

    test('module: user decision event settles a conflict; nightly runs once a day', async () => {
        const db = migratedDb()
        const memory = createMemoryModule({ apiKey: null })
        const clock = new VirtualClock(new Date(2026, 11, 22, 2, 0).getTime())
        const app = await bootV2({ db, clock, modules: [memory] })
        const service = memory.service!
        const a = service.store.insert({ text: '每次加额度 5 份以内', coordinates: OWNER, facets: {}, maturity: 'principle', origin: 'user_said', sourceRefs: [], status: 'active', tier: 'resident' }, 't')
        const b = service.store.insert({ text: '每次加额度 8 份以内', coordinates: OWNER, facets: {}, maturity: 'principle', origin: 'user_said', sourceRefs: [], status: 'candidate', tier: 'on_demand' }, 't')
        service.store.addEdge(b.id, a.id, 'conflicts')
        const inboxId = app.kernel.inbox.put(conflictDecision(b, a))
        expect(act(app.kernel, inboxId, { action: 'answer', choice: `keep:${b.id}` }).ok).toBe(true)
        await app.tick()
        expect(service.get(b.id)!.status).toBe('active')
        expect(service.get(a.id)!.status).toBe('superseded')

        await app.tick()
        expect((db.query('SELECT COUNT(*) AS n FROM memory_jobs').get() as { n: number }).n).toBe(0)
        clock.advance(2 * 3600_000)
        await app.tick()
        await app.tick()
        const jobs = db.query('SELECT status FROM memory_jobs').all() as Array<{ status: string }>
        expect(jobs).toEqual([{ status: 'done' }])
        const digest = db.query("SELECT COUNT(*) AS n FROM inbox_items WHERE kind = 'digest'").get() as { n: number }
        expect(digest.n).toBe(1)
    })
})

describe('legacy import', () => {
    const row = (over: Partial<LegacyMemoryRow>): LegacyMemoryRow => ({ id: 'a1', text: '只做本地提交。', level: 'principle', scope: '', status: 'active', source: 'user_message', said: 1, support: 2, employee_id: null, pinned: 0, created_at: 1, ...over })

    test('maps status, origin, coordinates; skips decisions and archived', () => {
        const root = { layer: 'user', value: 'default' }
        expect(mapLegacy(row({ source: 'decision' }), root)).toEqual({ skip: 'decision' })
        expect(mapLegacy(row({ status: 'archived' }), root)).toEqual({ skip: 'archived' })
        expect(mapLegacy(row({ status: 'pending' }), root)).toMatchObject({ status: 'active', origin: 'user_said' })
        expect(mapLegacy(row({ status: 'pending', source: 'employee_curator', said: 0 }), root)).toMatchObject({ status: 'candidate', origin: 'agent' })
        expect(mapLegacy(row({ scope: 'web-app-wt-motion', employee_id: 'e1' }), root)).toMatchObject({ coordinates: { user: 'default', employee: 'e1', domain: 'web-app' } })
        expect(domainOf('')).toBeNull()
        expect(mapLegacy(row({ text: 'show &lt;sha&gt;', source: 'propose', said: 0 }), root)).toMatchObject({ text: 'show <sha>' })
        expect(mapLegacy(row({ text: 'show &lt;sha&gt;' }), root)).toMatchObject({ text: 'show &lt;sha&gt;' })
    })

    test('import is idempotent on legacy_ref and keeps pinned resident', () => {
        const { service } = makeService({ embed: false })
        const rows = [row({ id: 'a1', pinned: 1 }), row({ id: 'a2', text: '报告先写结论。', source: 'employee_curator', said: 0, status: 'candidate' }), row({ id: 'a3', source: 'decision' })]
        expect(importLegacy(service, rows)).toEqual({ active: 1, candidate: 1, skip_decision: 1 })
        expect(importLegacy(service, rows)).toEqual({ already: 2, skip_decision: 1 })
        const pinned = service.store.listMatching({ line: null, statuses: ['active'] })[0]!
        expect(pinned).toMatchObject({ pinned: true, tier: 'resident', sourceRefs: ['legacy:v1:a1'] })
    })

    test('the character budget trims the pack', async () => {
        const { service } = makeService({ embed: false })
        for (let i = 0; i < 15; i++) service.store.insert({ text: distinctText(i).repeat(8), coordinates: OWNER, facets: {}, maturity: 'principle', origin: 'user_said', sourceRefs: [], status: 'active', tier: 'resident' }, 't')
        const pack = await service.statePack({ lineId: 'Lc', coordinates: OWNER, maxChars: 700 })
        // 96 characters + 60 overhead each: 4 fit in 700.
        expect(pack.injected).toBe(4)
        expect(pack.more).toBe(11)
        expect(pack.markdown.length).toBeLessThanOrEqual(700)
    })
})

describe('material and decisions', () => {
    test('user material is published as a 资料 report, then every sentence goes through the pipeline', async () => {
        const { service } = makeService({ embed: false })
        const created: Array<{ title: string; markdown: string }> = []
        const withReports = new MemoryService({
            db: service.store.db, namespace: 'default', now: () => Date.now(), judge: scriptedJudge(), extractor: new SentenceSplitter(), inbox: new MemoryInboxCollector(),
            reports: { async create(input) { created.push(input); return { id: 'rp1' } } }
        })
        const { reportId, outcomes } = await withReports.ingestMaterial({ title: '交付规范', text: '报告先写结论和关键数字。\n截图写本机绝对路径。', coordinates: OWNER })
        expect(reportId).toBe('rp1')
        expect(created[0]!.title).toBe('资料：交付规范')
        expect(outcomes.map((outcome) => outcome.action)).toEqual(['created', 'created'])
        const entries = withReports.store.listMatching({ line: OWNER, statuses: ['active'] })
        expect(entries.every((entry) => entry.origin === 'material' && entry.sourceRefs.includes('report:rp1'))).toBe(true)
    })

    test('a facet value card comes from the data and is applied from the answer; 升为原则 has no card, and a promotion still works', () => {
        const { service, db, inbox } = makeService({ embed: false })
        const e = service.store.insert({ text: '部署前先跑类型检查。', coordinates: OWNER, facets: { maturity: [{ value: 'experience', confidence: 1 }] }, maturity: 'experience', origin: 'agent', sourceRefs: ['line:x'], status: 'active', tier: 'resident', support: 5 }, 't')
        upsertFacetValue(db, 'topic', { value: '渠道', covers: 'Distribution channel.', status: 'trial' })
        expect(service.decisions().promote).toHaveLength(1)
        expect(morningReport(service, 0).markdown).toContain('有 1 条经验常被用上')
        expect(service.postDecisions()).toBe(1)
        expect(service.postDecisions()).toBe(1)
        expect(inbox.items.map((item) => [item.dedupeKey, item.count])).toEqual([['memory:facet_value:topic:渠道', 2]])
        expect(service.applyDecision(`memory:promote:${e.id}`, 'promote')).toBe(true)
        expect(service.get(e.id)!.maturity).toBe('principle')
        expect(service.applyDecision('memory:facet_value:topic:渠道', 'accept')).toBe(true)
        expect(listFacets(db).find((facet) => facet.key === 'topic')!.values.find((value) => value.value === '渠道')!.status).toBe('active')
        expect(service.decisions().promote).toHaveLength(0)
        expect(service.applyDecision('lines:x:y', 'z')).toBe(false)
    })
})

describe('robustness', () => {
    test('a failing judge (budget used up) does not lose the write', async () => {
        const { service, db } = makeService({ embed: false })
        const failing = new MemoryService({ db, namespace: 'default', now: () => Date.now(), judge: { async ask() { throw new BudgetError('memory API budget of $8 used up') } }, extractor: new SentenceSplitter(), inbox: new MemoryInboxCollector() })
        expect(await failing.write({ text: '推送只在当轮明说时做。', origin: 'user_said', coordinates: OWNER, actor: 't' })).toEqual([expect.objectContaining({ action: 'created', status: 'active' })])
        expect(await failing.write({ text: '构建前先清缓存可能更稳。', origin: 'agent', coordinates: OWNER, actor: 't' })).toEqual([expect.objectContaining({ action: 'created', status: 'candidate' })])
        expect(await failing.write({ text: 'token 是 sk-abcdefgh12345678', origin: 'user_said', coordinates: OWNER, actor: 't' })).toEqual([{ action: 'dropped', reason: 'secret' }])
        expect((db.query("SELECT COUNT(*) AS n FROM memory_changes WHERE action = 'judge_fallback'").get() as { n: number }).n).toBe(3)
        void service
    })

    test('the spend ledger refuses calls over the cap', () => {
        const { service } = makeService({ embed: false })
        const ledger = new SpendLedger(service.store, 0.01)
        ledger.book('jev', 0.006, 300)
        expect(() => ledger.check()).not.toThrow()
        ledger.book('embed', 0.005, 100)
        expect(() => ledger.check()).toThrow(BudgetError)
    })

    test('backfill embeds entries without a vector, then search finds them by meaning', async () => {
        const { service } = makeService()
        const entry = service.store.insert({ text: '部署后要在真实页面刷新确认', coordinates: OWNER, facets: {}, maturity: 'principle', origin: 'user_said', sourceRefs: [], status: 'active', tier: 'resident' }, 't')
        expect(service.store.vectors([entry.id]).size).toBe(0)
        expect(await service.backfillEmbeddings()).toBe(1)
        expect(await service.backfillEmbeddings()).toBe(0)
        const hits = await service.search({ query: '真实页面刷新确认一下', limit: 3 }, { id: null, coordinates: OWNER })
        expect(hits[0]!.via).toContain('vector')
    })
})

describe('decisions as raw material', () => {
    test('every decision is a record; only a lasting one becomes a memory with a source edge', async () => {
        const { service, db } = makeService({ embed: false, script: { lasting: (c) => (c.includes('以后') ? 0.9 : 0.2) } })
        const once = await service.recordDecision({ question: '员工绑定这次一起做吗', options: ['一起做', '分开做'], choice: '一起做', decidedBy: 'user', coordinates: OWNER })
        expect(once.outcome).toEqual({ action: 'dropped', reason: 'progress' })
        const rule = await service.recordDecision({ question: '以后报告链接要不要先验证', options: ['要', '不要'], choice: '要', decidedBy: 'user', coordinates: OWNER, sourceRef: 'inbox:ib1' })
        expect(rule.outcome).toMatchObject({ action: 'created', status: 'active' })
        expect((db.query('SELECT COUNT(*) AS n FROM decision_records').get() as { n: number }).n).toBe(2)
        const id = (rule.outcome as { id: string }).id
        expect(service.store.edges(id)).toContainEqual({ fromId: id, toRef: `decision:${rule.decisionId}`, kind: 'source' })
        expect(service.get(id)!.origin).toBe('decision')
    })

    test('related is one undirected edge from the smaller id', () => {
        const { service } = makeService({ embed: false })
        const a = service.store.insert({ text: 'A 条', coordinates: OWNER, facets: {}, maturity: 'fact', origin: 'user_said', sourceRefs: [], status: 'active', tier: 'on_demand' }, 't')
        const b = service.store.insert({ text: 'B 条', coordinates: OWNER, facets: {}, maturity: 'fact', origin: 'user_said', sourceRefs: [], status: 'active', tier: 'on_demand' }, 't')
        expect(service.relate(b.id, a.id)).toBe(true)
        expect(service.relate(a.id, b.id)).toBe(true)
        const [small, big] = [a.id, b.id].sort()
        expect(service.store.edges(a.id).filter((edge) => edge.kind === 'related')).toEqual([{ fromId: small!, toRef: big!, kind: 'related' }])
    })
})

describe('inbox card format', () => {
    test('dedupeKey equals payload.source and starts with memory:<kind>:', () => {
        const cards = [
            conflictDecision({ id: 'mem_b', text: 'B' }, { id: 'mem_a', text: 'A' }),
            conflictDecision({ id: 'mem_a', text: 'A' }, { id: 'mem_b', text: 'B' })
        ]
        for (const card of cards) {
            const payload = card.payload as { source: string }
            expect(card.dedupeKey).toBe(payload.source)
            expect(payload.source).toBe('memory:conflict:mem_a:mem_b')
        }
    })
})

describe('outbox memory.ingest', () => {
    test('a delivery marks used recalls and goes through the pipeline, once per outbox id', async () => {
        const db = migratedDb()
        const memory = createMemoryModule({ apiKey: null })
        const app = await bootV2({ db, modules: [memory] })
        const service = memory.service!
        const now = Date.now()
        db.query("INSERT INTO work_lines (id, namespace, kind, root_id, status, created_at, updated_at) VALUES ('ln2', 'default', 'clone', 'ln2', 'running', ?, ?)").run(now, now)
        db.query("INSERT INTO line_specs (line_id, namespace, employee_id, title, coordinates) VALUES ('ln2', 'default', 'matemind', '部署', '{}')").run()
        db.query("INSERT INTO deliveries (id, namespace, line_id, kind, text, created_at) VALUES ('dv1', 'default', 'ln2', 'result', '部署做完了。经验：构建前要带上 web/.env.local，否则地址会缺。', ?)").run(now)
        const old = service.store.insert({ text: '构建前带上 web/.env.local', coordinates: { user: 'default', employee: 'matemind' }, facets: {}, maturity: 'experience', origin: 'agent', sourceRefs: ['line:x'], status: 'candidate', tier: 'on_demand' }, 't')
        service.store.recall(old.id, 'ln2', 'inject', null, 1)

        const handler = app.kernel.outboxHandlers.get('memory.ingest')
        await handler({ sourceRef: 'delivery:dv1', lineId: 'ln2' }, { id: 'ob1', attempt: 1 })
        await handler({ sourceRef: 'delivery:dv1', lineId: 'ln2' }, { id: 'ob1', attempt: 2 })
        expect(await ingest(service, app.kernel, { sourceRef: 'delivery:dv1', lineId: 'ln2' }, 'ob1')).toBe('already')
        expect(await ingest(service, app.kernel, { sourceRef: 'report:r1', lineId: null }, 'ob2')).toBe('skipped')

        const written = service.store.listMatching({ line: null, statuses: ['active', 'candidate'] }).filter((entry) => entry.sourceRefs.includes('delivery:dv1'))
        expect(written.length).toBeGreaterThan(0)
        expect(written.every((entry) => entry.coordinates.employee === 'matemind')).toBe(true)
        expect((db.query("SELECT COUNT(*) AS n FROM memory_changes WHERE action = 'ingest' AND actor = 'outbox:ob1'").get() as { n: number }).n).toBe(1)
    })
})

function legacyFixture(): Database {
    const v1 = new Database(':memory:')
    v1.exec(`CREATE TABLE memories (id TEXT, namespace TEXT, text TEXT, level TEXT, scope TEXT, status TEXT, source TEXT, said INTEGER, support INTEGER, employee_id TEXT, pinned INTEGER, created_at INTEGER, session_id TEXT);
        CREATE TABLE memory_vectors (memory_id TEXT, namespace TEXT, model TEXT, vector TEXT);
        CREATE TABLE memory_links (namespace TEXT, from_id TEXT, to_id TEXT);
        CREATE TABLE employee_inbox (id TEXT, namespace TEXT, employee_id TEXT, kind TEXT, text TEXT, status TEXT, created_at INTEGER);`)
    const ins = v1.query('INSERT INTO memories VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
    ins.run('m1', 'default', '只做本地提交。', 'principle', '', 'active', 'user_message', 1, 1, null, 1, 1, null)
    ins.run('m2', 'default', '构建前带上 env 文件。', 'experience', 'matemind', 'candidate', 'employee_curator', 0, 1, 'e1', 0, 2, null)
    ins.run('m3', 'default', '情境：要不要本地提交；选项：提交/不提交；你选了：提交', 'principle', '', 'active', 'decision', 1, 1, null, 0, 3, 's1')
    ins.run('m4', 'default', '情境：旧的；选项：a/b；你选了：a', 'principle', '', 'archived', 'decision', 0, 1, 'e1', 0, 4, null)
    ins.run('m5', 'default', '旧的归档记忆', 'fact', '', 'archived', 'user_message', 1, 1, null, 0, 5, null)
    v1.query('INSERT INTO memory_vectors VALUES (?, ?, ?, ?)').run('m1', 'default', 'openai/text-embedding-3-small', JSON.stringify([0.1, 0.2, 0.3]))
    v1.query('INSERT INTO memory_links VALUES (?, ?, ?)').run('default', 'm2', 'm1')
    v1.query('INSERT INTO employee_inbox VALUES (?, ?, ?, ?, ?, ?, ?)').run('i1', 'default', 'e1', 'memory', '截图要真机看。', 'new', 6)

    return v1
}

describe('migrateLegacyMemory', () => {
    test('memories, vectors, all decisions, links and untidied inbox memories, idempotent', () => {
        const v1 = new Database(':memory:')
        v1.exec(`CREATE TABLE memories (id TEXT, namespace TEXT, text TEXT, level TEXT, scope TEXT, status TEXT, source TEXT, said INTEGER, support INTEGER, employee_id TEXT, pinned INTEGER, created_at INTEGER, session_id TEXT);
            CREATE TABLE memory_vectors (memory_id TEXT, namespace TEXT, model TEXT, vector TEXT);
            CREATE TABLE memory_links (namespace TEXT, from_id TEXT, to_id TEXT);
            CREATE TABLE employee_inbox (id TEXT, namespace TEXT, employee_id TEXT, kind TEXT, text TEXT, status TEXT, created_at INTEGER);`)
        const ins = v1.query('INSERT INTO memories VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
        ins.run('m1', 'default', '只做本地提交。', 'principle', '', 'active', 'user_message', 1, 1, null, 1, 1, null)
        ins.run('m2', 'default', '构建前带上 env 文件。', 'experience', 'matemind', 'candidate', 'employee_curator', 0, 1, 'e1', 0, 2, null)
        ins.run('m3', 'default', '情境：要不要本地提交；选项：提交/不提交；你选了：提交', 'principle', '', 'active', 'decision', 1, 1, null, 0, 3, 's1')
        ins.run('m4', 'default', '情境：旧的；选项：a/b；你选了：a', 'principle', '', 'archived', 'decision', 0, 1, 'e1', 0, 4, null)
        ins.run('m5', 'default', '旧的归档记忆', 'fact', '', 'archived', 'user_message', 1, 1, null, 0, 5, null)
        v1.query('INSERT INTO memory_vectors VALUES (?, ?, ?, ?)').run('m1', 'default', 'openai/text-embedding-3-small', JSON.stringify([0.1, 0.2, 0.3]))
        v1.query('INSERT INTO memory_links VALUES (?, ?, ?)').run('default', 'm2', 'm1')
        v1.query('INSERT INTO employee_inbox VALUES (?, ?, ?, ?, ?, ?, ?)').run('i1', 'default', 'e1', 'memory', '截图要真机看。', 'new', 6)

        const { service, db } = makeService({ embed: false })
        const first = migrateLegacyMemory(service, v1)
        expect(Object.keys(first).sort()).toEqual(Object.keys(LEGACY_COUNT_KEYS).sort())
        expect(first).toMatchObject({ memory_imported: 2, memory_active: 1, memory_candidate: 1, memory_skip_archived: 1, memory_skip_decision: 1, vector_copied: 1, decision_record: 2, link_related: 1, inbox_candidate: 1 })
        expect(migrateLegacyMemory(service, v1)).toMatchObject({ memory_imported: 0, memory_already: 2, decision_record: 0, decision_already: 2, inbox_candidate: 0, inbox_already: 1 })
        const records = db.query('SELECT question, options, choice, decided_by FROM decision_records ORDER BY created_at').all() as Array<{ question: string; options: string; choice: string; decided_by: string }>
        expect(records[0]).toEqual({ question: '要不要本地提交', options: '["提交","不提交"]', choice: '提交', decided_by: 'user' })
        expect(records[1]!.decided_by).toBe('employee')
        expect((db.query("SELECT COUNT(*) AS n FROM memory_edges WHERE kind = 'related'").get() as { n: number }).n).toBe(1)
        const inboxEntry = service.store.listMatching({ line: null, statuses: ['candidate'] }).find((entry) => entry.text === '截图要真机看。')!
        expect(inboxEntry.coordinates).toEqual({ user: 'default', employee: 'e1' })
        expect(service.store.vectors(service.store.listMatching({ line: null, statuses: ['active'] }).map((entry) => entry.id)).size).toBe(1)
    })
})

describe('user message via outbox memory.ingest message:<id> (AD-21: read-only line_queue)', () => {
    test('a lasting rule from the user becomes an active user_said memory; a task instruction, a notice and an agent row do not', async () => {
        const db = migratedDb()
        const memory = createMemoryModule({ apiKey: null })
        const app = await bootV2({ db, modules: [memory] })
        // Gate on "lasting" by wording, like Jev on clear cases.
        app.kernel.judge = { async ask(questions) { return questions.map((q) => ({ id: q.id, probabilities: { yes: q.id === 'lasting' && q.candidate.includes('以后') ? 0.9 : q.id === 'keep' ? 0.9 : 0 } })) } }
        const now = Date.now()
        db.query("INSERT INTO work_lines (id, namespace, kind, root_id, status, created_at, updated_at) VALUES ('ln3', 'default', 'main', 'ln3', 'running', ?, ?)").run(now, now)
        db.query("INSERT INTO line_specs (line_id, namespace, employee_id, title, coordinates) VALUES ('ln3', 'default', 'matemind', '主线', '{}')").run()
        const cmd = db.query("INSERT INTO line_commands (id, namespace, actor_id, operation, request_id, payload_hash, created_at) VALUES (?, 'default', ?, 'post', ?, 'h', ?)")
        const q = db.query("INSERT INTO line_queue (id, namespace, command_id, work_line_id, destination_line_id, control_line_id, sender_line_id, scope, kind, text, status, created_at, updated_at) VALUES (?, 'default', ?, 'ln3', 'ln3', 'ln3', NULL, 'line', ?, ?, 'completed', ?, ?)")
        cmd.run('c1', 'user', 'r1', now); q.run('q1', 'c1', 'message', '以后报告链接发出前都先 curl 验证 200。', now, now)
        cmd.run('c2', 'user', 'r2', now); q.run('q2', 'c2', 'message', '把这个按钮改成蓝色，然后提交。', now, now)
        cmd.run('c3', 'user', 'r3', now); q.run('q3', 'c3', 'notice', '以后这条是系统通知，不算用户的话。', now, now)
        cmd.run('c5', 'user', 'r5', now); q.run('q5', 'c5', 'message', `把首页的标题改短一点。${BACKGROUND_MARK}相关的一件事：以后标题都不超过 12 个字。`, now, now)
        cmd.run('c4', 'system:scheduler', 'r4', now); q.run('q4', 'c4', 'trigger', '以后每天 9 点跑体检。', now, now)

        const handler = app.kernel.outboxHandlers.get('memory.ingest')
        for (const [id, ob] of [['q1', 'o1'], ['q2', 'o2'], ['q3', 'o3'], ['q4', 'o4'], ['q5', 'o5'], ['q1', 'o1']] as const) {
            await handler({ sourceRef: `message:${id}`, lineId: 'ln3' }, { id: ob, attempt: 1 })
        }
        const entries = memory.service!.store.listMatching({ line: null, statuses: ['active', 'candidate'] })
        expect(entries.map((entry) => [entry.text, entry.origin, entry.status])).toEqual([['以后报告链接发出前都先 curl 验证 200。', 'user_said', 'active']])
        expect(entries[0]!.coordinates).toEqual({ user: 'default', employee: 'matemind' })
        expect(entries[0]!.sourceRefs).toEqual(expect.arrayContaining(['message:q1', 'line:ln3']))
        expect(await ingest(memory.service!, app.kernel, { sourceRef: 'message:q1', lineId: 'ln3' }, 'o1')).toBe('already')
        // The same message through the user_message event is not ingested twice.
        app.kernel.events.append({ type: 'user_message', lineId: 'ln3' as never, data: { messageId: 'q1' }, actor: 'user' })
        await app.tick()
        expect(memory.service!.store.listMatching({ line: null, statuses: ['active', 'candidate'] })).toHaveLength(1)
        expect(await ingestUserMessage(memory.service!, app.kernel, 'q1')).toBe('already')
    })
})

describe('without a model that judges', () => {
    test('only words that say it holds from now on become a rule; a task and a one-time choice do not', async () => {
        const db = migratedDb(), memory = createMemoryModule({ apiKey: null }), app = await bootV2({ db, modules: [memory] }), now = Date.now()
        db.query("INSERT INTO work_lines (id, namespace, kind, root_id, status, created_at, updated_at) VALUES ('ln5', 'default', 'main', 'ln5', 'running', ?, ?)").run(now, now)
        db.query("INSERT INTO line_specs (line_id, namespace, employee_id, title, coordinates) VALUES ('ln5', 'default', 'matemind', '主线', '{}')").run()
        const said = ['把这个按钮改成蓝色，然后提交。', 'Draw a winter poster for the shop window', '这个以后再说，先把首页做完。', '点了保存以后页面白屏，修一下。', '两周以后提醒我续费域名', '这个接口每次都报 500，查一下原因。', '页面永远在转圈，看一下', 'Never mind, keep it as it was', '以后端返回的数据为准，改一下这个页面。', '按钮没反应，以后台日志为准查一下。', 'Always shows a blank page after login, please fix', '《报告》我定了：以后封面都用竖版吗？ → 不用', 'The menu is always open on phones, please fix it', 'Always ask me before you spend money', '以后花钱之前都要先问我。', 'Good work. From now on, put the pictures in the text']
        const handler = app.kernel.outboxHandlers.get('memory.ingest')
        for (const [i, text] of said.entries()) {
            db.query("INSERT INTO line_commands (id, namespace, actor_id, operation, request_id, payload_hash, created_at) VALUES (?, 'default', 'user', 'post', ?, 'h', ?)").run(`oc${i}`, `or${i}`, now)
            db.query("INSERT INTO line_queue (id, namespace, command_id, work_line_id, destination_line_id, control_line_id, sender_line_id, scope, kind, text, status, created_at, updated_at) VALUES (?, 'default', ?, 'ln5', 'ln5', 'ln5', NULL, 'line', 'message', ?, 'completed', ?, ?)").run(`oq${i}`, `oc${i}`, text, now, now)
            await handler({ sourceRef: `message:oq${i}`, lineId: 'ln5' }, { id: `oo${i}`, attempt: 1 })
        }
        const kept = () => new Set(memory.service!.store.listMatching({ line: null, statuses: ['active', 'candidate'] }).flatMap((e) => e.sourceRefs.filter((r) => r.startsWith('message:'))))
        expect([...kept()].sort()).toEqual(['message:oq13', 'message:oq14', 'message:oq15'])
        // Of the last one only the sentence that is the rule.
        expect(memory.service!.store.listMatching({ line: null, statuses: ['active'] }).map((e) => e.text).sort()).toEqual(['Always ask me before you spend money', 'Good work. From now on, put the pictures in the text', '以后花钱之前都要先问我。'].sort())
        await memory.service!.recordDecision({ question: '以后保存成功都跳到哪一页', options: ['订单页', '首页'], choice: '订单页', decidedBy: 'user', coordinates: { user: 'default' } })
        expect(memory.service!.store.listMatching({ line: null, statuses: ['active', 'candidate'] }).some((e) => e.origin === 'decision')).toBe(false)
    })
})

describe('user message via the user_message event (v2-lines 48b999e27)', () => {
    test('the event alone brings a lasting rule in', async () => {
        const db = migratedDb()
        const memory = createMemoryModule({ apiKey: null })
        const app = await bootV2({ db, modules: [memory] })
        app.kernel.judge = { async ask(questions) { return questions.map((q) => ({ id: q.id, probabilities: { yes: q.id === 'lasting' && q.candidate.includes('以后') ? 0.9 : q.id === 'keep' ? 0.9 : 0 } })) } }
        const now = Date.now()
        db.query("INSERT INTO work_lines (id, namespace, kind, root_id, status, created_at, updated_at) VALUES ('ln4', 'default', 'main', 'ln4', 'running', ?, ?)").run(now, now)
        db.query("INSERT INTO line_specs (line_id, namespace, employee_id, title, coordinates) VALUES ('ln4', 'default', 'matemind', '主线', '{}')").run()
        db.query("INSERT INTO line_commands (id, namespace, actor_id, operation, request_id, payload_hash, created_at) VALUES ('c9', 'default', 'user', 'post', 'r9', 'h', ?)").run(now)
        db.query("INSERT INTO line_queue (id, namespace, command_id, work_line_id, destination_line_id, control_line_id, sender_line_id, scope, kind, text, status, created_at, updated_at) VALUES ('q9', 'default', 'c9', 'ln4', 'ln4', 'ln4', NULL, 'line', 'message', '以后改动先截真实页面再推送。', 'completed', ?, ?)").run(now, now)
        app.kernel.events.append({ type: 'user_message', lineId: 'ln4' as never, data: { messageId: 'q9' }, actor: 'user', dedupeKey: 'user_message:q9' })
        await app.tick()
        const entries = memory.service!.store.listMatching({ line: null, statuses: ['active'] })
        expect(entries.map((entry) => [entry.text, entry.origin])).toEqual([['以后改动先截真实页面再推送。', 'user_said']])
    })
})

describe('migration is reproducible (chaos scenario 19, G1)', () => {
    test('two runs into two empty databases give identical rows in every memory table', () => {
        const run = () => {
            const { service, db } = makeService({ embed: false, now: () => 1_700_000_000_000 })
            migrateLegacyMemory(service, legacyFixture())
            return db
        }
        const a = run()
        const b = run()
        for (const table of ['memory_entries', 'memory_entry_tags', 'memory_edges', 'memory_changes', 'decision_records']) {
            const rows = (db: Database) => JSON.stringify(db.query(`SELECT * FROM ${table} ORDER BY 1, 2`).all())
            expect(rows(a)).toBe(rows(b))
        }
        const ids = (a.query('SELECT id FROM memory_entries').all() as Array<{ id: string }>).map((row) => row.id)
        expect(ids.every((id) => id.startsWith('mem_v1_'))).toBe(true)
    })
})

describe('the inbox is the only gate for decisions (ARCHITECTURE §3.6)', () => {
    test('book.pendingDecisions equals the open memory: decision cards in the inbox; every detected decision is put there once', async () => {
        const db = migratedDb()
        const memory = createMemoryModule({ apiKey: null })
        const app = await bootV2({ db, modules: [memory] })
        const service = memory.service!
        const hono = new Hono()
        app.router.mount(hono)
        // One of each kind that asks: trial facet value, trial layer, conflict. A lesson used a lot asks nothing.
        service.store.insert({ text: '部署前先跑类型检查。', coordinates: { user: 'default' }, facets: {}, maturity: 'experience', origin: 'agent', sourceRefs: ['line:x'], status: 'active', tier: 'resident', support: 6 }, 't')
        upsertFacetValue(db, 'topic', { value: '渠道', covers: 'Distribution channel.', status: 'trial' })
        upsertLayer(db, { ...PROJECT_LAYER, status: 'trial' })
        const a = service.store.insert({ text: '每次加额度 5 份以内', coordinates: { user: 'default' }, facets: {}, maturity: 'principle', origin: 'user_said', sourceRefs: [], status: 'active', tier: 'resident' }, 't')
        const b = service.store.insert({ text: '每次加额度 8 份以内', coordinates: { user: 'default' }, facets: {}, maturity: 'principle', origin: 'user_said', sourceRefs: [], status: 'candidate', tier: 'on_demand' }, 't')
        service.store.addEdge(b.id, a.id, 'conflicts')

        const count = () => (db.query("SELECT COUNT(*) AS n FROM inbox_items WHERE kind = 'decision' AND status IN ('open','seen') AND json_extract(payload, '$.source') LIKE 'memory:%'").get() as { n: number }).n
        const book = async () => (await (await hono.request('/api/v2/memory/book')).json() as { pendingDecisions: number }).pendingDecisions
        expect(await book()).toBe(2)
        expect(service.postConflicts()).toBe(1) // the night asks about conflicts
        expect(service.postConflicts()).toBe(0)
        expect(count()).toBe(3)
        // Asking again (book, the 5-minute tick, the night) neither adds cards nor raises their count.
        expect(await book()).toBe(3)
        service.postDecisions()
        await app.tick()
        expect((db.query("SELECT MAX(count) AS n FROM inbox_items WHERE kind = 'decision'").get() as { n: number }).n).toBe(1)
        const sources = (db.query("SELECT dedupe_key AS k, json_extract(payload, '$.source') AS s FROM inbox_items WHERE kind = 'decision'").all() as Array<{ k: string; s: string }>)
        expect(sources.every((row) => row.k === row.s)).toBe(true)
        expect(sources.map((row) => row.s.split(':').slice(0, 2).join(':')).sort()).toEqual(['memory:conflict', 'memory:facet_value', 'memory:layer'])

        // Answering one closes it and applies it; the count follows the inbox.
        const layerCard = db.query("SELECT id FROM inbox_items WHERE dedupe_key = 'memory:layer:project'").get() as { id: string }
        expect(act(app.kernel, layerCard.id, { action: 'answer', choice: 'accept' }).ok).toBe(true)
        await app.tick()
        expect((db.query("SELECT status FROM address_layers WHERE key = 'project'").get() as { status: string }).status).toBe('active')
        expect(await book()).toBe(2)
        expect(count()).toBe(2)
    })
})

describe('decision cards carry employeeId (web avatars)', () => {
    test('conflict cards take the employee coordinate; registry cards and the digest have none', async () => {
        const db = migratedDb()
        const memory = createMemoryModule({ apiKey: null })
        const app = await bootV2({ db, modules: [memory] })
        const service = memory.service!
        const emp = { user: 'default', employee: 'e7' }
        service.store.insert({ text: '部署前先跑类型检查。', coordinates: emp, facets: {}, maturity: 'experience', origin: 'agent', sourceRefs: ['line:x'], status: 'active', tier: 'resident', support: 6 }, 't')
        service.store.insert({ text: 'Acme 结账只在远端机器上跑。', coordinates: { user: 'default', domain: 'acme' }, facets: {}, maturity: 'experience', origin: 'agent', sourceRefs: ['line:x'], status: 'active', tier: 'resident', support: 6 }, 't')
        const a = service.store.insert({ text: '每次加额度 5 份以内', coordinates: emp, facets: {}, maturity: 'principle', origin: 'user_said', sourceRefs: [], status: 'active', tier: 'resident' }, 't')
        const b = service.store.insert({ text: '每次加额度 8 份以内', coordinates: emp, facets: {}, maturity: 'principle', origin: 'user_said', sourceRefs: [], status: 'candidate', tier: 'on_demand' }, 't')
        service.store.addEdge(b.id, a.id, 'conflicts')
        upsertFacetValue(db, 'topic', { value: '渠道', covers: 'Distribution channel.', status: 'trial' })
        service.postDecisions()
        await runNightly(service, { since: 0 })
        const rows = db.query("SELECT kind, employee_id AS e, json_extract(payload, '$.source') AS s, dedupe_key AS k FROM inbox_items").all() as Array<{ kind: string; e: string | null; s: string | null; k: string }>
        const byPrefix = (prefix: string) => rows.filter((row) => (row.s ?? row.k).startsWith(prefix)).map((row) => row.e)
        expect(byPrefix('memory:conflict')).toEqual(['e7'])
        expect(byPrefix('memory:promote')).toEqual([])
        expect(byPrefix('memory:facet_value')).toEqual([null])
        expect(byPrefix('memory:morning')).toEqual([null])
        void app
    })
})

describe('answering a memory card through the real inbox (card stayed under 要你定)', () => {
    test('after inboxAct answer: book.pendingDecisions is 0, no open memory card, the answer is applied and the card is not put again', async () => {
        const db = migratedDb()
        const memory = createMemoryModule({ apiKey: null })
        const app = await bootV2({ db, modules: [inboxModule, memory] })
        const hono = new Hono()
        app.router.mount(hono)
        const service = memory.service!
        const entry = service.store.insert({ text: 'Acme 结账只在远端机器上跑。', coordinates: { user: 'default', domain: 'acme' }, facets: {}, maturity: 'experience', origin: 'agent', sourceRefs: ['line:x'], status: 'active', tier: 'resident', support: 5 }, 't')
        const json = async (path: string, init?: RequestInit) => (await hono.request(path, init)).json() as Promise<any>
        app.kernel.inbox.put(promoteDecision(entry) as never) // one from an older version
        expect((await json('/api/v2/memory/book')).pendingDecisions).toBe(1)
        const card = (await json('/api/v2/inbox?status=open&kind=decision')).items.find((item: any) => item.payload.source === `memory:promote:${entry.id}`)
        expect(card).toBeTruthy()

        const res = await hono.request(`/api/v2/inbox/${card.id}/act`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action: 'answer', choice: 'keep' }) })
        expect(res.status).toBe(200)
        await app.tick()

        expect((await json('/api/v2/memory/book')).pendingDecisions).toBe(0)
        expect((await json('/api/v2/inbox?status=open&kind=decision')).items.filter((item: any) => item.payload.source?.startsWith('memory:'))).toEqual([])
        const all = (await json('/api/v2/inbox?status=all&kind=decision')).items.filter((item: any) => item.payload.source?.startsWith('memory:'))
        expect(all.map((item: any) => [item.status, item.payload.answer])).toEqual([['done', 'keep']])
        expect(service.get(entry.id)!.support).toBe(1)
        // The 5-minute pass and book() do not bring it back.
        service.postDecisions()
        await json('/api/v2/memory/book')
        expect((await json('/api/v2/memory/book')).pendingDecisions).toBe(0)
    })
})

describe('memory tree and node (tree view of the memory page)', () => {
    const seed = () => {
        const { service, db } = makeService({ embed: false })
        const u = { user: 'default' }
        const add = (text: string, coordinates: Record<string, string>, extra: Record<string, unknown> = {}) =>
            service.store.insert({ text, coordinates, facets: { topic: [{ value: '工程与部署', confidence: 1 }] }, maturity: 'experience', origin: 'agent', sourceRefs: ['line:x'], status: 'active', tier: 'resident', ...extra }, 't')
        const a = add('你的规则', u)
        const b = add('员工一的经验', { ...u, employee: 'e1' })
        const c = add('员工一在 acme 的经验', { ...u, employee: 'e1', domain: 'acme' })
        const d = add('acme 领域通用规则', { ...u, domain: 'acme' })
        const e = add('员工二在 acme 一件事上的经验', { ...u, employee: 'e2', domain: 'acme', item: 'i9' })
        return { service, db, ids: { a: a.id, b: b.id, c: c.id, d: d.id, e: e.id } }
    }

    test('employee view: 你 → 员工 → 领域 → 事项, counts add up to the total, cross-branch memories are shared not double counted', () => {
        const { service, ids } = seed()
        const tree = memoryTree(service, { view: 'employee' })
        expect(tree.layers.map((layer) => layer.key)).toEqual(['user', 'employee', 'domain', 'item'])
        expect(tree.total).toBe(5)
        const sum = (node: MemoryTreeNode): number => node.own + node.children.reduce((acc, child) => acc + sum(child), 0)
        expect(sum(tree.root)).toBe(5)
        const find = (node: MemoryTreeNode, coordinate: string): MemoryTreeNode | undefined => node.coordinate === coordinate ? node : node.children.map((child) => find(child, coordinate)).find(Boolean)
        expect(find(tree.root, '@user:default,@employee:e1')).toMatchObject({ own: 1, total: 2 })
        // The acme-domain memory hangs on 你 → Acme 领域, and also holds under each employee's acme node.
        expect(find(tree.root, '@user:default,@domain:acme')).toMatchObject({ label: 'Acme 领域', own: 1, total: 1 })
        expect(find(tree.root, '@user:default,@employee:e1,@domain:acme')).toMatchObject({ own: 1, total: 1, shared: 1 })
        expect(find(tree.root, '@user:default,@employee:e2,@domain:acme')).toMatchObject({ own: 0, total: 1, shared: 1 })
        void ids
    })

    test('domain view: 你 → 领域 → 员工 → 事项; facet filter applies', () => {
        const { service } = seed()
        const tree = memoryTree(service, { view: 'domain' })
        expect(tree.layers.map((layer) => layer.key)).toEqual(['user', 'domain', 'employee', 'item'])
        const acme = tree.root.children.find((child) => child.coordinate === '@user:default,@domain:acme')!
        expect(acme).toMatchObject({ own: 1, total: 3 })
        expect(acme.children.map((child) => child.coordinate).sort()).toEqual(['@user:default,@domain:acme,@employee:e1', '@user:default,@domain:acme,@employee:e2'])
        expect(memoryTree(service, { view: 'domain', facet: 'topic:审美' }).total).toBe(0)
        expect(memoryTree(service, { view: 'domain', facet: 'topic:工程与部署' }).total).toBe(5)
    })

    test('node: here, inherited (from above and from the domain branch), alsoIn, and the real injection preview without recalls', async () => {
        const { service, db, ids } = seed()
        const node = await memoryNode(service, { view: 'employee', coords: { employee: 'e1', domain: 'acme' } })
        expect(node.coordinate).toBe('@user:default,@employee:e1,@domain:acme')
        expect(node.here.map((item) => item.entry.id)).toEqual([ids.c])
        expect(node.inherited.map((item) => [item.entry.id, item.from]).sort()).toEqual([
            [ids.a, '@user:default'], [ids.b, '@user:default,@employee:e1'], [ids.d, '@user:default,@domain:acme']
        ].sort())
        const domainNode = await memoryNode(service, { view: 'employee', coords: { domain: 'acme' } })
        expect(domainNode.here[0]!.alsoIn.sort()).toEqual(['@user:default,@employee:e1,@domain:acme', '@user:default,@employee:e2,@domain:acme'])
        expect(node.injection).toMatchObject({ injected: 0, cutByCount: 0, cutByChars: 0, budget: { total: 60, maxChars: 6000 } })
        expect(node.injection.breakdown).toEqual({ injected: 0, byLayerLimit: 0, notActive: 0, byCount: 0, byChars: 0, outsideBlocks: 0, lookedUp: 4 })
        expect(node.injection.blocks.map((block) => [block.layer, block.count])).toEqual([['user', 0], ['employee', 0], ['domain', 0]])
        expect((db.query('SELECT COUNT(*) AS n FROM memory_recalls').get() as { n: number }).n).toBe(0)
    })

    test('injection preview reports what the budgets cut', async () => {
        const { service } = makeService({ embed: false })
        for (let i = 0; i < 15; i++) service.store.insert({ text: distinctText(i).repeat(8), coordinates: { user: 'default' }, facets: {}, maturity: 'principle', origin: 'user_said', sourceRefs: [], status: 'active', tier: 'resident' }, 't')
        const pack = await service.statePack({ lineId: null, coordinates: { user: 'default' }, budget: 10, maxChars: 700, preview: true })
        expect([pack.injected, pack.cutByCount, pack.cutByChars]).toEqual([4, 5, 6])
    })
})

describe('injection preview explains every memory left out', () => {
    test('the per-layer limits account for the gap (like Acme 领域: 93 considered, 25 injected, 68 on demand)', async () => {
        const { service } = makeService({ embed: false })
        for (let i = 0; i < 18; i++) service.store.insert({ text: `画图规则 ${distinctText(i)}`, coordinates: { user: 'default' }, facets: {}, maturity: 'principle', origin: 'agent', sourceRefs: [], status: 'active', tier: 'resident' }, 't')
        for (let i = 0; i < 14; i++) service.store.insert({ text: `acme 经验 ${distinctText(i + 30)}`, coordinates: { user: 'default', domain: 'acme' }, facets: {}, maturity: 'experience', origin: 'agent', sourceRefs: ['line:x'], status: 'active', tier: 'resident' }, 't')
        const node = await memoryNode(service, { view: 'domain', coords: { domain: 'acme' } })
        expect(node.injection.considered).toBe(32)
        expect(node.injection.breakdown).toEqual({ injected: 15, byLayerLimit: 3, notActive: 0, byCount: 0, byChars: 0, outsideBlocks: 0, lookedUp: 14 })
        expect(node.injection.injected + node.injection.breakdown.byLayerLimit + node.injection.breakdown.lookedUp!).toBe(node.injection.considered)
        expect(node.injection.blocks.map((block) => [block.layer, block.count, block.matched, block.limit])).toEqual([['user', 15, 18, 15], ['domain', 0, 0, 10]])
        expect(node.injection.summary).toBe('32 条：注入 15，你层上限 15 条，按需 3，经验和事实 14 条，用时再查。按需的不会丢，开工后用 memory_search 能查到。')
    })
})

describe('routes memoryTree and memoryNode', () => {
    test('GET /memory/tree and /memory/node through the V2 router', async () => {
        const db = migratedDb()
        const memory = createMemoryModule({ apiKey: null })
        const app = await bootV2({ db, modules: [memory] })
        const hono = new Hono()
        app.router.mount(hono)
        const service = memory.service!
        service.store.insert({ text: '你的规则', coordinates: { user: 'default' }, facets: {}, maturity: 'principle', origin: 'user_said', sourceRefs: [], status: 'active', tier: 'resident' }, 't')
        service.store.insert({ text: 'acme 规则', coordinates: { user: 'default', domain: 'acme' }, facets: {}, maturity: 'experience', origin: 'agent', sourceRefs: ['line:x'], status: 'active', tier: 'resident' }, 't')
        service.store.insert({ text: 'acme 候选', coordinates: { user: 'default', domain: 'acme' }, facets: {}, maturity: 'experience', origin: 'agent', sourceRefs: ['line:x'], status: 'candidate', tier: 'on_demand' }, 't')

        const tree = await (await hono.request('/api/v2/memory/tree?view=domain')).json() as { total: number; layers: Array<{ key: string }>; root: { children: Array<{ label: string; total: number }> } }
        expect(tree.total).toBe(2)
        expect(tree.layers.map((layer) => layer.key)).toEqual(['user', 'domain', 'employee', 'item'])
        expect(tree.root.children).toEqual([expect.objectContaining({ label: 'Acme 领域', total: 1 })])
        const withCandidates = await (await hono.request('/api/v2/memory/tree?view=domain&status=active,candidate')).json() as { total: number }
        expect(withCandidates.total).toBe(3)

        const node = await (await hono.request(`/api/v2/memory/node?coords=${encodeURIComponent('@domain:acme')}`)).json() as { coordinate: string; here: unknown[]; inherited: unknown[]; injection: { injected: number; candidates: number; summary: string } }
        expect(node.coordinate).toBe('@user:default,@domain:acme')
        expect([node.here.length, node.inherited.length, node.injection.injected, node.injection.candidates]).toEqual([1, 1, 1, 1])
        expect(node.injection.summary).toContain('另有候选 1 条')
        expect((await hono.request('/api/v2/memory/node?coords=bad')).status).toBe(400)
        expect((await hono.request('/api/v2/memory/tree')).status).toBe(200)
    })
})

describe('domain display names', () => {
    test('tree labels and the registry use domains.label (key or alias); without it the key reads "Market-room 领域"', async () => {
        const { service, db } = makeService({ embed: false })
        db.query("INSERT INTO domains (id, namespace, name, aliases, status, created_at, updated_at) VALUES ('dom-market-room', 'default', 'market-room', '[\"growth\"]', 'active', 0, 0)").run()
        service.store.insert({ text: '晨会先看昨天的数据', coordinates: { user: 'default', domain: 'market-room' }, facets: {}, maturity: 'experience', origin: 'agent', sourceRefs: ['line:x'], status: 'active', tier: 'resident' }, 't')
        const label = () => memoryTree(service, { view: 'domain' }).root.children[0]!.label
        const hasColumn = (db.query("SELECT COUNT(*) AS n FROM pragma_table_info('domains') WHERE name = 'label'").get() as { n: number }).n > 0
        if (!hasColumn) {
            expect(label()).toBe('Market-room 领域')
            db.exec('ALTER TABLE domains ADD COLUMN label TEXT')
        }
        db.query("UPDATE domains SET label = '市场周会' WHERE name = 'market-room'").run()
        expect(label()).toBe('市场周会')
        expect(domainLabel(service, 'growth')).toBe('市场周会')
        expect(listDomains(service)).toEqual([{ key: 'market-room', label: '市场周会', aliases: ['growth'] }])
    })
})

describe('route memoryDomainPatch', () => {
    test('PATCH /memory/domains/:key renames by key or alias, shows up in the tree and the registry, and can be undone', async () => {
        const db = migratedDb()
        const memory = createMemoryModule({ apiKey: null })
        const app = await bootV2({ db, modules: [memory] })
        const hono = new Hono()
        app.router.mount(hono)
        const service = memory.service!
        db.query("INSERT INTO domains (id, namespace, name, aliases, status, created_at, updated_at) VALUES ('dom-market-room', 'default', 'market-room', '[\"growth\"]', 'active', 0, 0)").run()
        service.store.insert({ text: '晨会先看昨天的数据', coordinates: { user: 'default', domain: 'market-room' }, facets: {}, maturity: 'experience', origin: 'agent', sourceRefs: ['line:x'], status: 'active', tier: 'resident' }, 't')
        const patch = (key: string, body: unknown) => hono.request(`/api/v2/memory/domains/${encodeURIComponent(key)}`, { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })

        const res = await patch('growth', { label: '  市场周会 ' })
        expect(res.status).toBe(200)
        expect(await res.json()).toEqual({ ok: true, domain: { key: 'market-room', label: '市场周会', aliases: ['growth'] } })
        const tree = await (await hono.request('/api/v2/memory/tree?view=domain')).json() as { root: { children: Array<{ label: string }> } }
        expect(tree.root.children[0]!.label).toBe('市场周会')
        const registry = await (await hono.request("/api/v2/memory/registry")).json() as { domains: Array<{ key: string; label: string; aliases: string[] }> }
        expect(registry.domains).toEqual([{ key: 'market-room', label: '市场周会', aliases: ['growth'] }])

        expect((await patch('nope', { label: 'x' })).status).toBe(404)
        expect((await patch('market-room', { label: '   ' })).status).toBe(400)
        // Not swallowed by /memory/:id.
        expect((await hono.request('/api/v2/memory/domains', { method: 'PATCH' })).status).not.toBe(200)

        const change = service.changesSince(0).find((item) => item.action === 'domain_label')!
        expect(service.undo(change.id)).toBe(true)
        expect(listDomains(service)[0]!.label).toBe('Market-room')
    })
})

describe('domains used but not registered (employee card: @domain:agent from a line)', () => {
    test('the registry lists them with a fallback label, and renaming one registers it', async () => {
        const db = migratedDb()
        const memory = createMemoryModule({ apiKey: null })
        const app = await bootV2({ db, modules: [memory] })
        const hono = new Hono()
        app.router.mount(hono)
        const now = Date.now()
        db.query("INSERT INTO work_lines (id, namespace, kind, root_id, status, created_at, updated_at) VALUES ('la', 'default', 'task', 'la', 'running', ?, ?)").run(now, now)
        db.query("INSERT INTO line_specs (line_id, namespace, employee_id, title, coordinates) VALUES ('la', 'default', 'e1', 'x', '{\"domain\":\"agent\"}')").run()
        const registry = async () => (await (await hono.request('/api/v2/memory/registry')).json() as { domains: Array<{ key: string; label: string; aliases: string[] }> }).domains
        expect(await registry()).toEqual([{ key: 'agent', label: 'Agent', aliases: [] }])
        const res = await hono.request('/api/v2/memory/domains/agent', { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ label: 'Order Agent' }) })
        expect(res.status).toBe(200)
        expect(await registry()).toEqual([{ key: 'agent', label: 'Order Agent', aliases: [] }])
        expect((await hono.request('/api/v2/memory/domains/unused', { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ label: 'x' }) })).status).toBe(404)
    })
})

describe('GET /memory/search with words', () => {
    async function app() {
        const memory = createMemoryModule({ apiKey: null })
        const v2 = await bootV2({ db: migratedDb(), clock: new VirtualClock(), modules: [memory] })
        const web = new Hono()
        v2.router.mount(web)
        const service = memory.service!
        const put = (text: string, status: 'active' | 'candidate' | 'archived') => service.store.insert({ text, coordinates: OWNER, facets: {}, maturity: 'experience', origin: 'user_said', sourceRefs: [], status, tier: 'on_demand' }, 't')
        const entries = { active: put('部署后刷新页面确认，生效的', 'active'), candidate: put('部署后刷新页面确认，候选的', 'candidate'), archived: put('部署后刷新页面确认，停用的', 'archived') }
        const get = async (params: Record<string, string>) => ((await (await web.request(`/api/v2/memory/search?${new URLSearchParams({ q: '部署后刷新', ...params })}`)).json()) as { hits: Array<{ entry: { id: string } }> }).hits.map((hit) => hit.entry.id as string).sort()
        const recalls = () => (service.store.db.query('SELECT COUNT(*) AS n FROM memory_recalls').get() as { n: number }).n
        return { entries, get, recalls, service }
    }

    test('status is honoured; the default stays active', async () => {
        const t = await app()
        const ids = (...keys: Array<keyof typeof t.entries>) => keys.map((key) => t.entries[key].id as string).sort()
        expect(await t.get({})).toEqual(ids('active'))
        expect(await t.get({ status: 'candidate' })).toEqual(ids('candidate'))
        expect(await t.get({ status: 'archived,superseded' })).toEqual(ids('archived'))
        expect(await t.get({ status: 'active,candidate,archived' })).toEqual(ids('active', 'candidate', 'archived'))
        expect(await t.get({ status: 'nonsense' })).toEqual(ids('active'))
    })

    test('track=0 books nothing; without it a hit counts as before', async () => {
        const t = await app()
        await t.get({ track: '0' })
        expect(t.recalls()).toBe(0)
        expect(t.service.get(t.entries.active.id)!.recallCount).toBe(0)
        await t.get({})
        expect(t.recalls()).toBe(1)
    })
})

describe('an agent delivery is no pile of memories', () => {
    // The delivery that was cut line by line into 9 experience memories on the trial instance.
    const POEM = '冬天四行短诗写好了（中文现代诗）：\n《冬夜》\n路灯把落雪的声音调低，\n一只麻雀踩出几行省略号。\n窗玻璃上，孩子哈出一朵云，\n又用指尖写下春天的名字。\n报告已更新。\n异常：分享链接用 curl 查返回 404，guide.md 返回 200。\n我猜是报告没同步到公网服务，没验证。'
    const count = (service: MemoryService) => service.store.db.query<{ n: number }, []>('SELECT count(*) AS n FROM memory_entries').get()!.n

    test('no model to read it: an agent text longer than one sentence writes nothing, it is not cut by line', async () => {
        const { service } = makeService({ embed: false })
        const before = count(service)
        expect(await service.write({ text: POEM, origin: 'agent', coordinates: OWNER, actor: 'line:x', sourceRefs: ['delivery:d1'] })).toEqual([])
        expect(count(service)).toBe(before)
    })

    test('no model: a short answer that was handed in is no memory; one that names its lesson is, and so is what the employee writes down itself', async () => {
        const { service } = makeService({ embed: false })
        const write = async (text: string, ref: string) => (await service.write({ text, origin: 'agent', coordinates: OWNER, actor: 'line:x', sourceRefs: [ref] })).map((o) => o.action)
        expect(await write('苹果、香蕉、橙子。（由 Opus 5.6 直接回答）', 'delivery:d2')).toEqual([])
        expect(await write('在', 'delivery:d3')).toEqual([])
        expect(await write('经验：构建前要带上 .env.local，否则地址会缺。', 'delivery:d4')).toEqual(['created'])
        expect(await write('列水果的问题一句话就能答完。', 'line:x')).toEqual(['created'])
    })

    test('a model that fails: an agent text is not split locally either; the user material still is', async () => {
        const failing = { model: true, async extract(): Promise<string[]> { throw new BudgetError('budget used up') } }
        const { service } = makeService({ embed: false })
        const withModel = new MemoryService({ db: service.store.db, namespace: 'default', now: () => Date.now(), judge: scriptedJudge(), extractor: failing, inbox: new MemoryInboxCollector() })
        const before = count(withModel)
        expect(await withModel.write({ text: POEM, origin: 'agent', coordinates: OWNER, actor: 'line:x' })).toEqual([])
        expect(count(withModel)).toBe(before)
        const material = await withModel.write({ text: '报告先写结论和关键数字。\n截图写本机绝对路径。', origin: 'material', coordinates: OWNER, actor: 'user' })
        expect(material.map((o) => o.action)).toEqual(['created', 'created'])
    })

    test('with a model: guesses and one-time status lines are dropped, a lasting lesson stays', async () => {
        const model = { model: true, async extract(): Promise<string[]> { return ['报告已更新。', '我猜是报告没同步到公网服务，没验证。', '部署前先跑类型检查。'] } }
        const { service } = makeService({ embed: false })
        const withModel = new MemoryService({ db: service.store.db, namespace: 'default', now: () => Date.now(), judge: scriptedJudge(), extractor: model, inbox: new MemoryInboxCollector() })
        const outcomes = await withModel.write({ text: POEM, origin: 'agent', coordinates: OWNER, actor: 'line:x' })
        expect(outcomes.map((o) => o.action)).toEqual(['dropped', 'dropped', 'created'])
    })
})
