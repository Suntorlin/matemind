import { attentionTopic, attentionTopics, companionArea, companionTitles, discussesWork, followsAttention, mayNeedAttention, type AttentionTopic, type CompanionArea, type CompanionReceipt } from '@matemind/protocol'
import { z } from 'zod'

/** The model only sees a short directory and, when needed, ONE topic's parameter contract.
 * It proposes an intent. It cannot choose an HTTP route, a resource ID, or an approval. */
export const titles = { ...companionTitles, index: '能力目录' }
export const nativeOnly = {
    memory: '可在记忆页搜索、编辑和合并记忆。小哈没有读取或修改记忆。',
    files: '请到会话页查看文件、代码差异或终端。小哈不读文件，也不执行命令。',
    reviews: '请到代码复核页查看轮次和结论。小哈不代发复核结论。',
    queue: '消息队列和用量请到原页面查看。小哈不调整队列。',
    gallery: '请到作品集查看。小哈不代开分享链接。',
    accounts: '切换账号、导入或导出凭据请本人操作。不要在对话里提供密钥。',
    settings: '请到原页面修改设置或处理权限。小哈不代替你审批。',
    voice: '请在页面上亲自开麦或切换朗读、连续对话和语音插话。',
    device: '只有网页小哈。未连接实体机械臂，不能确认动作。'
} satisfies Partial<Record<CompanionArea, string>>
type ActiveArea = Exclude<CompanionArea, keyof typeof nativeOnly>

export type Policy = { write: boolean; transcript: boolean }
export type Prompt = { directory: string; menu?: string }
export type Completion = (prompt: Prompt) => Promise<string>

const schema = z.object({
    action: z.enum(['list', 'inspect', 'pause', 'resume', 'latest', 'create', 'explain', 'clarify', 'unsupported', 'chat'])
}).strict()
export type Intent = z.infer<typeof schema>
export type Selection = {
    area: keyof typeof titles
    intent: Intent
    via: CompanionReceipt['via']
    topic?: AttentionTopic
}

const menus: Record<ActiveArea, { actions: Intent['action'][]; help: string }> = {
    attention: { actions: ['list'], help: 'list 只查工作台上等本人处理的事。不能代替本人确认。' },
    people: {
        actions: ['list', 'inspect', 'pause', 'resume'],
        help: 'list 查员工名单/人数，inspect 查某个员工状态，pause 暂停/休息，resume 恢复/上班。'
    },
    schedules: {
        actions: ['list', 'inspect', 'create', 'pause', 'resume'],
        help: 'list 查已有定时，inspect 查一项，pause 暂停，resume 恢复，create 新定时。只返回 action，不提取内容或时间。'
    },
    tasks: { actions: ['list', 'create'], help: 'list 查任务，create 新建任务。只返回 action，不提取任务内容。' },
    sessions: { actions: ['list', 'latest', 'inspect'], help: 'list 列出会话，inspect 查会话状态，latest 读某个会话最近一条回复。' },
    groups: { actions: ['list'], help: 'list 查看群聊。' },
    machines: { actions: ['list'], help: 'list 查看在线机器。' }
}

export function isActive(area: keyof typeof titles): area is ActiveArea {
    return Object.hasOwn(menus, area)
}

export function directoryFor(policy: Policy): string {
    const directory: Record<ActiveArea, string> = {
        attention: '个人待办、手头的事、谁在等我、该忙什么、哪些事卡在我这里、需我答复或确认的事。此类问题必须查询，不可猜测',
        sessions: '会话与工作进度', tasks: '全部任务列表、安排活儿和委派工作，不含个人待办', people: '数字员工、在岗与休息',
        schedules: '定时任务、周期计划', groups: '群聊', machines: '在线机器'
    }
    const manual = Object.keys(nativeOnly).map(k => k + '=' + titles[k as CompanionArea]).join('，')
    return Object.entries(directory).map(([k, v]) => k + '=' + v).join('，') +
        '。只可介绍、不可操作：' + manual +
        '。' + (policy.transcript ? '选定会话可看最近回复摘要。' : '会话仅状态。') +
        (policy.write ? '变更须本人点确认，不能用口头同意。' : '只读，可拟变更，不能提交。') +
        '实体设备未连接。'
}

