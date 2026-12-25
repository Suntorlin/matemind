import { asksForAttention, foldedNeed, followsAttention, type AttentionTopic } from '@matemind/protocol'
import { workTitle, type DraftOutline, type Need, type Row } from './workspace'

type Filter = 'all' | Need['kind'] | 'questions' | 'approvals'
type Section = 'criteria' | 'options'
export type QueuePosition = { filter: Filter; index?: number; section?: Section }
type Prior = QueuePosition & { rows: Pick<Row, 'id' | 'revision' | 'label'>[] }
type Answer = {
    text: string
    view: Need[]
    order: Need[]
    position: QueuePosition
    changed?: boolean
    selected?: Need
}

function filterFor(q: string): Filter | undefined {
    if (/全部|所有|总共|一共|回到清单|还有别的/.test(q)) return 'all'
    if (/草[案稿]/.test(q)) return 'draft'
    if (/验收|交付报告/.test(q)) return 'verdict'
    if (/拍个?板|决策|决定|拿个?主意|做主/.test(q)) return 'decision'
    if (/权限|审批|批准|授权/.test(q)) return 'approvals'
    if (/答复|等着?我(?:的)?(?:回[答复音]|答)|待回答/.test(q)) return 'questions'
    if (/会话|session/.test(q)) return 'request'
    return undefined
}

const empty: Record<Filter, string> = {
    all: '工作台里暂时没有等你处理的事。', decision: '暂时没有等你拍板的决定。',
    draft: '暂时没有草案等你确认。', verdict: '暂时没有报告等你验收。',
    request: '在线会话里暂时没有等你的请求。', questions: '在线会话里暂时没有等你回答的问题。',
    approvals: '在线会话里暂时没有请求等你确认。'
}

// Speech uses verified counts and the next action only. The text of the
// underlying work is untrusted and is never injected into speech or a model.
function state(n: Need) {
    if (n.kind === 'decision') return '有一个决定等你拍板'
    if (n.kind === 'draft') return '有一份任务草案等你确认'
    if (n.kind === 'verdict') return '有一份报告等你验收'
    if (n.questions && n.approvals) return '有一个会话等你回答问题和确认请求'
    return n.questions ? '有一个会话等你回答问题' : '有一个会话等你确认请求'
}

function guide(n: Need) {
    if (n.kind === 'decision') return '先看问题和备选方案，再选一项。'
    if (n.kind === 'draft') return '先核对目标和验收标准。'
    if (n.kind === 'verdict') return '先核对报告里的结果和证据。'
    return n.approvals ? '打开会话，先核对请求的内容。' : '打开会话，回复待答的问题。'
}

function ordinal(q: string) {
    const raw = /第([一二三四五六七八九十\d]{1,3})(?:件|项|份|条|个)/.exec(q)?.[1]
    if (!raw) return
    const digits = '零一二三四五六七八九'
    if (/^\d+$/.test(raw)) return Number(raw) - 1
    if (raw === '二十') return 19
    if (raw.startsWith('十')) return 9 + digits.indexOf(raw.slice(1))
    return digits.indexOf(raw) - 1
}

/** An ordinal under a draft card refers to the displayed questions or
 * criteria, not to an unrelated task at that position in the inbox. */
export function detailReference(question: string, prior: QueuePosition) {
    const q = question.replace(/[\s，。？！,?!]/g, '')
    const index = ordinal(q)
    if (index === undefined || /第[一二三四五六七八九十\d]+(?:件|份)/.test(q)) return
    const section: Section | undefined = /问题|选项/.test(q) ? 'options'
        : /标准|条件|验收/.test(q) ? 'criteria' : prior.section
    return section ? { section, index } : undefined
}

/** Every utterance reads again. Resolve ordinals against the last displayed
 * order and check identity and revision, not the new position in a sorted list. */
