import { randomUUID } from 'node:crypto'
import { asksForAttention, asksWorkspaceAccess } from '@matemind/protocol'
import type { CompanionArea, CompanionContext, CompanionDecision, CompanionOutcome, CompanionReceipt, CompanionReply } from '@matemind/protocol'
import { describeSpec } from '@matemind/protocol/schedules'
import { decide, isActive, nativeOnly, titles, type Completion, type Selection } from './planner'
import { labelOf, scheduleFor, Work, WorkspaceError, type Change, type Row, type Workspace } from './workspace'
import { answerAttention, detailReference, explainDraft, explainNeed, type QueuePosition } from './attention'

type ScheduleDraft = { text: string; time: string; weekday: boolean; timezone: string }
type Frame = {
    owner: string
    area: CompanionArea
    rows: Pick<Row, 'id' | 'label' | 'revision'>[]
    until: number
    change?: Change
    preview?: CompanionReceipt['rows']
    draft?: ScheduleDraft
    queue?: QueuePosition
}
const frames = new Map<string, Frame>()
const rememberMs = 30_000
const cap = 256

/** Keep the displayed order, not fetched transcripts, tokens, model output or a live API client. */
function remember(owner: string, area: CompanionArea, rows: Row[], extra: Pick<Frame, 'change' | 'preview' | 'draft' | 'queue'> = {}) {
    const key = randomUUID()
    const now = Date.now()
    for (const [id, entry] of frames) {
        if (entry.until <= now || frames.size >= cap) frames.delete(id)
    }
    frames.set(key, { owner, area, until: now + rememberMs, rows: rows.slice(0, 20).map(({ id, label, revision }) => ({ id, label, revision })), ...extra })
    const timer = setTimeout(() => frames.delete(key), rememberMs)
    timer.unref?.()
    return key
}

function take(owner: string, key?: string) {
    if (!key) return
    const frame = frames.get(key)
    if (!frame || frame.owner !== owner) return
    // Synchronously consume before awaiting a read or write. No second click, retry or text
    // affirmation can commit this proposal twice, even when the first response is lost.
    frames.delete(key)
    return frame.until > Date.now() ? frame : undefined
}

function response(selection: Selection, source: Workspace['source'] = 'Matemind') {
    const callId = randomUUID()
    return (outcome: CompanionOutcome, text: string, rows: CompanionReceipt['rows'] = [], cursor?: string): CompanionReply => ({
        text, receipt: {
            callId, source, area: selection.area, at: Date.now(), title: titles[selection.area],
            operation: selection.intent.action, outcome, via: selection.via,
            rows: rows.slice(0, 20).map(({ label, detail }) => ({ label, detail })),
            cursor, confirmation: outcome === 'confirm' ? cursor : undefined
        }
    })
}

const describe = (workspace: Workspace): Record<keyof typeof titles, string> => ({
    attention: '查工作台里等你处理的决定、草案、验收和会话请求',
    sessions: '查会话状态' + (workspace.policy.transcript ? '，选定后可查看最近一轮回复摘要' : '，本入口未开放会话正文'),
    tasks: '列出任务、核对进度和验收，拟新任务',
    people: '查员工名单和状态，拟暂停或恢复',
    schedules: '查定时任务，拟暂停、恢复或新建每日与工作日计划',
    groups: '查看群聊名单，不发消息',
    machines: '查在线机器数，不读文件或执行命令',
    ...nativeOnly,
    index: workspace.policy.write ? '已开放的变更需在页面单独确认' : '当前只读，变更只生成草案'
})

function findTarget(question: string, rows: Row[], frame?: Frame): Row | undefined {
    const named = rows.filter(r => r.label.length > 1 && question.includes(r.label))
    const ranks = [...question.matchAll(/第([一二三四五六七八九]|十[一二三四五六七八九]?|二十|\d{1,2})(?:位|个|项|条|名|组|号|台)/g)]
    if (ranks.length > 1) return
    if (ranks.length || /^(?:读一下|暂停|恢复|让|把|看看)?(他|她|它|这个|这位|那位|那个|这项|上一条|这条|当前会话|这个会话)/.test(question)) {
        const index = ranks[0]?.[1]
        const digits = '零一二三四五六七八九'
        const position = !index ? 1 : index === '二十' ? 20 : index.startsWith('十') ? 10 + digits.indexOf(index.slice(1))
            : Number(index) || digits.indexOf(index)
        if (!frame || (!index && frame.rows.length !== 1)) return
        const old = frame.rows[position - 1]
        if (!old || named.some(r => r.id !== old.id)) return
        return rows.find(r => r.id === old.id && r.label === old.label && r.revision === old.revision)
    }
    return named.length === 1 ? named[0] : undefined
}

