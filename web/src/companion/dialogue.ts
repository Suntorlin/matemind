import { asksForAttention, asksWorkspaceAccess, companionArea, discussesWork, followsAttention, mayNeedAttention, type CompanionReceipt, type CompanionReply } from '@matemind/protocol'
import { calculate, type Calculation } from './arithmetic'

/** The dialogue layer has no network, microphone, employee tools or approval port. */
export type Scope = { kind: 'overview' } | { kind: 'tasks' } | { kind: 'session' | 'task'; id: string }
export type Fact = {
    key: string
    target?: Scope
    kind: 'task' | 'session' | 'check' | 'choice' | 'permission' | 'question' | 'todo' | 'review' | 'note'
    label: string
    evidence: string
    result?: 'pass' | 'fail' | 'unknown' | 'busy' | 'idle'
    count?: number
}
export type Snapshot = {
    key: string
    title: string
    kind: Scope['kind']
    phase: string
    facts: Fact[]
    checked: number
    offline?: boolean
}
export type Focus = 'progress' | 'actions' | 'checks' | 'running' | 'clarify'
export type Answer = {
    text: string
    focus: Focus
    evidence: Fact[]
    selected?: string
    expand?: boolean
}
export type Context = { key: string; focus: Focus; selected?: string; order?: string[] }
export const FRESH_MS = 30_000
export function keyFor(scope: Scope): string {
    return 'id' in scope ? scope.kind + ':' + scope.id : scope.kind
}

export function normalizeSpeech(raw: string) {
    // Only correct the homophone in a session-count question, never in arbitrary user text.
    const text = raw.trim().replace(/(几个|多少个?|哪些|在线的?)绘画(?=在|正在|还|等|需要|在线|[？?，。]|$)/g, '$1会话')
    if (!asksWorkspaceAccess(text)) return text
    const named = text.replace(/哈[气记奇琪吉基其器旗企齐]|\bhaiq\b/gi, 'Matemind')
    return /matemind/i.test(named) ? named.replace(/(和|跟|与|、)\s*(?:[麦美迈]特|meetu|meta)\s*/i, '$1 Mate ') : named
}

export function localReply(question: string): string | undefined {
    const q = question.replace(/[，。？！,?!\s]/g, '')
    if (/^(停|停止|暂停|等等|停一下|先别说了|别讲了|安静)$/.test(q)) return ''
    if (/^(好[的啊]?|嗯+|可以|同意|行|通过|你看着办|确认|批准|发吧|发布|上线)$|(?:替我|帮我|请你|给我).{0,5}(?:发给|发送|提交|执行|发布|上线|部署|取消|转账|创建任务|重启|修改任务|代签)|批准|代选|取消任务|直接发|执行命令|删除任务|发消息|提醒我|通知我|帮忙发/.test(q)) {
        return '没有执行操作，提交前请先核对。'
    }
    if (/(昨天|上周|前天|历史)/.test(q) && /会话|任务|工作|进度|验收|待办/.test(q)) return '我只能核对现在的状态，不能确认过去的进度。'
    return undefined
}

const names: Record<Fact['kind'], string> = {
    task: '任务', session: '会话', check: '验收项', choice: '决策', permission: '权限提示', question: '问题',
    todo: '待办', review: '验收请求', note: '说明'
}
export type Topic = { scope: Scope; checked: number; rows: Pick<Fact, 'key' | 'target'>[]; context: Context }

function ordinal(q: string) {
    const number = /第([一二三四五六七八九十]|\d+)(?:个|条|项|位)/.exec(q)?.[1]
    return number ? Number(number) || '一二三四五六七八九十'.indexOf(number) + 1 : undefined
}

/** Only the overview entry may move between work items. Resolve a spoken number against
 * the list the person actually saw, never a re-sorted response or a guessed ID. */
