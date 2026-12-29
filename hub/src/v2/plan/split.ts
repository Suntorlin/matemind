/**
 * One message → sentences (segments) with a kind each. Rules only; route.ts asks the judge about
 * the segments whose kind is not sure. Segments joined together give back the exact input.
 */
import { contentLength, core, stripFiller, TOPIC_SWITCH } from './text'

/** context: a statement that belongs to the work next to it. It is never a part of its own. */
export type SegmentKind = 'do' | 'rule' | 'question' | 'ack' | 'context'

/* --------------------------------------------------------------- word lists */

/** The user asks for something: 帮我…, 能不能把…, 是不是应该…, 让 X 去…. */
const ASK = /[找挑选列写做画出给][^，,。]{0,8}给我(?!看过)|是不是(?:应该|该)|能不能(?!用|看[到见]|登录?|打开|找到|正常|行|撑|赶|来得及|做到|记住|连上|收到|退)[^，,。？?]{2,}|帮(?:我|忙|他|她|大家)|麻烦(?:你|他|她|再|把)|(?:能不能|可不可以|能否|可以|要不要|是不是(?:应该|要|得|该|可以|需要)|应该|需要|最好|得)(?:你|您|也|再|先|都|直接)*(?:帮|把|给|让|再|别|加|改|换|删|去|做|写|出|放|调|弄|搞|整|查|看(?!到|见|得)|发|优化|合|拆|接|修|补|重|统一|展示|显示|支持|简|缩|先|转|变|挪|移|对齐)|(?:^|[，,。\s])(?:请|让|叫|找|交给)[^，,。]{1,12}(?:去|来|把|看|做|写|改|查|弄|出|跟|处理|安排|研究|整理)|把[^，,。]{1,40}(?:改|换|删|去|加|调|放|做|写|弄|搞|整|修|补|发|合|拆|移|挪|缩|统一|关|开|停|接|翻|导|上|下|清|列|挂|隐|拉|标|设|存|传|录|剪|配|精|压|简|对|变|减|增|转|挑|选|记|再|也)/

const VERB = /改|换|加(?!班)|删|去掉|去除|去下载|调(?!皮)|重做|做(?:一|个|成|好|完|份|张|套|版|几|下|出)|写|整理|汇总|总结|查|搜|找(?:一|个|下|几|出|找)|看(?:一下|下|看)|检查|核对|测|试(?:一|下|试)|修|优化|重构|合并|合进|上线|部署|发(?:布|给|我|一|个|到|出)|生成|剪|配(?:一|个|上|音|乐|图)|翻译|更新|补|出(?:[一两二三四五几]|个|份|张)|画|设计(?:一|个|下|几)|排(?:一|个|期|版)|安排|订|预约|约(?:一|个|下)|联系|回复|回(?:一|个|下|他|她)|跟进|对比|比较|分析|研究|规划|拆|搭|接入|迁移|备份|导出|下载|上传|统一|处理|弄|搞|缩短|放大|缩小|拉(?:一|个|大|齐)|列(?:一|个|出)|准备|跑(?:一|个|下)|继续|放(?:到|在|大|一)|移(?:到|走|动)|挪|隐藏|显示|打开(?!.{0,3}[慢很不要就])|关掉|停掉|取消|提醒|通知|录|拍|润色|精简|压缩|设置|创建|新建|建(?:一|个|立)|开(?:一|个|始)|定(?:一|个|下)|复盘|监控|盯|停(?!车|顿)|[下上]架|撤(?:掉|下|回)|别(?:发|动|改|做|弄)|(?:[大小长短亮暗快慢粗细高低宽窄]|简单|松|紧|清楚|口语|明显|自然|随意|正式)(?:一|些)?点|(?:再|更)[^，,。]{1,8}一?(?:点|些)|跟进|挨个|([谈看想聊问试改调查找理说写画听])\1|确认(?:一|下)|对齐|减(?:少|到|掉)|增加|转成|挑(?:一|几|个|出)|选(?:一|几|个|出)|催(?:一|下|他|她|着)|review|merge|preview/i