function contentFor(question: string, schedule: boolean): string {
    const raw = question.trim().replace(/[。！!]+$/, '')
    const text = schedule
        ? raw.replace(/^.*?(?:每天|每日|(?:每个?)?工作日|周一到周五)(?:的)?\s*(?:早上|上午|中午|下午|晚上|凌晨)?\s*(?:\d{1,2}|[零〇一二两三四五六七八九十]{1,3})\s*(?:[:：]\d{1,2}|[点时](?:半|一刻|三刻|[零〇一二两三四五六七八九十]{1,3}分?|\d{1,2}分?)?)/, '')
            .replace(/的?(?:定时任务|计划任务|定时提醒)$/, '')
        : raw.replace(/^.{0,16}?(?:创建|设立|新建|增加|新增|建|加|开|起草|建一个新的|安排|分配|发起|布置|派|记录|记|登记|生成)(?:一?[项个条份])?(?:新的?)?(?:任务|待办|工单|活儿?)(?:是|叫做|名为|叫|内容是)?/, '')
    return text.replace(/^[：:，,、\s]+/, '').trim()
}

const negative = /(?:别暂停|别创建|别改|别让|先别|别再|不要|不用|不必|不想|不需要|别帮|不准|禁止|取消|不要再|假如|假设|如果|如何|怎么|只是问|不是真的|模拟|测试一下|假装|告诉我能不能)/
const multi = /(?:同时|然后|顺便|并且|接着|并|再|以及).{0,9}(?:新建|创建|删除|暂停|恢复|发给|发送|唤醒|取消|启动)/
const tag = (label: string, detail: string) => ({ label, detail })

function scheduleRows(draft: ScheduleDraft) {
    const spec = { kind: draft.weekday ? 'weekdays' as const : 'daily' as const, time: draft.time }
    return [
        tag('定时草案', draft.text),
        tag('时间', describeSpec(spec, draft.timezone) + ' · ' + draft.timezone),
        tag('保存方式', '保存为停用状态。不会自动运行或发出通知。')
    ]
}

// A correction consumes only an unsaved draft. It can never silently edit or
// enable an existing schedule, switch session/timezone, or become an approval.
const editDraft = /^(?:不对|改一下|请|帮我|把|那|将|上一条|这个|那个|定时|草案|时间)*(?:改成|改为|换成|换到)(每天|每日|周一到周五|工作日)?((?:早上|上午|中午|下午|晚上|凌晨)?(?:\d{1,2}|[零〇一二两三四五六七八九十]{1,3})(?:[:：]\d{1,2}|[点时](?:半|一刻|三刻|[零〇一二两三四五六七八九十]{1,3}分?|\d{1,2}分?)?))?$/