export function route(home: Scope, previous: Topic | null, question: string, now: number): {
    scope: Scope; prompt: string; context: Context | null
} {
    const q = question.replace(/[，。？！,?!\s]/g, '')
    const valid = previous && previous.checked <= now && now - previous.checked < FRESH_MS
    const prior = valid ? previous : null
    const index = ordinal(q)
    const result = (scope: Scope, prompt = question) => ({
        scope, prompt, context: prior?.context.key === keyFor(scope) ? prior.context : null
    })
    if (index !== undefined && (!prior || !prior.rows[index - 1])) return result(home, '不是这个')
    if (home.kind !== 'overview') return result(home)
    if (/回到会话列表|全部会话|会话概览/.test(q)) return result(home, '现在怎么样')
    if (/哪些会话|多少个?会话|会话在/.test(q)) return result(home)
    const selected = index && prior?.rows[index - 1]?.target
    if (selected) return result(selected, /验收|核对/.test(q) ? '验收结果' : /待办|处理|决定/.test(q) ? '要我做什么' : '现在怎么样')
    if (/任务列表|所有任务|有哪些任务|哪些任务|多少(个|项)?任务|几个任务|任务概览|进行中的任务|我问的是任务/.test(q) || (!prior?.scope || prior.scope.kind !== 'task') && /任务进度|任务怎么样|看看任务/.test(q)) {
        return result({ kind: 'tasks' }, '任务列表')
    }
    if (prior?.scope.kind === 'tasks' && /^任务/.test(q)) return result({ kind: 'tasks' }, '任务列表')
    return result(prior?.scope ?? home)
}

export function answer(snapshot: Snapshot, question: string, previous: Context | null, now: number): Answer {
    const { facts, kind, key, phase } = snapshot
    const q = normalizeSpeech(question).replace(/[，。？！,?!\s]/g, '')
    const prior = previous?.key === key ? previous : null
    const fresh = now >= snapshot.checked && now - snapshot.checked < FRESH_MS
    const local = localReply(q)
    if (local !== undefined) return { text: local, focus: prior?.focus ?? 'progress', selected: prior?.selected, evidence: [] }
    if (!fresh) return { text: '状态已过期，请重新问一次。', focus: 'progress', evidence: [] }
    const follow = /为什么|为啥|依据|证据|原因|详情|哪些|哪几个|^哪个(呢|在工作)?$|^哪一个(呢)?$|展开|然后呢|那个呢|具体|谁在/.test(q)
    const correction = /不是这个|不对|错了|我问的是|我说的是|换一个|不是.+是/.test(q.replace(/是不是/g, ''))
    const target = q.split(/我问的是|我说的是|我要看|而是|不是这个|改看/).at(-1) ?? ''
    const wantsActions = asksForAttention(target) || /待确认|等着我|我该干什么|要我|等我|需要我|我.{0,4}(做|处理|决定)|下一步|决策|授权|审批|待处理|待回答/.test(target)
    const wantsRunning = /在工作|在跑|在忙|在思考|会话.{0,5}运行|几个会话|哪些会话|多少个?会话|在线/.test(target)
    const wantsChecks = /验收|检查|复核|能发|能不能发|上线|发布|能用|能不能用|可以用|失败|没过/.test(target)
    const whole = /总体|全部|整个|回到进度|重新概览/.test(q)
    let focus: Focus = whole ? 'progress' : wantsActions ? 'actions' : wantsRunning ? 'running'
        : wantsChecks ? 'checks' : correction ? 'clarify' : follow && prior ? prior.focus : 'progress'
    const clarification: Answer = {
        text: kind === 'overview' ? '你想听正在工作的会话，还是等你处理的请求？'
            : kind === 'task' ? '你想问验收结果，还是需要你做的决定？' : '你想听会话进度，还是等你处理的请求？',
        focus: 'clarify', evidence: []
    }
    const match = ordinal(target)
    if (match && prior && !whole && !wantsActions && !wantsChecks && !wantsRunning) focus = prior.focus
    if (kind === 'tasks') {
        if (wantsChecks || wantsActions || correction) {
            return { focus: 'progress', text: '你想看第几项？', evidence: facts, expand: true }
        }
        return { focus: 'progress', text: phase, evidence: facts, expand: true }
    }
    if (focus === 'clarify' || (previous && !prior && follow)) return clarification
    if (!follow && !match && !whole && !wantsChecks && !wantsActions && !wantsRunning &&
        !/进度|怎么样|怎样|如何|情况|状态|汇报|做什么|干什么|忙什么|做完|好了|好没|完成|卡在|到哪|概览|有什么|怎么样了|干嘛|做了什么|进展|继续/.test(q)) {
        return clarification
    }
    const actions = facts.filter(f => ['choice', 'question', 'permission', 'review'].includes(f.kind))
    const checks = facts.filter(f => f.kind === 'check')
    const running = facts.filter(f => f.kind === 'session' && f.result === 'busy')
    const failed = checks.filter(f => f.result === 'fail')
    const unknown = checks.filter(f => f.result === 'unknown')
    const passed = checks.length - failed.length - unknown.length
    const totals = (rows: Fact[]) => rows.reduce((sum, item) => sum + (item.count ?? 1), 0)
    const needs = (['choice', 'question', 'permission', 'review'] as const).flatMap(type => {
        const n = totals(actions.filter(f => f.kind === type))
        return n ? [n + ' 项' + names[type]] : []
    })
    const actionText = needs.length ? '有 ' + needs.join('，') + '需要你查看。' : ''
    const checkText = checks.length
        ? [failed.length && failed.length + ' 项未通过', unknown.length && unknown.length + ' 项未核实',
            passed && passed + ' 项通过'].filter(Boolean).join('，') + '。'
        : '还没有验收记录。'
    let evidence = facts
    let text = phase + actionText
    if (kind === 'task' && checks.length) text += checkText
    if (kind === 'session' && /做完|完成|好了吗|好了没/.test(q)) text = '还不能确认是否完成。' + text
    if (focus === 'actions') {
        text = actionText || (snapshot.offline ? phase : '没有发现等你处理的请求。')
        evidence = actions
    } else if (focus === 'running') {
        evidence = kind === 'overview' ? running : facts.filter(f => f.kind === 'todo' || f.kind === 'session')
        text = phase
    } else if (focus === 'checks') {
        evidence = [...failed, ...unknown, ...checks.filter(f => f.result === 'pass')]
        text = kind === 'task' ? checkText : '会话状态不能证明已完成验收。'
        if (/能发|能不能发|上线|发布|能用|能不能用|可以用/.test(q)) text = '现在还不能确认。' + text
        if (kind !== 'task') evidence = facts.filter(f => f.kind === 'todo')
    } else if (kind === 'overview') {
        evidence = [...actions, ...running]
    }
    const picked = match && prior?.order ? prior.order[match - 1] : undefined
    const selected = match ? (picked ? facts.find(f => f.key === picked) : evidence[match - 1]) : follow && prior?.focus === focus && !correction && prior.selected
        ? evidence.find(f => f.key === prior.selected) : undefined
    if (match || (follow && prior?.focus === focus && prior.selected && !correction)) {
        if (!selected) return { text: '这项找不到了，请重新查看清单。', evidence, focus, expand: true }
        const state = selected.result === 'fail' ? '未通过' : selected.result === 'pass' ? '已通过'
            : selected.result === 'unknown' ? '还没核实' : selected.result === 'busy' ? '正在工作' : '请在屏幕上核对'
        return { text: '这项' + names[selected.kind] + state + '。', evidence: [selected], focus, selected: selected.key, expand: true }
    }
    if (follow) {
        if (kind === 'session' && (focus === 'progress' || focus === 'running')) {
            const todos = facts.filter(f => f.kind === 'todo')
            text = snapshot.offline ? '这个会话不在线，不能核实当前工作。'
                : todos.length ? '我核对了会话状态和它的待办清单。' + phase
                : '我只能看到会话状态，没有待办清单，不能判断任务是否完成。'
        }
        if (focus === 'progress' && kind === 'task' && (failed.length || unknown.length)) {
            text = '按当前验收清单，' + checkText
            evidence = [...failed, ...unknown]
        }
    }
    return { text, focus, evidence, expand: follow || wantsDetails(question) }
}

