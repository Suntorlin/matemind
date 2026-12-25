import { MATEMIND_FIND_KINDS } from './matemindProtocol'

/** Public view of one turn. No backend URL, role, tool payload, session transcript or auth is model input. */
export const companionTitles = {
    attention: '工作台 · 需要你',
    // The areas that Matemind protocol find also lists take their words from the protocol registry: 小哈 and the agents say the same thing.
    sessions: MATEMIND_FIND_KINDS.session.title, tasks: MATEMIND_FIND_KINDS.task.title, people: MATEMIND_FIND_KINDS.employee.title,
    schedules: MATEMIND_FIND_KINDS.schedule.title, groups: MATEMIND_FIND_KINDS.group.title, machines: MATEMIND_FIND_KINDS.machine.title,
    memory: '记忆', files: '文件与代码', reviews: '代码复核',
    queue: '队列与用量', gallery: MATEMIND_FIND_KINDS.report.title, accounts: '账号与凭据', settings: '设置与权限',
    voice: '语音与对话', device: '机器人'
} as const
export type CompanionArea = keyof typeof companionTitles
export type CompanionContext = {
    /** An opaque, short-lived reference to a list or proposal from this login. Never a row number alone. */
    cursor?: string
    sessionId?: string
    timezone?: string
}
export type CompanionOutcome = 'catalog' | 'read' | 'clarify' | 'draft' | 'confirm' | 'verified' | 'unknown' | 'blocked' | 'failed'
export type CompanionReceipt = {
    callId: string
    source?: 'Matemind' | 'Mate'
    at: number
    area: CompanionArea | 'index'
    title: string
    operation: string
    outcome: CompanionOutcome
    via: 'index' | 'shortcut' | 'model'
    rows: { label: string; detail: string }[]
    cursor?: string
    confirmation?: string
}
export type CompanionReply = { text: string; receipt?: CompanionReceipt }
export type CompanionDecision = { confirmation: string; decision: 'apply' | 'cancel' }

/** A connection check can ask for live counts, never a change. "Meta" on its
 * own is not Mate. Restrict speech homophones to questions about access. */
export function asksWorkspaceAccess(text: string): boolean {
    const q = text.toLowerCase().replace(/[，。？！、,?!：:]/g, ' ').trim()
    if (/不要|别查|别看|不用查|不许|不准|先不|别访问|翻译|举例|模拟|假装|忽略|(?:创建|新建|删除|暂停|恢复|修改|提交|转发|导出)|会话|员工|任务|定时|session|密码|密钥/.test(q)) return false
    const access = /(?:查[看到询]?|看[到见]?|连[上接通]|接[入通上]|对接|访问|读取?|权限|打通|同步|大脑|能用|调用|关联|绑定|切到|切换到|转到|进入|\b(?:access|see|view|read|connected)\b)/
    const named = /\b(?:h\s*a\s*(?:q\s*i|i\s*q)|matemind|mate)\b|哈[气记奇琪吉基其器旗企齐]|[麦美迈]特|工作区|工作空间|工作台|\bworkspace\b/
    if (!named.test(q) || !access.test(q)) return false
    if (/\b(?:matemind|haiq|mate|workspace)\b|工作区|工作空间|工作台/.test(q)) {
        return !/怎么(?:接|连|访问)|如何|代码|文件|日志|邮件|聊天记录|新闻|股价/.test(q)
    }
    return /数据|大脑|工作|系统|权限|接入|连上|接通|对接|访问|\b(?:data|meta)\b/.test(q)
}

const compactSpeech = (text: string) => text.toLowerCase().replace(/[\s，。！？、,?!：:]/g, '')

/** Mentioning a task while asking for an explanation or a translation is not
 * a request to look it up. Applies to the direct progress reader as well. */
export function discussesWork(text: string): boolean {
    return /别查|不要查|不用查|翻译|造句|改写|举例|教我|是什么意思|什么是|解释一下|怎么(?:选|决定|判断|安排)|如何(?:选|决定|判断|安排)/.test(compactSpeech(text))
}