const PROBLEM = /太(?!棒|好|牛|赞|强|厉害|感谢|谢谢)[^，,。]{1,5}|不对(?!吗)|不行|不太(?:行|对|好)|有(?:点|些)?问题|有(?:点|些)(?:慢|乱|丑|多|卡|糊|挤|空|怪|难|小|大|长|短|复杂|不|歪|重)|报错|出错|失败|打不开|点不(?:动|了|开)|没(?:有)?反应|卡(?:住|死|顿)|看不(?:清|见|懂)|不清楚|错了|不好用|坏了|崩了|挂了|丢了|缺(?:少|了)|少了|漏了|重复|不一致|没(?:有)?对齐|不准|不丝滑|关不掉|出不来|进不去|收不到|不知道|找不(?:到|着)|没(?:有)?人(?:看得)?懂|啰嗦|罗嗦|顶出|挤成|叠在一起|是空的|糊了|吞掉|老是|怎么(?:还|又|老)|没更新|不更新|没出|很烦|忘了|用不了|不见了|没了$|挡(?:住|到)|卡住|过时|没到[账货]|跳回|(?:跌|掉|降)(?:了|得|很)|变(?:慢|差|少)|[对跟]不上|没(?:有)?对上/

const WH = /怎么样|怎样|到哪|到底|在哪|差在|过了没|多少|什么时候|为什么|为啥|有没有|(?:^|[^那这好们])几[个点条天次]|哪(?!怕)[个些里天位家种款条]|来着|什么[？?。，,\s]*$|谁|是什么|什么意思|怎么(?:做到|回事|算|来)|是不是|对不对|多久|能不能/

/** 「想几个方案吧」, 「给官网出几条标题」: 几 says 「some」 here, not 「how many」. Put as a question it stays one. */
const MAKES_SOME = /(?<![我他她在要得该能会才]|[我他她]们)(?:想|出|写|列|拟|起)(?:出)?几[个条种套版份][^，,。？?！!]{0,12}(?:方案|点子|创意|选题|主意|思路|标题|名字|文案)(?!了|过|[^，,。]*(?:吗|呢|够|行|多少|怎么|什么|哪))/

/** Progress of work in flight: always a question, even with 帮我看下. */
export const PROGRESS = /进展|进度|到哪(?:了|一?步)|(?:(?:做完|改完|弄完|写完|搞定|修好|做好|改好|弄好|完成|上线)了?|(?:好|发|修)了)(?:吗|没有?)(?:[？?。，,\s]|$)|(?:做|改|弄|写|修)得?怎么样|还差(?:什么|多少)|卡在哪/
const MAKES_DOC = /(?:写|出|做|整理|汇总|生成)[^，,。]{0,14}(?:报告|报表|表格?|文档|总结|方案|清单|列表|周报|日报|简报)/

/** 「它交回来以后」, 「上线以后」 is 「after that」 and no rule. */
const RULE_TIME = /(?<![来去完好后定毕到成过线布走掉出]|(?<!对)了|之)以后(?!再说|再看|再做|再弄|有机会|会|可能|应该会)|今后|往后(?!推|挪|放)|从(?:现在|今天|今|明天|下周)起?(?:开始)?|永远|任何时候|凡是|不管(?:什么|谁|哪)|记住|长期/
const RULE_MUST = /最多|至少|不超过|都|不要|别|不许|不能|不准|必须|一律|要|先|只|统一|默认|得|用/
const RULE_EACH = /所有[^。，,！？!?]{0,16}(?:都要|都得|都不|必须|不要|要先)|每(?:次|回|当)[^。！？!?]{0,30}(?:都要?|都得|先|必须|要|不要|别)|一律|(?:默认|统一)(?:都|就|用|按)[^，,。]{2,}/
const RULE_SOFT = /不要再|别再|不准再|都要(?!是|不)|都得|必须都?/
/** Words that tie a must to one occasion, so it is work and not a rule. */
const ONCE = /这次|今天|明天|这(?:一)?(?:版|条|张|个|篇|页)|现在就?|马上|等会|待会|晚点|这周|下午|晚上/