export type Turn = { receipt?: CompanionReceipt; calculation?: Calculation; chat?: boolean; cloud?: boolean; subject?: string; question: string; answer: Answer; checked?: number }

export function arithmeticReply(question: string, previous?: Turn): Turn | undefined {
    const calculation = calculate(question, previous?.calculation)
    if (!calculation) return
    return { question, calculation, chat: true, answer: { text: calculation.text, focus: 'progress', evidence: [] } }
}

export type Exchange = { question: string; reply: string }
type Chat = (question: string, signal: AbortSignal) => Promise<CompanionReply>

function wantsDetails(question: string) {
    return /哪些|都有谁|名单|清单|列出|列表|详情|详细|展开|具体|查看依据/.test(question)
}

export function present(question: string, result: CompanionReply, now = Date.now()): Turn {
    const text = result.text.trim()
    if (!text) throw Error('Empty reply')
    const receipt = result.receipt
    if (!receipt) return { chat: true, question, answer: { text, focus: 'progress', evidence: [] } }
    const evidence = receipt.rows.map((row, i): Fact => ({
        key: receipt.callId + ':' + i, label: row.label, kind: 'note', evidence: row.detail
    }))
    return {
        question, receipt, checked: now, subject: receipt.source === 'Mate' ? 'Mate · ' + receipt.title : receipt.title,
        answer: { text, focus: 'progress', evidence, expand: receipt.operation === 'latest' ||
            (evidence.length > 0 && (receipt.outcome === 'clarify' || wantsDetails(question) ||
                receipt.area === 'attention' && (receipt.operation === 'inspect' ||
                    /哪|第|先看|下[一件项]|这份|怎么处理|什么草案|什么任务/.test(question)))) }
    }
}