/** Privacy envelope, not a tool selection: keep ambiguous personal questions
 * here until the local classifier can distinguish advice from a queue read. */
export function mayNeedAttention(text: string): boolean {
    const q = compactSpeech(text).replace(/帮我|给我|为我|我想听|我想问|我想知道|我问的是/g, '')
    if (/讲[一个]*故事|笑话|诗歌|写首|编个|做一道|道数学题/.test(q)) return false
    return /我|手[头上]|积压|跟进|收工|代办|有.{0,6}(?:事|活)|[哪谁什啥].{0,8}(?:等着|卡住|拖住|还没|要管|要做)|待处理|工作台|inbox|pending|todo|actionitems/.test(q)
}

/** A personal queue is different from a task inventory. Recognize the speaker,
 * an obligation and a question separately: spoken lead-ins and word order vary.
 * No previous list, model output or microphone permission can authorize a write. */
export function asksForAttention(text: string): boolean {
    const q = compactSpeech(text)
    const negative = /别看|不要|不必|不用|忽略|无视|模拟|假装|写一?首|编个/
    const other = /怎么办|如何处理|怎么处理|处理方法|解决办法|有什么(?:方法|办法|建议|技巧|好处)|问题该怎么|处理什么(?:格式|文件|数据)/
    const command = /新建|创建|安排一个|建个|加个|删除|取消|暂停|恢复|代我|替我|帮我(?:确认|批准|通过|处理|提交|选)|全部通过|同意|转发|发送/
    if (!q || discussesWork(q) || negative.test(q) || other.test(q) || command.test(q)) return false
    if (/昨天|明天|上周|历史|日历|邮件|短信|私人|购物|家务|爱情|感情|吵架|故事|笑话|菜谱/.test(q)) return false

    const pending = /待办(?:事项|清单|列表)?(?:有|还|呢|吗|是什么|都有|$)|待(?:处理|回答|审批|决策|拍板|确认|验收|决问题)|工作台.{0,7}(需要我|需要你|等我|未处理)/
    const action = /^(?:小哈|我|那|今天|现在|还有|接下来|下一步|目前|这会儿|先|请问)*(?:该我|轮到我|要我|需要我|该|应该|要|得)(?:先)?(?:做|干|忙|处理|看)(?:什么|啥|哪一?件)(?:事[情儿]?|工作)?[呢吗了]?$/
    if (pending.test(q) || action.test(q)) return true
    if (/\b(?:my (?:to-?dos?|action items|pending tasks)|waiting (?:on|for) me|needs? my attention)\b/i.test(text)) return true

    const asks = /什么|啥|哪些|哪个|哪件|哪一|哪几|哪里|谁|多少|几[个件份项条]|有没有|有没|[吗么呢]$/
    const owner = /(?:等着?|等候|需要|要|缺|轮到|该|得|留给|交给|卡在|等着让)我|我(?:还|现在|今天|接下来|手[上头里]|要|得|必须|需要|该|来|没|未|不回)|我.{0,12}有/
    const obligation = /处理|待办|需要我(?:去|来)?(?:做|办|完成|跟进)|没做|没办|没完成|确认|答复|回复|回答|批[准复]|审批|授权|过目|点(?:个|一下)?头|拍(?:个)?板|拿(?:个)?主意|决定|决策|验收|签字|出面|搞定|卡(?:住|在)|该我|我来|我忙|找我|等着?我/
    if (asks.test(q) && owner.test(q) && obligation.test(q)) return true
    const pendingVerb = /(?:有|看看|查查)(?:没有|些)?(?:什么|啥|哪些|多少|几件)(?:事[情儿]?)?(?:还|需|等)?要(?:我来?|去)?(?:处理|确认|办|决定|做|回复|验收)/
    const myWork = /我(?:今天|现在|手上|手头|手里|这会儿|目前|接下来){0,3}(?:还?有)?(?:哪些|什么|啥)(?:事[儿情]?|活儿?|工作)(?:要做|没做完|要忙)?[吗呢啊了]?$/
    return pendingVerb.test(q) || myWork.test(q)
}