export async function workTurn(
    workspace: Workspace, question: string, context: CompanionContext, generate: Completion, signal: AbortSignal
): Promise<CompanionReply> {
    signal.throwIfAborted()
    const previous = take(workspace.owner, context.cursor)
    if (asksWorkspaceAccess(question) && !asksForAttention(question)) {
        const say = response({ area: 'sessions', intent: { action: 'list' }, via: 'shortcut' }, workspace.source)
        try {
            const { online, thinking } = await new Work(workspace, signal).activity()
            signal.throwIfAborted()
            const source = workspace.source === 'Mate' ? 'Mate' : workspace.mateSharesHub ? 'Matemind 和 Mate' : 'Matemind'
            return say('read', '已连到 ' + source + '。现在有 ' + online + ' 个会话在线，' + thinking + ' 个在思考。', [
                tag('数据来源', workspace.mateSharesHub ? 'Matemind 与 Mate 共用的工作区' : source),
                tag('在线会话', String(online)), tag('正在思考', String(thinking)),
                tag('权限', workspace.policy.write ? '变更需要点确认' : '只读，不提交变更')
            ])
        } catch (error) {
            signal.throwIfAborted()
            if (error instanceof WorkspaceError && [401, 403].includes(error.status)) {
                return say('blocked', '当前登录没有读取会话的权限。')
            }
            return say('failed', '这次没能查到工作区状态，请稍后再试。')
        }
    }
    // ASR can return the command AND its retraction as one sentence. A trailing
    // "don't" wins even when a high-confidence shortcut matches the first clause.
    if (/(?:先别|不要|不用|别再|先不|暂时不)(?:再|去|给我|帮我)?(?:动|改动|操作|执行|提交|创建|保存|暂停|停用|启用|恢复|安排|发出|发了)|(?:算了|取消刚才的操作)[吧了。！!\s]*$/.test(question.replace(/\s/g, ''))) {
        return response({ area: previous?.area ?? 'index', intent: { action: 'clarify' }, via: 'shortcut' }, workspace.source)(
            'blocked', '这次没有执行操作。')
    }
    const edit = editDraft.exec(question.replace(/[\s，,！!。]/g, ''))
    if (edit && (previous?.area === 'schedules' || edit[1])) {
        const say = response({ area: 'schedules', intent: { action: 'create' }, via: 'shortcut' }, workspace.source)
        const draft = previous?.draft
        if (!draft || (!edit[1] && !edit[2]) || draft.timezone !== context.timezone) {
            return say('clarify', '未改定时，请重说时间和内容。')
        }
        const spec = scheduleFor((edit[1] || (draft.weekday ? '工作日' : '每天')) + (edit[2] || draft.time), draft.timezone)
        if (!spec || (spec.kind !== 'daily' && spec.kind !== 'weekdays')) {
            return say('clarify', '没听清新的时间。没有保存或运行。')
        }
        const updated = { ...draft, time: spec.time, weekday: spec.kind === 'weekdays' }
        return say('draft', '只改了这份草案，没有保存或运行。', scheduleRows(updated),
            remember(workspace.owner, 'schedules', [], { draft: updated }))
    }
    // Accept only an explicit, single self-correction of a displayed ordinal.
    // Conjunctions, mixed actions, names and stale lists still require clarification.
    if (previous?.area === 'people' && !previous.change) {
        const revised = /^(暂停|恢复)第[一二三四五六七八九十\d]{1,2}(?:位|个)(?:数字)?员工不对(?:我是说|我说的是|是|改成)?(第[一二三四五六七八九十\d]{1,2}(?:位|个))(?:员工)?$/.exec(
            question.replace(/[\s，,。！!、]/g, ''))
        if (revised) question = revised[1] + revised[2] + '员工'
    }
    const selection = await decide(question, previous?.area, workspace.policy, generate)
    signal.throwIfAborted()
    if ('chat' in selection) return { text: selection.chat }
    const { area, intent } = selection
    const say = response(selection, workspace.source)
    const description = describe(workspace)
    if (intent.action === 'unsupported') return say('blocked', area === 'attention'
        ? '请在工作台亲自确认。我没有替你操作。' : '没有权限，未执行。')
    if (intent.action === 'clarify') return say('clarify', area === 'attention'
        ? '你想看工作台里等你处理的事吗？' : '没有执行。要对哪一项做什么？')
    if (area === 'index') {
        return say('catalog', '能查待办、会话、任务、员工和定时，' + (workspace.policy.write ? '变更需确认。' : '当前只读。'),
            Object.entries(description).map(([key, detail]) => tag(titles[key as keyof typeof titles], detail)))
    }
    if (!isActive(area)) return say('blocked', description[area])
    if (intent.action === 'explain' && area === 'schedules' && /日程|日历/.test(question)) {
        return say('catalog', '未连接个人日历，只能查定时任务。')
    }
    if (intent.action === 'explain' && area === 'sessions' && /什么是会话|会话是什么意思/.test(question)) {
        return say('catalog', '会话记录你和助手的对话与工作进度。')
    }
    if (intent.action === 'explain') return say('catalog', description[area] + '。' + description.index + '。')
    const prior = previous?.area === area ? previous : undefined
    if (area === 'sessions' && context.sessionId && /第.{1,3}(个|位|条|项)|另一个|其他会话/.test(question)) {
        return say('clarify', '这里选中的是一个会话。要读其他会话，请先回到会话列表。')
    }
    const work = new Work(workspace, signal)
    const writeIntent = ['pause', 'resume', 'create'].includes(intent.action)
    if (writeIntent && (negative.test(question) || multi.test(question) || /全部|所有|批量|全体/.test(question) && intent.action !== 'create')) {
        return say('clarify', '一次只处理一个明确的变更。没有提交任何修改。')
    }
    function propose(change: Change, rows: CompanionReceipt['rows']): CompanionReply {
        if (!workspace.policy.write) return say('draft', '当前只读，草案没有提交。', rows)
        const key = remember(workspace.owner, change.area, [], { change, preview: rows })
        return say('confirm', '核对后，点「确认提交」才会执行。', rows, key)
    }
    try {
        if (area === 'attention') {
            if (intent.action !== 'list') return say('blocked', '只能查待办，不能替你确认。')
            const queue = prior?.queue ? { ...prior.queue, rows: prior.rows } : undefined
            const ref = queue && detailReference(question, queue)
            const topic = queue ? ref?.section ?? selection.topic : undefined
            const result = answerAttention(question, await work.needs(), queue, topic, Boolean(ref))
            const row = result.selected
            if (row && topic) {
                if (row.kind === 'draft' && topic !== 'impact' && topic !== 'urgency') {
                    if (workspace.source === 'Mate') return say('blocked', '我只能看到草案还在等你确认。具体内容请到工作台看。')
                    const draft = await work.draftOutline(row)
                    const answer = explainDraft(draft, topic, ref?.index)
                    result.position.section = topic === 'criteria' ? 'criteria'
                        : draft.questions.length && topic !== 'scope' ? 'options' : undefined
                    signal.throwIfAborted()
                    const inspected = response({ ...selection, intent: { action: 'inspect' } }, workspace.source)
                    return inspected('read', answer.text, answer.view,
                        remember(workspace.owner, area, result.order, { queue: result.position }))
                } else {
                    result.text = explainNeed(row, topic, result.text)
                }
            }
            signal.throwIfAborted()
            return say(result.changed ? 'clarify' : 'read', result.text, result.view,
                remember(workspace.owner, area, result.order, { queue: result.position }))
        }
        if (intent.action === 'create') {
            const content = contentFor(question, area === 'schedules')
            if (!content || content.length > 400 || labelOf(content, 400) !== content || /^(?:一个|任务|定时|提醒|帮我|提示|安排|提醒我|新建|创建)$/.test(content)) {
                return say('clarify', '要做的事具体是什么？请用一句不含口令或链接的话说明。')
            }
            if (area === 'tasks') {
                if (!/(?:建|开|安排|发起|布置|加|派|生成|起草|登记|记|分配|新增).{0,12}(任务|待办|工单|活儿?)/.test(question) || content === question.trim().replace(/[。！!]+$/, '')) {
                    return say('clarify', '请说「创建任务」和具体目标。没有提交。')
                }
                if (context.sessionId) await work.selectedSession(context.sessionId)
                return propose({ area, kind: 'task', text: content, sessionId: context.sessionId }, [
                    tag('新建任务', content),
                    tag('范围', workspace.practiceSession ? '仅限练习区' : context.sessionId ? '当前会话所在项目' : '未指定会话，使用默认工作目录'),
                    tag('提交后', workspace.practiceSession ? '只创建讨论任务，不启动起草或执行。' : '会启动起草，可能产生模型费用；不会代你验收。')
                ])
            }
            if (area === 'schedules') {
                if (workspace.practiceSession) context = { ...context, sessionId: workspace.practiceSession }
                const spec = scheduleFor(question, context.timezone)
                if (!spec || !context.timezone || (spec.kind !== 'daily' && spec.kind !== 'weekdays') ||
                    content === question.trim().replace(/[。！!]+$/, '')) {
                    return say('clarify', '未设定时，请说清时间和内容，如「工作日 09:30 整理日报」。')
                }
                const draft = { text: content, time: spec.time, weekday: spec.kind === 'weekdays', timezone: context.timezone }
                const rows = scheduleRows(draft)
                if (!workspace.policy.write || !context.sessionId) {
                    const message = workspace.policy.write
                        ? '定时未设置，请在目标会话中创建。'
                        : '当前只读，定时没有保存或运行。'
                    return say('draft', message, rows, remember(workspace.owner, area, [], { draft }))
                }
                await work.selectedSession(context.sessionId)
                return propose({ area, kind: 'schedule', text: content, spec, timezone: context.timezone, sessionId: context.sessionId }, rows)
            }
        }
        if (area === 'sessions' && intent.action === 'latest' && !workspace.policy.transcript) {
            return say('blocked', '这里只能看状态，没有读取正文。')
        }
        const list = area === 'sessions' && context.sessionId
            ? { summary: '已核对当前会话。', rows: [await work.selectedSession(context.sessionId)] }
            : await work.list(area)
        const visible = list.rows.slice(0, 20)
        const asList = (text: string, outcome: CompanionOutcome) => say(outcome,
            text + (list.rows.length > visible.length ? '仅显示前 20 项。' : ''), visible,
            visible.length ? remember(workspace.owner, area, visible) : undefined)
        if (intent.action === 'list') {
            const summary = area === 'people' && /在做什么|在忙什么|具体工作|在干什么|工作内容/.test(question)
                ? '只能核对在岗状态，不能据此判断正在做什么。' + list.summary : list.summary
            return asList(summary, 'read')
        }
        const row = area === 'sessions' && context.sessionId ? list.rows[0]
            : findTarget(question, list.rows, prior)
        if (!row) return asList(!list.rows.length ? list.summary :
            '没确定是哪一项，请按新顺序说序号。', 'clarify')
        if (area === 'sessions' && intent.action === 'latest') {
            const last = await work.latest(row.id)
            if (!last?.preview) return say('read', '最近一轮还没有可显示的回复摘要。', [row])
            return say('read', '最新摘要只显示在屏幕上。', [row,
                tag(last.closed ? '最近一轮 · 节选' : '未标记结束 · 节选', last.preview)])
        }
        if (intent.action === 'inspect') return say('read', '这一项的状态是：' + row.detail + '。', [row], remember(workspace.owner, area, [row]))
        if ((area === 'people' || area === 'schedules') && (intent.action === 'pause' || intent.action === 'resume')) {
            if (row.label === '内容已隐藏，请到原页面查看' || row.label.endsWith('…') || list.rows.some(r => r.id !== row.id && r.label === row.label)) {
                return say('blocked', '名称不完整或有重名。请到原页面核对，未提交修改。')
            }
            const enabled = intent.action === 'resume'
            if (row.enabled === undefined || row.revision === undefined) return say('blocked', '这个对象不支持切换状态。没有执行。')
            if (row.enabled === enabled) return say('read', '这一项' + row.detail + '，无需修改。', [row])
            if (enabled ? !/恢复|启用|重新开始|上班|复工|回来工作/.test(question) : !/暂停|停用|休息|停一下|下班|歇|放假/.test(question)) {
                return say('clarify', '要暂停还是恢复？没有修改状态。', [row])
            }
            return propose({ area, kind: 'toggle', label: row.label, id: row.id, revision: row.revision, enabled }, [
                tag((enabled ? '恢复' : '暂停') + titles[area], row.label), tag('变更前', row.detail),
                tag('影响', area === 'people' ? '只更新员工状态，不中止已运行的会话。'
                    : enabled ? '可能按计划启动新会话并产生模型费用。' : '不会中止已开始的运行。')
            ])
        }
        return say('blocked', '这项操作没有开放。没有执行。')
    } catch (error) {
        signal.throwIfAborted()
        if (error instanceof WorkspaceError && [401, 403].includes(error.status)) return say('blocked', '当前登录没有这项读取权限。我没有拿到结果。')
        if (area === 'attention' && error instanceof WorkspaceError && [404, 409].includes(error.status)) {
            return say('clarify', '刚才那份草案可能变了，请重新查一次待办。')
        }
        if (area === 'attention') return say('failed', '没能查全工作台，暂时无法确认有哪些事等你处理。')
        return say('failed', '没有拿到可核对的数据。请稍后重查。')
    }
}