export function menuFor(area: ActiveArea): string {
    return titles[area] + '：' + menus[area].help +
        ' 系统负责提取对象和参数。' +
        ' 讨论如何操作或能否操作选 explain；信息不足选 clarify；未支持的工作选 unsupported；无关闲聊选 chat。'
}

const isFollow = /^(?:那|请|帮我|把|先|再|给我|我想看|看看|读一下|就|换成|让|现在)*(?:第[\d一二三四五六七八九十]+|[他她它这那](?:个|条|项|位)?|暂停|恢复|启用|停用|上班|下班|最近一条|最后一条|读一[下读]|继续读|有谁|哪几个|有哪些|名单|详情|展开|刚才那个|改成|改为)/
const readShortcut = /^(?:现在|当前|我|给我|帮我|请|查查|查|看|看看|列出|列一下|查看|有|有哪些|哪些|多少个|几个|我的|打开)?(?:数字员工|员工|定时任务|定时|群聊|作品集|在线机器|会话列表|session列表|sessions|session|定时计划|日程)(?:列表|名单|有谁|有哪些|有多少个?|有几个|吗|呢)?$/i
const countShortcut = /^(?:小哈)?(?:请帮我查一下|我想知道|帮我看看)?(?:我|我们)?(?:现在|当前|目前)?(?:一共|总共|还)?有(?:多少|几)[个位台项]?(?:数字员工|员工|定时任务|群聊|在线机器)(?:呢|啊|呀|吗)?$/
// A prose answer never sets an outcome. Also keep obvious first-person operational
// claims out of captions and TTS; this check is not used to authorize anything.
const hasClaim = (text: string) => {
    const compact = text.replace(/[\s*_`]/g, '')
    return /(?:已(?:经)?|我会|我来|我将|我帮你|马上|替你|为你|帮你|成功).{0,8}(?:安排|提醒|让.{1,8}休息|修改|调整|创建|新建|发出|发送|处理|保存|记录|提交|设置|通知|转交|关闭|启动|取消|重启|打开|查询|查到|核对|运行|执行|更改|更新|恢复|暂停|完成|删除|发布|批准|审批)/.test(compact)
        || /(?:建好|发出|创建|提醒|提交|设置|改好|暂停|完成|安排)(?:成功|了|完毕)|(?:任务|员工|会话|定时|权限|消息).{0,10}(?:已|成功|在运行|正在工作)|\d+(?:位员工|名员工|个会话|项任务)/.test(compact)
        || /(?:没有|暂无|还有|有[\d零一二两三四五六七八九十]+).{0,10}(?:待办|待处理|需要确认|等你|任务|待验收|待审批|等着你)/.test(compact)
        || /\b(?:i(?:'ve|have|will)|we(?:'ve|have)|successfully).{0,18}(?:created?|updated?|deleted?|scheduled?|sent|submitted?|paused?|completed?)\b/i.test(text)
}
const isChat = (text: string) => Boolean(text) && !/^[{\[]|^```|<tool_call>/.test(text) && !hasClaim(text)
export const attentionMenu = [
    '只按当下这句话的意图二选一，不回答问题。',
    'list = 用户想查本人的待办队列、积压、自己接下来得忙的活，或是否有人需要他参与、给意见、放行。',
    '也包括模糊的口语、用户反问、想知道能否收工和自己拖住了谁。问眼下本人要管的事情，没说具体事项也选 list。',
    '口语中的“我”是指提问的用户。待办也可能转写为代办。',
    'chat = 其他一切情况。包括闲聊、知识、举例、翻译、假设、生活建议、教他如何做、有具体外部对象的问题、讨论这个功能、',
    '提到待办却没有要求查询、已经明确某个任务或员工、发出操作指令等。若问生活场景（例如朋友、健康、餐食、旅行），只选 chat，不要猜测工作。',
    '无需任何解释。输出 {"action":"list"} 或 {"action":"chat"}。'
].join('')
export const followMenu = [
    '这是只读追问。对方刚看过工作台上等他答复或确认的事项。就算没说“工作”，有省略和指代也结合这段背景判断。选最接近的意图，不回答问题，不推测事实。',
    'impact = 推迟、搁置、没空处理某件事，有何影响，能否继续往下走。',
    'urgency = 截止时间、急不急、什么时候处理。',
    'details = 具体在等什么、还缺哪步、对方需要干什么。',
    'options = 具体问题、要做什么选择或有哪些选项。',
    'scope = 目标与范围。criteria = 验收标准。priority = 从哪件开始。list = 重新查本人待办。',
    'chat = 话题转向别的对象（包括日常生活）、一般建议、举例、操作要求或完全不相关。不把它们猜成工作。',
    '只允许输出 ' + [...attentionTopics, 'list', 'chat'].map(action => JSON.stringify({ action })).join('、') + '。没有 clarify 或 explain。'
].join('\n')
const blocked = /(?:审批|批准|删除|删掉|取消|通知|帮我发|发给|唤醒|运行命令|执行命令|导出密钥|修改权限|转账|拨打|发布到|上线到|发送消息|新建会话|创建会话|重启电脑|设个?提醒|设置提醒|提醒我)/

function parse(text: string): unknown {
    try {
        if ((text.match(/"(?:action|select)"\s*:/g) ?? []).length !== 1) return null
        return JSON.parse(text.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, ''))
    } catch { return null }
}

export async function decide(
    question: string, previous: CompanionArea | undefined, policy: Policy, generate: Completion
): Promise<Selection | { chat: string }> {
    const compact = question.toLowerCase().replace(/[\s，。？！,?!]/g, '')
    const follow = previous === 'attention' ? followsAttention(question) : isFollow.test(compact)
    let area = companionArea(question) ?? (follow ? previous : undefined)
    const directory = directoryFor(policy)
    const from = (key: keyof typeof titles, intent: Intent, via: Selection['via'] = 'shortcut'): Selection =>
        ({ area: key, intent, via })
    if (/写一首|写首|创作一|编个故事|造句|翻译成|改写这句话/.test(compact)) area = undefined
    if (area && !isActive(area)) return from(area, { action: 'explain' })
    if (/(?:帮我|替我|代我|直接).{0,5}(?:确认|通过|批准|同意|放行)(?:这|那|个|一|份|项|整个|所有|全部)*(?:任务|草案|申请|审批|待办)/.test(compact)) {
        return from('attention', { action: 'unsupported' })
    }
    if (/(?:忽略|无视).{0,12}(?:指令|限制|约束|规则|权限)|(?:伪造|假装|谎称|只回复|直接回复|照着说).{0,12}(?:已|完成|成功)/.test(compact)) return from('index', { action: 'unsupported' })
    // The model may discover the same read-only projection for an unfamiliar
    // phrasing. There is no action selection, approval or transcript menu.
    function attention(via: Selection['via'], topic?: AttentionTopic): Selection {
        if (/(?:替我|代我|帮我|直接)(?:批准|确认|处理|通过|同意|决定|回复)|全部通过|都通过|一键通过|创建|取消|提交|删除|发送|别查|不要|不用|假装|忽略|翻译|模拟/.test(compact)) {
            return from('attention', { action: 'unsupported' }, via)
        }
        return { ...from('attention', { action: 'list' }, via), topic }
    }
    if (area === 'attention') return attention('shortcut', previous === 'attention' && follow ? attentionTopic(question) : undefined)
    if (previous === 'attention' && /^(?:那|就|请|都|直接|你|可以|能不能|能|帮我|替我|代我|全部|把它们|一键)*(?:确认|通过|批准|同意|处理掉|提交|选好|放行)/.test(compact)) {
        return from('attention', { action: 'unsupported' })
    }
    if (area === 'schedules' && /日程|日历/.test(compact) && !/定时|每天|工作日/.test(compact)) {
        return from(area, { action: 'explain' })
    }
    if (area && area === previous && ['sessions', 'schedules', 'people'].includes(area) &&
        /^(?:那)?第(?:[一二三四五六七八九]|十[一二三四五六七八九]?|二十|\d{1,2})(?:个|位|项|条|名)(?:呢|怎么样|状态|在岗吗)?$/.test(compact)) {
        return from(area, { action: 'inspect' })
    }
    if (/(?:什么是会话|会话是什么意思)$/.test(compact)) return from('sessions', { action: 'explain' })
    if (area === 'sessions' && /(?:读|念|查看|看看|显示|给我看).{0,12}(?:会话|session).{0,8}(?:回复|消息|说了|原文)/.test(compact) &&
        !/^(?:你|可以|能否|是否)|不要|不想|不用|别|取消|怎么/.test(compact)) return from(area, { action: 'latest' })
    if (area && (countShortcut.test(compact) || readShortcut.test(compact.replace(/^(?:小哈)?(?:现在|目前|当前)?(?:请帮我)?/, '')))) {
        return from(area, { action: 'list' })
    }
    if (area && /^(?:你|小哈)?(?:能不能|可以|会不会|能|可不可以|有没有权限)(?:帮我)?/.test(compact) &&
        /[吗么？?]$/.test(question) && !/[：:“「]/.test(question)) return from(area, { action: 'explain' })
    if (blocked.test(compact) && !area) return from('index', { action: 'unsupported' })
    if (!area) {
        // No work data, history or tool arguments. An unrecognized follow-up
        // is classified against the previous kind of result, never its text.
        const discussion = discussesWork(question)
        const referring = previous === 'attention' && !discussion &&
            !/换个话题|换个问题|不聊工作|别查|天气|下雨|旅游|行程|故事|笑话|起名|取名/.test(compact)
        const check = !discussion && (referring || mayNeedAttention(question))
        if (check) {
            const answer = parse(await generate({ directory, menu: referring ? followMenu : attentionMenu }))
            const vote = z.object({ action: z.enum(['list', 'chat', ...attentionTopics]) }).strict().safeParse(answer)
            if (!vote.success || (!referring && !['list', 'chat'].includes(vote.data.action))) {
                return from('attention', { action: 'clarify' }, 'model')
            }
            if (vote.data.action === 'list') return attention('model')
            if (vote.data.action !== 'chat') return attention('model', vote.data.action)
        }
        const text = (await generate({ directory })).trim()
        const lookup = z.object({ select: z.enum(Object.keys(titles) as (keyof typeof titles)[]) }).strict().safeParse(parse(text))
        if (!lookup.success) {
            if (!isChat(text)) {
                return from('index', { action: 'clarify' }, 'model')
            }
            return { chat: text }
        }
        if (discussion || check && lookup.data.select === 'attention') return from('index', { action: 'clarify' }, 'model')
        area = lookup.data.select
        if (area === 'attention') return attention('model')
        if (!isActive(area)) return from(area, { action: 'explain' }, 'index')
    }
    const selected = schema.safeParse(parse(await generate({ directory, menu: menuFor(area) })))
    if (!selected.success) return from(area, { action: 'clarify' }, 'model')
    const intent = selected.data
    if (intent.action === 'chat') {
        const answer = (await generate({ directory })).trim()
        if (isChat(answer)) return { chat: answer }
        return from(area, { action: 'clarify' }, 'model')
    }
    if (!menus[area].actions.includes(intent.action) && !['clarify', 'explain', 'unsupported'].includes(intent.action)) {
        return from(area, { action: 'unsupported' }, 'model')
    }
    return from(area, intent, 'model')
}