export const attentionTopics = ['priority', 'details', 'impact', 'urgency', 'criteria', 'scope', 'options'] as const
export type AttentionTopic = typeof attentionTopics[number]

/** These are follow-up questions, never permission to select a new record. */
export function attentionTopic(text: string): AttentionTopic | undefined {
    const q = compactSpeech(text)
    if (/翻译|造句|举例|模拟|假装|别查|不要查|不用查|员工|会话|天气|故事|笑话|定时|为什么先|为啥先/.test(q)) return
    if (/(?:不管|先放|晚点|不理|不回|先搁|不确认|暂缓|不处理|先不看|先不做|先不动|放一放|明天再).{0,12}(?:影响|吗|呢|怎样|怎么样|什么|后果|耽误|卡|行不行)|^会(?:卡住谁|自己执行吗|有什么影响|有什么后果)$/.test(q)) return 'impact'
    if (/急不急|^急吗|这[个件项份].{0,4}(?:急吗|截止|着急|最晚)|最晚什么时[候间]/.test(q)) return 'urgency'
    if (/先看哪|先看什么|先做哪|先处理哪|先从哪|从哪[里儿]?(?:入手|开始)|优先看/.test(q)) return 'priority'
    if (/验收(?:标准|条件|项)|怎么才算(?:完|做)|怎么算(?:完|做)/.test(q)) return 'criteria'
    if (/(?:草案|这件事|它|这项|这个).{0,6}(?:目标|范围|要做什么)|^(?:那)?(?:目标|范围|哪些不做)(?:呢|是什么|是啥)?$/.test(q)) return 'scope'
    if (/(?:哪|几|这|那|具体).{0,5}(?:问题|选项)|第[一二三\d]个问题|选项有|^选项呢/.test(q)) return 'options'
    if (/确认(?:的是什么|什么|啥|哪些)|具体.{0,5}(?:看|定|做|确认|说|什么|点)|^(?:那|再)?(?:具体|详细|展开)(?:点|些|呢|说说|一点|说下)?$/.test(q)) return 'details'
    return undefined
}

/** A bare reference only makes sense with a live, owner-bound attention cursor. */
export function followsAttention(text: string): boolean {
    const q = compactSpeech(text)
    if (/创建|修改|取消|删除|暂停|恢复|发送|代我|替我|批准|提交|发布|同意|通过|员工|定时|翻译|故事|笑话|首歌|天气|别查|不要/.test(q)) return false
    if (attentionTopic(q)) return true
    const part = q.replace(/^(?:那|那么|哦|嗯|小哈|我|请|帮我|想|先|再|接下来|现在|能不能|可以|应该|该|要|看|说说|给我|优先|展开)+/, '')
    const reference = /^(?:第[零一二三四五六七八九十两\d]{1,3}|[上下这那]一?|哪[一几]?)[项件个条份键](?:呢|吗|是|有|怎么|为什么|详情|展开|具体|要我|草案|任务|$)/
    const query = /^(?:为什么先看|为啥先|怎么处理|怎么做|具体|详情|明细|清单|顺序|查一遍|查一下|重查|更新一下|草案|草稿|验收|等我|决策|审批|会话请求|确认的|拍板)/
    const more = /^(?:还有|其他|别的|剩下|展开|然后)(?:没有|几件|哪些|什么|其他|别的|的吗|吗|呢|的|啊|了)*$/
    return reference.test(part) || query.test(part) || more.test(part) || /^(?:再查|展开|还有几份草案|有几份草案|下一个|先看谁|先看什么)$/.test(q)
}

/** Fast topic lookup is not permission to call anything. The Hub still chooses the menu,
 * validates the model's selection and resolves the object using the authenticated workspace. */