export async function resolveDecision(workspace: Workspace, input: CompanionDecision, signal: AbortSignal): Promise<CompanionReply> {
    const frame = take(workspace.owner, input.confirmation)
    const change = frame?.change
    const say = response({ area: frame?.area ?? 'index', via: 'shortcut', intent: {
        action: !change ? 'explain' : change.kind === 'toggle' ? change.enabled ? 'resume' : 'pause' : 'create'
    } }, workspace.source)
    if (!frame?.change || !workspace.policy.write) return say('blocked', '没有有效的确认单。本次未提交，请重新核对。')
    if (input.decision === 'cancel') return say('blocked', '已放弃这份草案，没有提交。')
    let submitted = false
    try {
        const result = await new Work(workspace, signal).apply(frame.change, () => { submitted = true })
        return say('verified', result.text, [
            ...(frame.preview ?? []).slice(0, 1), tag('回读结果', result.state), tag('对应记录', '尾号 ' + result.reference.slice(-8))
        ])
    } catch (error) {
        if (error instanceof WorkspaceError && error.status === 412) {
            return say('blocked', '确认前这条记录已改变。未修改，请重新查询。')
        }
        return submitted
            ? say('unknown', '提交结果未知，请查原记录，勿重复提交。')
            : say('blocked', '权限或目标状态可能已变。没有提交，请重新查询。')
    }
}