const PRAISE = /不错|很好|挺好|真好|太好|太棒|很棒|真棒|棒|太牛|牛啊|(?:真|好|太|很)厉害|^厉害|就这么定|认可|同意|赞成|(?:就)?按(?:这个|你说的|你的)(?:方向|思路|方案|来)?|赞|喜欢|满意|漂亮|好看|舒服|辛苦|谢谢|感谢|收到|没问题|没事|哈哈|可以(?:的|了|啊|呀)?[，,。！!\s]*$|^(?:好的?|行|嗯|OK|ok|对)[呀啊吧的]*[，,。！!\s]*$|还可以|就这样|先这样|好(?:多|很多)了|好很多|没(?:什么|啥)(?:大)?问题|差不多了|以后再(?:说|看)|先放(?:着|一放)|先不(?:用|管|做|弄|急)|暂时不(?:用|管)|知道了|明白了|不急/

const NARRATIVE = /^(?:我|我们|咱们?)(?:这边)?(?:刚刚?|刚才|昨天|今天|前天|上周|已经|之前|早上|下午|晚上|自己)?[^，,。]{0,20}(?:了|过)(?:[^，,。]{0,10})[，,。\s]*$|^(?:昨天|今天|前天|上周|刚才|刚刚)(?:我|我们)[^，,。]{0,20}(?:了|过)/

/** 「…点不动，怎么回事」: asks about the defect just named, so it stays with it. */
const ASKS_WHY = /^(?:这是|到底是?)?(?:怎么回事|为什么|为啥|什么情况|什么原因|咋回事)/
/** 「这两件怎么都没回复」: points back at what was just said and complains about it, so alone it means nothing (it went to somebody else). */
const POINTS_BACK = /^(?:那|这|上面|刚才|刚刚|前面)(?:[一两几三四]?[个些件条句])?(?:事情?|问题|话|消息)?(?:怎么|为什么|为啥|咋)/
/** 「怎么都没回复」: asks where the answer is. That is a question, not the work 「回复」. */
const NO_REPLY = /(?:怎么|为什么|为啥|咋)[^，,。？?！!]{0,6}没(?:有|人)?(?:给我|跟我)?(?:回复|回我|回话|回音|答复|回答|理我)/
const COMPARATIVE = /(?:[大小长短亮暗快慢粗细高低宽窄松紧]|简单|清楚|口语|明显|自然|随意|正式)(?:一|些)?点/g
const CONDITION_HEAD = /^(?:如果|要是|假如|万一|等(?!等)|当|因为|由于|既然|虽然|为了|关于|至于|除了|比如|只要|哪怕)/
const CONDITION_TAIL = /(?:的话|的时候|时候|之后|以后|之前|完了?|这块|方面|来说|来看)[，,\s]*$/

/** The last step of the same job: 做完发我看下. */
const HANDBACK = /^(?:你)?(?:都)?(?:改|做|弄|写|搞|整理|处理|完成|测|出)?(?:完|好)?了?(?:之后|以后)?(?:你)?(?:再|就|直接|先)*(?:发(?:给)?我|给我(?:看|过|一份|发|个链接|地址)|告诉我|跟我说|通知我|叫我|我来?看|让我看)/