/** Explain the source of a previous result, without extending its TTL, generating new
 * evidence, re-submitting it or allowing names/messages to leak into the voice channel. */
export function explainSource(question: string, previous?: Turn, now = Date.now()): Turn | undefined {
    const q = question.trim().replace(/[\s，。！？、,?!]/g, '')
    if (!/^(?:那|这|刚才|你|这个|这次|上次|你刚才|请问)*(?:为什么(?:这么说)?|怎么知道的|有什么依据|依据(?:是)?什么|依据(?:呢)?|证据(?:呢)?|看(?:看)?依据|是真的(?:吗)?|是真的吗|真(?:的)?(?:执行|提交|修改|改|创建|查过|查到)了?吗|是(?:模拟|mock)的吗|数据从哪来(?:的)?)$/i.test(q)) return
    if (!previous || previous.receipt?.confirmation) return
    if (previous.calculation) return { ...previous, question, answer: {
        ...previous.answer, text: '本机计算：' + previous.calculation.formula + '，' + previous.calculation.text
    } }
    if (previous.chat) {
        if (/为什么/.test(q)) return
        const text = (previous.cloud ? 'Gemini Live' : '本机模型') + '回答，没有查询工作记录。'
        return { question, answer: { text, focus: 'progress', evidence: [] } }
    }
    const receipt = previous.receipt
    if (!receipt || !previous.checked || now < previous.checked || now - previous.checked >= FRESH_MS) return
    const text = {
        verified: '提交后，我重新读取了同一条记录。',
        read: '来自上次 ' + (receipt.source ?? 'Matemind') + ' 的结果，没有重新查询。',
        draft: '只是草案，没有提交。',
        catalog: '这是当前权限，没有执行操作。',
        clarify: '要求不明确，没有执行操作。',
        blocked: '上一步没有执行。',
        failed: '上次查询没有得到可以核对的结果。',
        unknown: '上次提交后没能核对结果。请查原记录，不要重复提交。',
        confirm: ''
    }[receipt.outcome]
    if (!text) return
    return { ...previous, question, answer: { ...previous.answer, text, expand: true } }
}

/** Only deterministic work questions and references to an actual list may touch Matemind.
 * In particular, "哪个" and "运行" in an open question are not workspace requests. */
export function wantsWork(question: string, topic: Topic | null, now: number): boolean {
    if (discussesWork(question)) return false
    if (asksForAttention(question)) return true
    const q = normalizeSpeech(question).replace(/[，。？！,?!\s]/g, '')
    if (/^(现在|目前|最近)?(怎么样了?|情况如何|进度如何|进展如何|什么情况|进度|验收结果|汇报进度|有什么进展|待办|待处理|整个会话进度|回到会话列表|任务列表|会话概览)(吗|呢)?$/.test(q)) return true
    // Personal, unscoped questions go through the workbench reader or its
    // semantic selector. A session-only count can miss a task waiting on us.
    if (topic && /需要我|要我(做|处理|决定)|等我(回答|决定|确认|处理)/.test(q)) return true
    if (/(会话|任务|验收项|待办|工单|复核).*(有多少|几个|哪些|工作|在线|思考|运行|状态|进度|进展|要我|验收|怎么样|清单|列表|通过|完成|结束|失败|做什么|待办|到哪|如何)/.test(q)) return true
    if (/(哪些|几个|多少|所有|查看|看看|全部|正在进行的|我问的是|我说的是|进行中的|列出).{0,6}(会话|任务|待办|验收项|复核结果)/.test(q)) return true
    if (ordinal(q) && (topic || /^第.{1,2}(个|条|项|位)(呢|怎么样|情况|进度)?$/.test(q))) return true
    if (!topic || now < topic.checked || now - topic.checked >= FRESH_MS) return false
    return /^(那|所以|再|现在)?(为什么|为啥|依据|证据|原因|详情|看依据|哪些|哪几个|哪个|哪一个|不是这个|不对|展开|然后呢|那个|具体|验收|要我处理什么|工作进度|能发|能不能用|可以用|好了|可以上线|能上线|能不能发|继续|怎么回事)(了|呢|吗|了没|说说|一点|是啥)*$/.test(q)
}