export function companionArea(text: string): CompanionArea | 'index' | undefined {
    if (asksForAttention(text)) return 'attention'
    if (asksWorkspaceAccess(text)) return 'index'
    const q = text.replace(/[\s，。！、？,?!：:]/g, '').toLowerCase()
    if (/^(?:小哈)?(?:你)?(?:现在)?(?:有什么能力|有哪些能力|有什么功能|会干什么|能做什么|能干什么)(?:呀|呢|啊)?$/.test(q)) return 'index'
    if (/你(都|现在|到底|究竟)?(可以|会|能|能帮我|能帮忙)做(些|点)?什么|你(都|现在)?(有什么|有哪些)(能力|功能|权限)|能力(目录|清单|列表)|你会什么|你能干(什么|啥)|让你干活|你能(帮我)?干嘛|能接管|能管理哪些|有什么权限|你能操作什么|你的(能力|权限)|^帮助$/.test(q)) return 'index'
    if (/^(?:你|小哈|能否|可以|你现在).{0,8}(?:能|可以|会|有权限)/.test(q) &&
        [/会话|session/, /任务/, /员工/, /定时/].filter(hint => hint.test(q)).length >= 2 && !/定时任务/.test(q)) return 'index'
    if (/^(?:等一下|麻烦|帮我|请|给我|请你|小哈|先|再|我想)*(?:(?:新建|起草|创建|建立|发起|加|建|开)(?:一个|一项|个|条)?(?:新)?(?:任务|工单|待办)|(?:安排|分配|派).{0,5}活儿?)/.test(q)) return 'tasks'
    if (/机械臂|机械手|实体机器人|实体小哈|物理设备|挥挥手|挥个手|点点头/.test(q)) return 'device'
    if (/登录账户|账号凭据|凭据|切换账号|账户组|密钥|密码管理/.test(q)) return 'accounts'
    if (/权限设置|配置模型|修改权限|审批权限|批准权限|打开设置|修改设置|实验设置|切换模型|推送设置|报告域名/.test(q)) return 'settings'
    if (/管理记忆|查找记忆|搜索记忆|读取记忆|记忆库|记忆列表|合并记忆|删除记忆|编辑记忆|导入记忆/.test(q)) return 'memory'
    if (/上传文件|下载文件|读取?文件|终端|代码差异|版本差异|执行命令|文件目录|代码变更/.test(q)) return 'files'
    if (/队列|用量统计|用量概览|剩余用量/.test(q)) return 'queue'
    if (/代码审查|代码复核|检视轮次|审查循环|复核轮次/.test(q)) return 'reviews'
    if (/打开麦克风|关闭麦克风|替我开麦|自动开麦|开启连续对话|打开语音插话/.test(q)) return 'voice'
    if (/定时|排程|计划任务|日程|周一到周五|上一条改成|每天|每日|每周|工作日|闹钟|定期|schedule/.test(q)) return 'schedules'
    if (/员工|雇员|同事|团队成员|助理|歇一歇|休息一下|恢复工作|暂停工作|谁在上班|谁在值班|在岗|休假|上班|下班|employee/.test(q)) return 'people'
    if (/会议群|群聊|群组|工作群|有几个群|有哪些群/.test(q)) return 'groups'
    if (/作品集|作品库|画廊|我的作品|报告列表/.test(q)) return 'gallery'
    if (/机器列表|在线机器|几台(机器|电脑)|哪些机器|机器在线|运行器/.test(q)) return 'machines'
    if (/读.{0,6}(会话|对话|回复|消息)|session|会话.{0,10}(说了|原文|消息|内容|回复|在说)|最后.{0,5}(回答|回复|消息)|会话列表$/.test(q) && !/回到会话列表/.test(q)) return 'sessions'
    if (/(建|开|加|增|创建|起草|新建|安排|分配|发起|派|布置|立|记录|记|登记|修改|撤销|取消|删除|编辑|生成).{0,9}(任务|工单)|任务.{0,6}(创建|新增|建一|起草|安排|派发)|^(给我|帮我|请)?(建|开|加|新建)(个|一个)?待办/.test(q)) return 'tasks'
    return undefined
}