const OPENS_ASK = /^(?:你|您)?(?:再|也|先|就)?(?:帮(?:我|忙)|麻烦|请|让|叫|能不能|可不可以|能否|要不要|是不是(?:应该|要|得|该|可以|需要)|把|顺便|给(?!我(?:看|发|一份))[^，,。]{1,12}(?:做|写|加|配|换|改|出|发|补))/
const OPENS_RULE = /^(?:以后|今后|往后(?!推|挪|放)|从(?:现在|今天|明天)|每次|每回|永远|一律|记住)/
/** 「封面也换一张」: another object of the same request. */
const OPENS_ALSO = /^[^，,。]{1,10}也[^，,。]{0,8}/
/** 「帮我改大一点」: names no object, so it is the fix for what was just said. */
const BARE_FIX = /^(?:你|您)?(?:再|也|先|就)?(?:能不能|可不可以|可以)?(?:你)?(?:帮(?:我|忙)|麻烦你?|请)?(?:再|也|给)?(?:改|换|调|弄|修|处理|优化|重做|看|查|搞|删|去掉|补|加(?:大|长|粗|快))/
const SEQUENCE_NEXT = /^(?:然后|再|接着|最后|之后)/

/** 「买牛奶」「把地拖了」: a short order with a verb and its object. The verb stands first, so 「我买了牛奶」 is not one. */
const ERRAND = /^(?:你|您)?(?:去|先|再|快|帮我|记得|顺手)*(?:买|取(?!决)|寄|洗|拖(?!了|延|累)|扫(?!兴)|擦|刷(?!新)|晾|熨|炖|倒(?!是|也|不|霉)|浇|喂(?![，,。！!\s]|$)|遛|缴|交(?!给你|流)|付|还(?=书|钱|款|车|卡|债|东西|充电宝)|借(?!口)|租|搬|扔|丢(?!人|了|脸)|关(?!心|于|键|系|注)|开(?=门|窗|灯|空调|车|发票|票|机|通)|订|点(?=外卖|餐|菜|杯|份|个)|叫(?=车|外卖|人|醒|个|辆)|煮|炒|烧|充|续|领(?!导)|签|盖(?!了)|打印|复印|扫描|打(?=电话|车|包|个|针|卡)|催|退(?=货|款|票|掉|房|订)|挂(?=号|失|上|个)|晒|叠|铺|修|剪|切|装(?!逼|作)|换|接(?=人|孩子|机|个|一)|送(?!你|我)|拿|贴|藏|锁|填)[^，,。！!？?了过着]{1,}(?:了|掉|好|完|一下|回来|上)?[吧呀啊哈，,。！!\s]*$/
/** 「把…」 is an order whatever the verb; 「把我累坏了」 is not. */
const HANDLE = /^(?:你|您)?(?:去|先|再|快|就)*把(?!我(?!的|们的|这|那|桌|家)|人|握|柄|戏|关)[^，,。！!？?]{2,}/

const COURTESY_WORDS = ['谢谢', '感谢', '多谢', '谢啦?', '辛苦', '好的', '好', '行', '嗯+', '哦', '噢', '哈+', 'ok', 'okay', '收到', '知道', '明白', '了解', '没事', '没问题', '不客气', '不急', '可以', '不错', '漂亮', '厉害', '牛', '棒', '赞', '完美', '优秀', '满意', '喜欢', '舒服', '加油', '早上好', '早安?', '晚安', '你好', '再见', '拜拜', '周末愉快', '对', '是的',
    '干得', '做得', '写得', '搞得', '弄得', '改得', '整体', '总体', '这[版个次]', '就这样', '先这样', '今天', '昨天', '大家', '你们?', '您', '各位', '都', '也', '还', '挺', '太', '真', '很', '非常', '特别', '超', '更', '多', '的', '了', '啦', '呀', '啊', '哦', '吧', '呢', '嘛', '哟', '一下']
const COURTESY = new RegExp(`^(?:${COURTESY_WORDS.join('|')})+$`, 'i')
/** Nothing but thanks, praise or 「好的」: no word in it could be work, so it never opens an item. */
export const isCourtesy = (text: string): boolean => {
    const bare = text.replace(/[\s\p{P}\p{S}]+/gu, '')
    return bare === '' || COURTESY.test(bare)
}