export function isWorkspace(words: string) {
    return Boolean(companionArea(words)) || localReply(words) !== undefined ||
        /matemind|haiq|\bmate\b|session|哈[气记奇琪吉基其器旗企齐]|麦特|美特|会话|任务|员工|定时|在跑|待办|待确认|在线|审批|第.{1,3}(项|位|个|条)|依据|你怎么知道|刚才那|有没有成功|执行|接管|撤回|取消|别动|先别|机械臂/i.test(words)
}

/** Additional guard for opt-in, non-sensitive voice tests. This is a routing
 * rule, not a guarantee that arbitrary speech contains no private information. */
export function keepOnDevice(words: string) {
    if (!words.trim() || mayNeedAttention(words) || isWorkspace(words) || wantsWork(words, null, Date.now())) return true
    const q = words.replace(/\s/g, '')
    const work = /工作|工程|项目|数据|公司|内部|同事|客户|权限|日程|开会|会议|报告|记录|提交|工单|消息|文件|服务器|本机|本地|团队|进度|创建|部署|上线|发给|帮我查|代我|待处理|代码|大脑|切换|迈特|matemind|haiq|workspace|employee|schedule|project|task/i
    const personal = /账号|账户|个人|隐私|密码|口令|密钥|令牌|验证码|手机|号码|电话|地址|住址|邮箱|邮件|身份证|银行卡|https?:|@|\d{6}|[一二三四五六七八九零〇]{7}|account|password|secret|token|api[-_]?key|private|e-?mail|phone/i
    return work.test(q) || personal.test(q) ||
        /拍板|草案|待办|待批|答复|要处理|手[上头里]|等我|等着我|需要我|过目|点头|验收|找我|轮到我|卡在我|未处理|inbox|pending|todo|actionitems/i.test(q)
}

/** Single entry point for voice and text. The caller owns the frame per window.
 * A read returns data only; neither the source nor the text can dispatch commands. */
export async function converse(
    home: Scope,
    previous: Topic | null,
    question: string,
    read: (scope: Scope) => Promise<Snapshot>,
    signal: AbortSignal,
    clock = Date.now,
    chat?: Chat,
    lastList?: CompanionReceipt['area']
): Promise<{ turn: Turn | null; topic: Topic | null }> {
    signal.throwIfAborted()
    const area = companionArea(question)
    // "What needs me?" inside one selected task/session stays scoped. The
    // overview, including both preview modes, uses the workbench projection.
    const scoped = area === 'attention' && (home.kind === 'session' || home.kind === 'task' ||
        (previous?.scope.kind === 'task' || previous?.scope.kind === 'session') && /这[个项条]|当前会话/.test(question))
    const useDesk = chat && !scoped && (area || (lastList === 'attention' && followsAttention(question)) ||
        (lastList && /第.{1,3}(个|项|位|条|件|份)|^(暂停|恢复|看看|哪个|哪些|还有谁)/.test(question)))
    const local = localReply(question)
    // A standalone "stop" always silences the speaker, even with a live employee list.
    if (local === '' || (!useDesk && local !== undefined)) {
        return {
            turn: local ? { question, answer: { text: local, focus: 'progress', evidence: [] } } : null,
            topic: previous
        }
    }
    if (chat && (useDesk || !wantsWork(question, previous, clock()))) {
        const response = await chat(question, signal)
        signal.throwIfAborted()
        return { turn: present(question, response, clock()), topic: null }
    }
    const next = route(home, previous, question, clock())
    const snapshot = await read(next.scope)
    signal.throwIfAborted()
    if (snapshot.key !== keyFor(next.scope) || snapshot.kind !== next.scope.kind) throw Error('Source mismatch')
    const reply = answer(snapshot, next.prompt, next.context, clock())
    const rows = reply.evidence.map(({ key, target }) => ({ key, target }))
    return {
        turn: { subject: snapshot.title, question, answer: reply, checked: snapshot.checked },
        topic: {
            scope: next.scope, checked: snapshot.checked, rows,
            context: { key: snapshot.key, focus: reply.focus, selected: reply.selected, order: rows.map(f => f.key) }
        }
    }
}