export function answerAttention(question: string, needs: Need[], prior?: Prior, topic?: AttentionTopic, inCard = false): Answer {
    // Only correct a classifier homophone inside this read-only list.
    const q = question.replace(/[\s，。！？、,?!]/g, '').replace(/(第[一二三四五六七八九十\d]{1,3}|[上下哪]一?)键/g, '$1件')
    const follow = prior && followsAttention(question)
    // "这份草案的验收标准" refers to the selected draft, not the list
    // of final reports. Keep the original list for the next ordinal.
    const filter = topic && prior ? prior.filter : filterFor(q) ?? (follow && !asksForAttention(q) ? prior.filter : 'all')
    const matches = needs.filter(n => filter === 'all' || (filter === 'questions' || filter === 'approvals'
        ? Boolean(n[filter]) : n.kind === filter))
    const order = matches.slice(0, 20)
    const list = (text: string, changed = false): Answer =>
        ({ text, order, view: order, position: { filter }, changed })
    const index = inCard ? undefined : ordinal(q)
    const next = /下一?[件项个份条]|^(?:那|然后)?还有(?:吗|呢|别的|其他|没有|没|啥|什么|么|哪些|$)|^然后呢$/.test(q) && !asksForAttention(q)
    const why = /为什么先|为啥先|排序|顺序/.test(q)
    const pick = /先看|优先|先处理|先做|最急|先办|哪一?[件项个份条]|具体|怎么[做办]|怎么处理|这[份件项条]|详情|展开/.test(q)
    const same = prior?.filter === filter ? prior : undefined
    const lastIndex = same?.index ?? 0
    if (topic && topic !== 'priority' && same && same.rows.length > 1 && same.index === undefined && index === undefined) {
        return list('你指的是清单里的第几件？', true)
    }
    const which = index ?? (next ? lastIndex + 1 : topic === 'priority' ? 0 : pick || why || topic ? lastIndex : undefined)
    if (which !== undefined && same) {
        // No silent substitution if an item disappeared, moved or was edited.
        const changed = same.rows.length !== order.length || same.rows.some((ref, i) =>
            ref.id !== order[i].id || ref.label !== order[i].label || ref.revision !== order[i].revision)
        if (changed) return list('待办有变化。' + (matches.length ? '请按新清单重新选。' : empty[filter]), true)
    }
    if (!matches.length) return list(empty[filter])
    if (which !== undefined && (which < 0 || !order[which])) {
        if (matches.length > order.length) return list('这里只展示前 20 件。请按草案、决策或验收来问。')
        if (next || order.length === 1) return { ...list(order.length === 1 ? '没有别的了，这份清单只有一件。' : '已经是这份清单的最后一件了。'),
            position: { filter, index: lastIndex } }
        return list('这份清单只有 ' + matches.length + ' 件，请按清单里的序号选。', true)
    }
    if (which !== undefined) {
        const row = order[which]
        const text = why ? order.length === 1 ? '因为刚才查的清单里，只有这一件在等你。'
            : '我按工作台的等待顺序列出，超过七天的排在后面，不代表紧急程度。'
            : order.length === 1 && prior ? '就这一件。' + guide(row) : state(row) + '。' + guide(row)
        return { text, position: { filter, index: which }, view: [row], order, selected: row }
    }
    if (matches.length === 1) return list(state(order[0]) + '。')
    const summary = (['decision', 'draft', 'verdict', 'request'] as const).flatMap(kind => {
        const n = matches.filter(x => x.kind === kind).length
        const unit = { decision: ' 个决定', draft: ' 份草案', verdict: ' 份报告', request: ' 个会话' }[kind]
        return n ? [n + unit] : []
    })
    const suffix = matches.length > order.length ? '先列前 20 件。'
        : foldedNeed(order[0].at, Date.now()) ? '这些都已超过七天。' : ''
    return list('有 ' + matches.length + ' 件等你处理：' + summary.join('、') + '。' + suffix)
}

// Only verified counts and workflow states are spoken. The model can choose
// a topic, never the facts. Even on a follow-up the card stays screen-only.
export function explainNeed(row: Need, topic: AttentionTopic, fallback: string): string {
    if (topic === 'urgency') return '我能看到它在等你，但看不到截止时间，没法判断急不急。'
    if (topic === 'impact') {
        switch (row.kind) {
            case 'draft': return '这份草案会先放着，等你确认后任务才会开始。'
            case 'decision': return '这个决定还会等你拍板。其他工作会不会受影响，我没查到。'
            case 'verdict': return '报告已经交了，先不处理就还没验收。'
            case 'request': return '这条请求还在等你回复。我看不到它会不会超时。'
        }
    }
    if (row.kind === 'request' && topic === 'details') return row.detail + '。'
    if (row.kind === 'decision' && topic === 'details') return '你要选一个方案。具体问题在屏幕上。'
    if (row.kind !== 'draft' && ['criteria', 'scope', 'options'].includes(topic)) return '这条待办里没有足够的信息，得回到原页面看。'
    return fallback
}

export function explainDraft(draft: DraftOutline, topic: AttentionTopic, index?: number) {
    const { criteria, questions, nonGoals } = draft
    const count = questions.length
    const checks = criteria.length + ' 条验收标准'
    const choices = questions.map(q => ({
        label: workTitle(q.text), detail: q.options.map(o => workTitle(o.label)).join(' / ')
    }))
    const scope = [{ label: workTitle(draft.goal), detail: '目标' },
        ...nonGoals.map(text => ({ label: workTitle(text), detail: '这次不做' }))]
    const tests = criteria.map(c => ({ label: workTitle(c.text), detail: '验收标准' }))
    if (topic === 'criteria') {
        if (index === undefined) return { text: '有 ' + checks + '，逐条列在屏幕上了。', view: tests }
        if (!tests[index]) return { text: '这份草案只有 ' + checks + '。', view: tests }
        return { text: '这是第 ' + (index + 1) + ' 条验收标准，内容在屏幕上。', view: [tests[index]] }
    }
    if (topic === 'scope') return { text: nonGoals.length ? '除了目标，还列了 ' + nonGoals.length + ' 件这次不做的事。'
        : '目标写在屏幕上了，草案没列出哪些事不做。', view: scope }
    if (!count) return { text: '没有需要你选的方案，核对目标和 ' + checks + ' 就好。', view: [...scope, ...tests] }
    if (topic === 'options') {
        if (index !== undefined) {
            if (!questions[index]) return { text: '草案里只有 ' + count + ' 个问题。', view: choices }
            return { text: '第 ' + (index + 1) + ' 个问题有 ' + questions[index].options.length + ' 个选项。', view: [choices[index]] }
        }
        const lengths = questions.map(q => q.options.length)
        const text = count === 1 ? '这个问题有 ' + lengths[0] + ' 个选项。'
            : new Set(lengths).size === 1 ? '这 ' + count + ' 个问题，每个都有 ' + lengths[0] + ' 个选项。'
            : '这 ' + count + ' 个问题，分别有 ' + lengths.join('、') + ' 个选项。'
        return { text, view: choices }
    }
    if (topic === 'priority') return { text: '先看草案里的 ' + count + ' 个问题，都有备选答案。', view: choices }
    return { text: '看这 ' + count + ' 个问题的选项合不合适，再核对 ' + checks + '。', view: [...choices, ...tests] }
}