/** 「读者问寄一箱书要多少钱，写个页面讲清楚」: someone else's question. It tells why, it does not ask 小哈. */
const REPORTED = /^[^，,。]{0,12}(?:人|客户|客人|用户|读者|朋友|同事|老板|妈|爸|他|她|对方|们)[^，,。]{0,4}(?:问(?!题)|想知道|来问)/
/** 「谁还没回，催一下」: a bare verb has the question before it as its object. */
const ACTS_ON_IT = /^(?:你)?(?:去|再|就|帮我|都|挨个)*(?:催|跟进|盯|处理|提醒|回|补|改|修)(?:一?下|一?遍|掉|上)?[吧啊呀。，,！!\s]*$/

/* ----------------------------------------------------------------- clauses */

const CJK = /[㐀-鿿]/
const STRONG = /[。！？!?；;\n]/
const OPEN = '「『“（(《【'
const CLOSE = '」』”）)》】'
/** Subject markers inside a clause without punctuation: …改大一点另外封面也换掉. */
const MID_MARK = /(?<![做说答写弄搞改猜算问])对了(?![吗吧的就没，,。]|$)|另外(?![一两几的那]|$)|还有(?=就是|一?个事|一?件事|帮|把|个问题)|顺便|再就是|然后(?=你?再?(?:帮我|把|让|给))|第[二三四五]个?(?=就是|是(?!不是))/g

interface Clause { text: string; strong: boolean }

/** Cut at every possible place. Joined clauses equal the input. */
export function clauses(text: string): Clause[] {
    const guarded = new Set<number>()
    for (const m of text.matchAll(/https?:\/\/[^\s，。；！？]+/g)) for (let i = m.index; i < m.index + m[0].length; i++) guarded.add(i)
    const out: Clause[] = []
    let start = 0
    let depth = 0
    const push = (end: number, strong: boolean) => {
        if (end > start) out.push({ text: text.slice(start, end), strong })
        start = end
    }
    for (let i = 0; i < text.length; i++) {
        const c = text[i]!
        if (guarded.has(i)) continue
        if (OPEN.includes(c)) depth += 1
        else if (CLOSE.includes(c)) depth = Math.max(0, depth - 1)
        if (depth > 0 && c !== '\n') {
            // A bracket that never closes must not swallow the rest of the message.
            if (CLOSE.split('').some((x) => text.indexOf(x, i) >= 0)) continue
            depth = 0
        }
        const prev = text[i - 1] ?? ''
        const next = text[i + 1] ?? ''
        let strong = STRONG.test(c)
        let weak = c === '，' || (c === ',' && !(/\d/.test(prev) && /\d/.test(next)))
        if (c === '.' && /[A-Za-z㐀-鿿]/.test(prev) && (next === '' || /\s/.test(next))) strong = true
        if (/[ \t　]/.test(c) && CJK.test(prev) && CJK.test(text.slice(i).trimStart()[0] ?? '')) weak = true
        if (!strong && !weak) continue
        let end = i + 1
        while (end < text.length && /[\s，,。！？!?；;…”」』）)]/.test(text[end]!)) {
            if (STRONG.test(text[end]!)) strong = true
            end += 1
        }
        push(end, strong)
        i = end - 1
    }
    push(text.length, true)
    return out.flatMap(cutAtMarks)
}

function cutAtMarks(c: Clause): Clause[] {
    const out: Clause[] = []
    let from = 0
    for (const m of c.text.matchAll(MID_MARK)) {
        if (m.index - from < 6) continue
        out.push({ text: c.text.slice(from, m.index), strong: false })
        from = m.index
    }
    out.push({ text: c.text.slice(from), strong: c.strong })
    return out
}

/* ---------------------------------------------------------------- segments */

const isRule = (t: string) => (RULE_TIME.test(t) && RULE_MUST.test(t)) || (RULE_EACH.test(t) && !ONCE.test(t))
/** 「另外让设计师…」: the marker must not hide the request. */
const asks = (t: string) => ASK.test(t) || ASK.test(core(t))
const isAsk = (t: string) => asks(t) || (VERB.test(t) && !NARRATIVE.test(core(t)))
const isErrand = (t: string) => { const c = core(t); return (ERRAND.test(c) || HANDLE.test(c)) && !NARRATIVE.test(c) }
const isAck = (t: string) => PRAISE.test(core(t)) && !ASK.test(t) && !VERB.test(t.replace(/做得|做的|改得|改的|写得|写的|搞得|弄得|设计得/g, '')) && !PROBLEM.test(t) && !isErrand(t)

/** 「动笔前先问我要哪种风格」, 「有不清楚的先问我」, 「给我三个选项」, 「等我选了再写」: how the work before it is to be done. It is no question to 小哈. */
const ASK_ME = /^[^，,。？?！!]{0,12}(?:先|再|都|来|要|就)?问(?:一下|一声|下|问)?我(?!们|的)|^(?:先)?(?:给|列)(?:我)?[^，,。]{0,3}(?:几|两|三|四|五|\d|多)(?:个|种|套|版)(?:选项|方案|选择|方向|备选)|^(?:先)?等我(?:选|定|确认|看|点头|同意|回)/

/** 「让他查一下：名下有哪些事，各到哪一步」: what stands behind the colon is what he is to find out. */
const FIND_OUT = /(?:查|看|问|说|讲|答|列|报|汇报|告诉我|整理|弄清楚?|搞清楚?)(?:一下|下|清楚)?\s*[：:]/

/** Says something that can stand alone. */
function complete(text: string): boolean {
    const last = text.split(/[，,]/).filter((x) => contentLength(x) > 0).at(-1) ?? text
    const c = core(last)
    if (CONDITION_HEAD.test(c) || CONDITION_TAIL.test(c)) return false
    return isRule(text) || isAsk(text) || PROBLEM.test(text) || PROGRESS.test(text) || isAck(text) || /[？?]\s*$/.test(text)
}

const NEAR = 160

/** Does this clause start another thing than the text before it? */
function boundary(whole: string, strong: boolean, next: Clause): boolean {
    // Only the near past decides, and a message of 20,000 characters stays linear.
    const before = whole.slice(-NEAR)
    const bare = stripFiller(next.text)
    const body = core(next.text)
    if (contentLength(next.text) < 2 || contentLength(before) < 2) return false
    if (ASK_ME.test(body) && isAsk(before)) return false
    if (!strong && POINTS_BACK.test(body) && NO_REPLY.test(body)) return false
    if (/^[\s嗯呃，,]*并(?!不|非|没|排|列)/.test(next.text)) return false // 「写一首诗，并做成一份报告」
    const lastClause = before.split(/[，,。！？!?；;\n]/).filter((x) => contentLength(x) > 0).at(-1) ?? before
    const waits = CONDITION_HEAD.test(core(lastClause)) || (CONDITION_TAIL.test(lastClause) && !isAsk(before))
    // Voice input puts full stops in the middle of a sentence: 「第二个就是。呃，标题太长」.
    if (strong) return !waits && (contentLength(before) >= 4 || isAck(before) || complete(before)) && !/(?:就是|因为|但是|所以|比如|是|和|跟|把|的)[。\s，,]*$/.test(lastClause)
    if (waits) return false
    if (new RegExp(`${FIND_OUT.source}[^。！？!?\\n]*$`).test(before)) return false
    // Another kind of sentence is another thing: work, then a rule, then a question.
    const own = contentLength(body) >= 4
    const actsAlone = asks(next.text) || PROBLEM.test(next.text) || VERB.test(next.text.replace(COMPARATIVE, ''))
    const nextAsks = !asks(next.text) && !ASKS_WHY.test(body) && classify(next.text).kind === 'question'
    const nextRules = isRule(next.text)
    const beforeRules = isRule(before)
    if (own && nextRules && !beforeRules && contentLength(before) >= 4) return true
    if (own && beforeRules && !nextRules && !/^(?:不要|别|要|必须|都|也|不能|能|只|先|如果|除非|除了)/.test(body) && (nextAsks || actsAlone)) return true
    if (own && nextAsks && complete(before) && !/(?:看|查|问|确认|告诉我|说说?)(?:一下|下)?[，,\s]*$/.test(before)) return true
    if (own && !nextRules && actsAlone) {
        const k = classify(before)
        if (k.kind === 'question' && k.sure) return !REPORTED.test(core(before)) && !ACTS_ON_IT.test(body)
    }
    if (isRule(before) && !isRule(next.text) && (ONCE.test(next.text) || (VERB.test(next.text) && /^(?:已经|现在|之前|那|这)/.test(body)))) return true
    if (/(?:^|[，,。\s])[^，,。]{0,8}先(?!不)/.test(before) && SEQUENCE_NEXT.test(next.text.replace(/^[\s嗯呃，,]+/, '')) && !TOPIC_SWITCH.test(bare)) return false
    if (HANDBACK.test(body)) return false
    const switches = TOPIC_SWITCH.test(bare)
    // 「…不对，然后 X 那个再出三条」: 然后 with an object of its own starts another thing.
    if (/^[\s嗯呃啊，,]*(?:那个)?(?:然后|再就是|再有)/.test(next.text) && contentLength(before) >= 6 && contentLength(body) >= 6 && (isAsk(next.text) || PROBLEM.test(next.text) || isRule(next.text)) && !BARE_FIX.test(body)) return true
    if (switches && !/^还有/.test(bare)) return contentLength(before) >= 4
    if (switches && contentLength(before) >= 8 && (isAsk(next.text) || PROBLEM.test(next.text))) return true
    if (!complete(before)) return false
    if (switches) return true
    if (OPENS_RULE.test(body) && isRule(next.text)) return true
    if (isRule(before) && !isRule(next.text) && OPENS_ASK.test(body)) return true
    if (isAck(before) !== isAck(next.text)) return true
    if (/[^，,]*(?:不要|别)(?!再)/.test(body.slice(0, 3))) return false
    if (BARE_FIX.test(body) && !isAsk(before)) return false
    // Its own object and its own verb: one more request. route.ts joins what goes to the same employee.
    if (isAsk(before) && isAsk(next.text) && contentLength(body) >= 5) return true
    return OPENS_ASK.test(body) || (OPENS_ALSO.test(body) && isAsk(body))
}

/** Places inside a segment where a comma could be a cut, for a caller that knows more than words (route.ts). */
export const clauseTexts = (segment: string): string[] => clauses(segment).map((c) => c.text)

/** The message as sentences, one thing each. `segments.join('') === text`. */
export function splitSegments(text: string): string[] {
    const out: string[] = []
    let current = ''
    let strong = false
    let lead = '' // fillers after a full stop belong to the sentence that follows: 「…。然后呃，四二是什么」
    for (const c of clauses(text)) {
        if (contentLength(c.text) === 0) {
            if (strong) lead += c.text
            else { current += c.text; strong ||= c.strong }
            continue
        }
        if (current && boundary(current, strong, c)) {
            out.push(current)
            current = ''
        }
        current += lead + c.text
        lead = ''
        strong = c.strong
    }
    current += lead
    if (current) {
        // A tail with nothing in it (哈哈, 。) stays with the sentence before it.
        if (out.length && contentLength(current) < 2 && !isAck(current)) out[out.length - 1] += current
        else out.push(current)
    }
    return out.length ? out : [text]
}

/* ---------------------------------------------------------------- classify */

export interface Classified { kind: SegmentKind; sure: boolean }

export function classify(segment: string): Classified {
    const t = segment.length > 2 * NEAR ? `${segment.slice(0, NEAR)}，${segment.slice(-NEAR)}` : segment
    const c = core(t)
    const ask = asks(t)
    // 「如果用户问能不能退款，话术要统一一下」: the question word sits in a side clause, the last clause asks for work.
    const last = t.split(/[，,。；;]/).filter((x) => contentLength(x) >= 3 && !HANDBACK.test(core(x))).at(-1) ?? t
    const wh = (WH.test(t) && !(last !== t && VERB.test(last) && !WH.test(last))) || /(?:吗|呢|没有?)[？?。，,\s]*$|[？?]\s*$/.test(t)
    if (isRule(t)) return { kind: 'rule', sure: !ONCE.test(t) }
    if (ASK_ME.test(c)) return { kind: 'do', sure: true }
    if (new RegExp(`^[^，,。？?]{0,16}${FIND_OUT.source}`).test(c)) return { kind: 'do', sure: true }
    if (PROGRESS.test(t) && !MAKES_DOC.test(t)) return { kind: 'question', sure: true }
    if (NO_REPLY.test(t) && !ask) return { kind: 'question', sure: true }
    // 「你觉得要不要…」 asks for an opinion first.
    if (/你(?:觉得|认为|看(?=要不要|是不是|行不行))[^，,。]*(?:要不要|是不是|有没有|能不能|该不该|好不好|行不行|怎么|哪|吗|呢|[？?])/.test(t) && !/帮我|把/.test(t)) return { kind: 'question', sure: false }
    if (isAck(t)) return { kind: 'ack', sure: contentLength(t) <= 16 }
    if (ask) return { kind: 'do', sure: true }
    if (MAKES_SOME.test(t) && !/(?:吗|呢|没有?)[？?。，,\s]*$|[？?]\s*$/.test(t)) return { kind: 'do', sure: true }
    // 「今天有几件事卡住了」 asks for a number.
    if (/^(?:现在|今天|目前|一共|总共|还)*有几[个件条位]/.test(c) && contentLength(t) <= 14) return { kind: 'question', sure: true }
    // 「怎么还在」, 「怎么又跳了」: a complaint, not a question.
    if (/怎么(?:还|又|老)/.test(t)) return { kind: 'do', sure: true }
    if (/(?:看|查)(?:一下|下|看)(?:是不是|为什么|为啥|怎么|有没有|哪)/.test(t)) return { kind: 'do', sure: true }
    // 查一下为什么…, 看看有没有… is work, not a question.
    if (/(?:^|[，,。])(?:你)?(?:再|也|先)?(?:去)?(?:查|看(?:一下|下|看)|检查|对比|比较(?!好)|分析|研究|找(?!不)|测(?!试员)|试|统计|列|整理|确认|核对)/.test(c)) return { kind: 'do', sure: true }
    if (/^(?:为什么|为啥|怎么|多少|什么时候|谁|哪)|是什么|什么意思|(?:多少|(?:^|[^那这好们])几[个点条天次])/.test(c) && !VERB.test(c.replace(/做到|怎么做/g, ''))) return { kind: 'question', sure: true }
    if (NARRATIVE.test(c) && !PROBLEM.test(t)) return { kind: 'context', sure: false }
    if (wh) {
        // 「…改一下好吗」 asks for work; 「…是不是改了」 asks for a fact.
        const politeTail = /(?:好吗|行吗|可以吗|好不好|行不行|可以不)[？?。\s]*$/.test(t)
        if (politeTail && VERB.test(t)) return { kind: 'do', sure: true }
        return { kind: 'question', sure: !VERB.test(t) && !PROBLEM.test(t) }
    }
    if (RULE_SOFT.test(t) && !ONCE.test(t)) return { kind: 'rule', sure: false }
    if (VERB.test(t) || isErrand(t)) return { kind: 'do', sure: true }
    if (PROBLEM.test(t)) return { kind: 'do', sure: true }
    if (PRAISE.test(t)) return { kind: 'ack', sure: false }
    return { kind: 'context', sure: false }
}

export const classifyAll = (segments: readonly string[]): Classified[] => {
    const out = segments.map(classify)
    out.forEach((k, i) => {
        // 「标题改短，还有封面」: a bare noun after work is one more point of that work.
        if (k.kind === 'context' && i > 0 && out[i - 1]!.kind === 'do' && contentLength(segments[i]!) <= 10 && /^(?:还有|以及|包括|也)/.test(stripFiller(segments[i]!))) out[i] = { kind: 'do', sure: true }
    })
    return out
}
