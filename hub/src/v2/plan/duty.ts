/**
 * What an employee answers for, read from the duty text of SOUL.md. Real duty texts are long, nested, sometimes
 * empty: 「我负责…」, 「X 的设计师。我管两件事」, a list of products. One shared common word is never enough.
 */
import { stripFiller } from './text'

/** The duty part of SOUL.md: 我是谁 and 我的职责 with their nested lines. Not the tone, limits or standards. */
export function dutyText(soul: string): string {
    const out: string[] = []
    let inside = false
    for (const line of soul.split('\n')) {
        if (/^\s*-?\s*(?:我是谁|我的职责)[:：]/.test(line)) {
            inside = true
            out.push(line.replace(/^\s*-?\s*(?:我是谁|我的职责)[:：]\s*/, ''))
        } else if (inside && /^\s+\S/.test(line)) out.push(line.replace(/^\s*(?:[-*]|\d+[.、])\s*/, ''))
        else if (line.trim()) inside = false
    }
    return out.join('\n')
        .replace(/[（(][^（）()]*我猜[^（）()]*[）)]/g, '')
        .replace(/我服务的人是[^\n]*/g, '')
        .replace(/`[^`]*`/g, ' ')
        .trim()
}

/** Words many duties have. Alone they point to nobody, and 「产品归它」 tells the user nothing. */
const GENERIC = /^(?:产品|工程|设计|运营|内容|质量|开发|上线|网站|网页|页面|数据|功能|测试|机制|系统|用户|工具|模型|方案|发布|标题|文案|交互|推荐|引用|审美|客户|回答|评价|执行|打包|沉淀|进展|决定|搜索|市场|创意|视频|图片|账号|接入|规划|管理|建设|运维|迭代|画面|需求|客服)$/

/** Latin words that are roles or common nouns, not products. */
const COMMON_LATIN = new Set(['mkt', 'owner', 'agent', 'cli', 'hub', 'app', 'ai', 'seo', 'geo', 'prd', 'ui', 'ux', 'web', 'api', 'design', 'system', 'note', 'image', 'video', 'creative', 'radar', 'blog', 'trend', 'book', 'cake', 'club', 'menu', 'order', 'oven', 'planner', 'the', 'and', 'com', 'manager', 'history', 'explore', 'avatar'])
/** The product this program is. Who builds it is read from the duties; no employee is named here. */
const OWN_PRODUCT = ['matemind']

const latin = (text: string) => (text.match(/[A-Za-z][A-Za-z0-9]+/g) ?? []).filter((w) => !/^v\d+$/i.test(w))
const flat = (text: string) => text.toLowerCase().replace(/\s+/g, '')

/** One platform, several names. The user says 抖音, the duty says TikTok; both read as the last name here. */
const PLATFORMS: readonly [RegExp, string][] = [
    [/抖音|tik ?tok/i, 'tiktok'], [/推特|twitter|(?<![a-z0-9])x(?![a-z0-9])/i, 'twitter'], [/油管|you ?tube/i, 'youtube'], [/照片墙|instagram|(?<![a-z])ins(?![a-z])/i, 'instagram'],
    [/脸书|facebook/i, 'facebook'], [/谷歌|google/i, 'google'], [/必应|bing/i, 'bing'], [/红迪|reddit/i, 'reddit'], [/领英|linkedin/i, 'linkedin'],
]
const platforms = (text: string): Set<string> => new Set(PLATFORMS.filter(([re]) => re.test(text)).map(([, name]) => name))

/** Places. A duty writes 「先美、英、澳」 and 「外国人」, the user says 「澳洲的读者」. */
const PLACES: readonly [RegExp, string][] = [
    [/美国|老美|北美|(?<=[、，,（(先重点和])美(?=[、，,）)和])/, 'us'], [/英国|(?<=[、，,（(和])英(?=[、，,）)和])/, 'uk'], [/澳洲|澳大利亚|(?<=[、，,（(和])澳(?=[、，,）)和])/, 'au'],
    [/日本|东京|大阪/, 'jp'], [/韩国|首尔/, 'kr'], [/欧洲|德国|法国/, 'eu'], [/东南亚|新加坡|泰国|越南/, 'sea'], [/上海/, 'shanghai'], [/北京/, 'beijing'], [/深圳|广州/, 'gd'], [/香港/, 'hk'],
]
const ABROAD = /海外|出海|国外|境外|外国|老外/
const places = (text: string): Set<string> => {
    const out = new Set(PLACES.filter(([re]) => re.test(text)).map(([, name]) => name))
    if (ABROAD.test(text) || ['us', 'uk', 'au', 'jp', 'kr', 'eu', 'sea'].some((x) => out.has(x))) out.add('abroad')
    return out
}

/* ----------------------------------------------------------------- concepts */

const SITE = /页面?|按钮|表格|官网|网站|打不开|加载|表单|登录|注册|手机上|接口|报错|bug|导航|下拉|弹窗|链接|页脚|验证码/gi

interface Concept { label: string; said: RegExp; duty: RegExp; weight: number }

/** Kinds of work, as users say them and as duties say them. `label` is written by hand, so a reason always reads well. */
const CONCEPTS: readonly Concept[] = [
    { label: '设计', said: /设计|样式|配色|颜色|圆角|间距|排版|字体|视觉|图标|动效|布局|画风|logo|反白|规范|一整?套|统一/gi, duty: /设计经理|设计师|设计体系|设计系统|品牌视觉/, weight: 2 },
    { label: '搜索收录', said: /收录|排名|排(?:到|在|第)|谷歌|google|bing|必应|百度|站点地图|sitemap|搜不到|搜得到|seo|geo|关键词|搜索引擎|外链|AI ?(?:的)?回答/gi, duty: /SEO|搜索引擎/i, weight: 2.6 },
    { label: '账号内容', said: /账号|[那这哪几]个?号(?![称码召外令])|起号|涨粉|粉丝|脚本|口播|选题|播放量|短视频|视频号|小红书|抖音|发什么|封面|字幕|背景音乐|剪辑|视频开头|完播率/g, duty: /起号|社媒|账号运营|短视频/, weight: 2.6 },
    { label: '营销推广', said: /营销|推广|投放|投(?=点|一|些|广告|内容|流)|获客|询盘|竞品|竞争对手|同行|降价|市场|增长|广告|渠道/g, duty: /市场(?=经理|负责|$)|增长情报|(?:营销|推广|获客|询盘)(?=$|[^㐀-鿿]|[的和与及])/m, weight: 2.4 },
    { label: '文章', said: /文章|博客|写稿|审稿|长文|一篇|公众号/g, duty: /文章|博客|写稿/, weight: 2.6 },
    { label: '文案', said: /文案|措辞|润色|写得/g, duty: /文案/, weight: 2.5 },
    { label: '画面', said: /画面|片子|成片|(?:动|看|画|演)[得着]?[^，,。]{0,3}假|配图|镜头|素材|出图|分镜|插画|海报/g, duty: /画面|内容视觉|配图|海报/, weight: 2.5 },
    { label: '会议和待办记录', said: /纪要|开会|会上|(?:刚才|刚刚|刚开|今天|昨天|上午|下午|早上)(?:的|完)?那?[个场次]?会(?![员计话不])|会议记录|会议|待办|记一下|记下来|日报|整理成一份|收成一份|记录下来/g, duty: /秘书|纪要|待办/, weight: 2.6 },
    { label: '数据分析', said: /报表|指标|转化|留存|漏斗|日活|口径|数据/g, duty: /数据分析师|数据报表|报表/, weight: 2.6 },
    { label: '用户反馈', said: /投诉|退款|用户反馈|客服|差评|工单/g, duty: /客服|投诉|退款|用户反馈/, weight: 2.6 },
    { label: '商务', said: /合同|报价|合作方|付款|对方/g, duty: /商务|合同|报价/, weight: 2.5 },
    { label: '社区', said: /社区|社群|discord|群里|群友|达人|私信|评论区|粉丝群|微信群|去回/gi, duty: /社区|社群|(?:的|用户|社区)运营(?=$|[^㐀-鿿])/m, weight: 2.6 },
    { label: '热点', said: /热点|热门|爆款|爆火|走红|热搜|榜单|涨得(?:快|猛)|流行|趋势|梗(?!概)|(?:在|很|最|正|特别|挺|什么[^，,。]{0,6})火(?!车|锅|了一跳|气|大)/g, duty: /热点|爆款|趋势/, weight: 2.6 },
    { label: '书籍', said: /绘本|童书|旧书|新书|书单|书目|读者|作者|订书|买书|[本套箱]书/g, duty: /书店|书评|读者|读[^，,。]{0,3}书/, weight: 2.6 },
    // Two people on one product: the one who builds it gets its pages, the one who sells it does not. Never enough alone.
    { label: '', said: SITE, duty: /官网|网页|黄页|产品页面|工程|开发|建设|工具/, weight: 1.2 },
]
/** Where it is posted says little about whose work it is: 「抖音上什么甜点火」 asks for trends. */
const PLATFORM_ONLY = /^(?:抖音|小红书|视频号)$/
/** 「写一篇博客讲讲数字员工」: what is to be made decides, not what it is about. */
const MAKES = /(?:写|出|做|发|拍|画)[^，,。]{0,8}(?:博客|文章|帖子|脚本|选题|海报|配图|长文|报价|合同)/

/** Screens and parts of this program, as users name them. */
const OWN_SCREENS = /收件箱|记忆|事项|员工(?:页|列表|那一?页|详情|的头像)|数字员工|展厅|定时|运行情况|分身|会话|对话页|工作线|小哈|交班|归档|拆分工作|开工|matemind/gi
const WIDGETS = /首页|字号|字(?:太|有点)[大小]|按钮|弹窗|导航|输入框|搜索框|下拉|侧栏|底栏|(?:底部|左边|右边|上面|下面)那?个?栏|图标|深色|左右(?:能|可以)?滑|往上翻|语音转文字|手机上|卡片|浮层|全屏|新开窗口|目录/g
const OTHER_SITE = /官网|落地页|设计站|博客|网站|公众号|商品|广告/

/* ------------------------------------------------------------------- duties */

interface Topic { text: string; key: string; aside: boolean }
export interface Duty {
    text: string
    topics: Topic[]
    /** Products this employee is about: from the name and the first sentence of the duty. */
    products: Map<string, string>
    /** Other Latin names in the duty: products of others, platforms. */
    mentions: Set<string>
    concepts: Concept[]
    /** 「X 是旧书交换、手工课的平台」: the words for what the product is. Users say these and not its name. */
    trade: string
    platforms: Set<string>
    places: Set<string>
    /** How directly this employee builds the program itself; 0 = not at all. */
    ownProduct: number
    /** Words the user says for this work, and (weaker) words of things the user moved here. */
    said: string[]
    moved: string[]
    /** Words the duty keeps coming back to (热点 three times): what it is really about. */
    refrain: Set<string>
}

const LEAD = /^(?:[\s\d.、·\-*]+|我是|我负责|我管理?|我推进|我保障|我把|我从|负责|管理?(?=[^理])|推进|维护|保障|从|的|以及|它?背后的|内部的?|所有的?|整个|这块的?|专门|主要|做)/
const TAIL = /(?:的?负责人|本身的?迭代|这一页|之类|等等?|归我管|我)$/

function trimTopic(raw: string): string {
    let out = raw.trim()
    for (;;) {
        const next = out.replace(LEAD, '').replace(TAIL, '').trim()
        if (next === out) return out
        out = next
    }
}

export function readDuty(name: string, role: string | null, domains: readonly string[] = [], areas?: { words: readonly string[]; moved: readonly string[] }): Duty {
    // 「Robin 的检索助理」: a person, not a product.
    const text = (role ?? '').replace(/^[A-Za-z]\w*\s*的(?=[^。，,]{1,8}(?:总监|经理|助理|秘书|负责人|员))/, '')
    const topics: Topic[] = []
    const put = (raw: string, aside: boolean) => {
        for (const piece of raw.split(/的(?=[㐀-鿿A-Za-z ]{2,})/)) {
            const t = trimTopic(piece)
            const key = flat(t)
            if (key.length < 2 || key.length > 16 || topics.some((x) => x.key === key)) continue
            topics.push({ text: t, key, aside })
        }
    }
    for (const sentence of text.split(/[。；;\n]/)) {
        for (const m of sentence.matchAll(/[（(]([^（）()]*)[）)]/g)) for (const p of m[1]!.split(/[、，,]/)) put(p, true)
        for (const p of sentence.replace(/[（(][^（）()]*[）)]/g, '，').split(/[、，,：:「」]|以及|包括|[和与及](?=[㐀-鿿A-Za-z ]{2,})/)) put(p, false)
    }
    for (const d of domains) put(d, false)

    const products = new Map<string, string>()
    // A name of common words only (Menu Radar) is a product as a whole.
    const own = name.replace(/\b(?:MKT|Owner|Manager)\b/gi, '').replace(/[^\w\s]/g, '').trim()
    if (/^[A-Za-z]/.test(own)) {
        const words = latin(own)
        const rare = words.filter((w) => !COMMON_LATIN.has(w.toLowerCase()))
        for (const w of rare) products.set(w.toLowerCase(), w)
        if (!rare.length && words.length > 1) products.set(flat(own), own)
    }
    const first = text.split(/[。；;：:\n]/)[0] ?? ''
    for (const w of latin(first)) if (!COMMON_LATIN.has(w.toLowerCase())) products.set(w.toLowerCase(), w)
    // 「云朵 Cloudy 的产品负责人」: the product has two names.
    const twin = /^(?!我|负责|推进|是)([㐀-鿿]{2,4})\s+[A-Z][A-Za-z]+\s*的/.exec(first)
    if (twin) products.set(twin[1]!, twin[1]!)
    const mentions = new Set(latin(text).map((w) => w.toLowerCase()).filter((w) => !COMMON_LATIN.has(w) && !products.has(w)))

    // An aside (「产品（交互、文案）」) says what the product work includes, not what the employee is for.
    // Domains are counted from memories and lines: what came by, not what the employee is for.
    const all = `${name}\n${text.replace(/[（(][^（）()]*[）)]/g, '')}`
    const ownProduct = OWN_PRODUCT.some((p) => products.has(p)) ? 2 : OWN_PRODUCT.some((p) => mentions.has(p)) ? 1 : 0
    const counts = new Map<string, number>()
    for (const run of text.match(/[㐀-鿿]+/g) ?? []) for (let i = 0; i < run.length - 1; i++) counts.set(run.slice(i, i + 2), (counts.get(run.slice(i, i + 2)) ?? 0) + 1)
    const refrain = new Set([...counts].filter(([w, n]) => n >= 2 && !GENERIC.test(w) && !/[的了我你他它这那怎么不能被把在和到是有做管件事一以及也会里我们么找出上线]/.test(w)).map(([w]) => w))
    // Only the sentence that says what it is: other sentences of a duty tell how the employee works.
    const trade = [...text.matchAll(/(?:[A-Za-z][\w]*|[㐀-鿿]{2,4})\s?是(?:一[款个家种])?([^。；;：:\n]{2,40}?)的?\s?(?:平台|App|应用|网站|软件|小程序|商城|社区|服务)(?![㐀-鿿])/gi)].map((m) => m[1]!).join('，')
    return { text, trade, platforms: platforms(text), places: places(text), topics, products, refrain, mentions, said: (areas?.words ?? []).filter((w) => !GENERIC.test(w)), moved: [...(areas?.moved ?? [])], concepts: CONCEPTS.filter((c) => c.duty.test(all)), ownProduct }
}

/* ----------------------------------------------------------------- evidence */

/** A word of the user alone is enough to give it to somebody (LIMITS.minScore); a word of one moved thing is not, two are. */
const SAID = 2.5, MOVED = 1.7
export const REPORT_LINK = /https?:\/\/[^\s/]+\/share\/r\/[A-Za-z0-9_-]+[^\s\u3000-\u9fff\uff00-\uffef]*/g

export interface Evidence {
    score: number
    /** Clean nouns for 「…归它」, best first. */
    nouns: string[]
    /** Only parts any page has (按钮, 弹窗): the sentence before says which page. */
    widgetsOnly: boolean
    product: boolean
    /** A screen or a part of this program is said, and this employee builds it. */
    own: boolean
}

/** A whole noun the user can read: 「搜索引擎」, 「配方市场」. Anything cut out of a sentence is not. */
export function cleanNoun(text: string): boolean {
    const t = text.trim()
    if (GENERIC.test(t)) return false
    if (!/^(?:[A-Za-z][A-Za-z0-9 &.-]{1,20}|[㐀-鿿]{2,8}|[A-Za-z][A-Za-z0-9]{1,14} ?[㐀-鿿]{2,6})$/.test(t)) return false
    if (/[的了在把被让从你我他她它这那怎谁吗呢吧]|能不能|可以|没有|多少|什么|之前|以后/.test(t)) return false
    return !/^(?:维护|收集|沉淀|写成|找|让|管|复刻|并|用于?|只|看|拿|按|督促|评价|放|给|跟|支持|归|没|全|每|各|不|要|先|再|能|会|来|去|花|散|收|做|想|定)|(?:是|有|到|给|成|里|上|中|出来|不|找出)$/.test(t)
}

const longestRun = (a: string, b: string): number => {
    let best = 0
    for (let i = 0; i < a.length; i++) while (i + best + 1 <= a.length && b.includes(a.slice(i, i + best + 1))) best += 1
    return best
}
const hits = (text: string, re: RegExp) => new Set((text.match(re) ?? []).map((x) => x.toLowerCase()))
export const spaced = (noun: string) => (/[A-Za-z0-9]$/.test(noun) ? `${noun} ` : noun)

/** A word as a user says it: Latin words whole, with or without the blank between them. */
export function saysWord(text: string, word: string): boolean {
    const said = text.toLowerCase(), w = word.toLowerCase()
    return /^[a-z]/.test(w) ? new RegExp(`(?<![a-z])${w.replace(/[^\p{L}\p{N}\s]/gu, '\\$&').replace(/\s+/g, '\\s*')}(?![a-z])`).test(said) : said.includes(w)
}

/** All duties together: how rare a word is, and who builds the program itself. */
export class Duties {
    private readonly all: Duty[]
    private readonly productDf = new Map<string, number>()
    private readonly owner: Duty | null
    /** Nobody builds this program here: pages and buttons go to who builds the site. */
    private readonly siteBuilder: Duty | null

    constructor(all: Duty[]) {
        this.all = all
        for (const d of all) for (const p of d.products.keys()) this.productDf.set(p, (this.productDf.get(p) ?? 0) + 1)
        // Whose duty is about it; a mere mention in a long list counts only when nobody's is.
        const best = Math.max(0, ...all.map((d) => d.ownProduct))
        const owners = all.filter((d) => best > 0 && d.ownProduct === best)
        this.siteBuilder = all.find((d) => !d.products.size && /官网|网站/.test(d.text) && /开发|工程师|前端|改版/.test(d.text)) ?? null
        this.owner = owners.sort((a, b) => a.products.size + a.mentions.size - b.products.size - b.mentions.size)[0] ?? null
    }

    /** A product someone else answers for is named, so words like 按钮 are about that one. */
    private says(text: string, d: Duty): string[] {
        const said = flat(text)
        // 「design.example.com」 is a site of its own, not the product 「example」.
        return [...d.products.keys()].filter((p) => (/^[a-z]/.test(p) ? new RegExp(`(?<![a-z])(?<!(?<!(?:www|app|api|admin))\\.)${p}(?![a-z])`).test(said) : said.includes(p)))
    }

    /** A word for what one product is (换书, 手工), that no other duty has. */
    private tradeWord(said: string, d: Duty): string | null {
        for (const run of d.trade.match(/[㐀-鿿]+/g) ?? []) for (let i = 0; i < run.length - 1; i++) {
            const w = run.slice(i, i + 2)
            if (said.includes(w) && !GENERIC.test(w) && !/[的了我你他它和与是有做管一以及也会里们么]/.test(w) && !this.all.some((x) => x !== d && x.text.includes(w))) return w
        }
        return null
    }

    /** Words the user says for the work of d. Another who has the same word halves it: then the rest of the sentence decides. */
    private userWords(text: string, d: Duty): { noun: string; w: number }[] {
        // A long word (「design.example.com」) is meant when it is said; a short one may only stand by.
        const of = (list: (x: Duty) => string[], w: number) => list(d).filter((x) => saysWord(text, x)).map((noun) => ({ noun, w: (w + Math.min(1.5, Math.max(0, noun.length - 6) * 0.15)) / Math.sqrt(this.all.filter((x) => list(x).some((y) => y.toLowerCase() === noun.toLowerCase())).length) }))
        return [...of((x) => x.said, SAID), ...of((x) => x.moved, MOVED)]
    }

    /** @param before the sentence before: 「Pinecone 官网…，另外英国那边的投放文案也出一版」 is still about Pinecone. */
    evidence(words: string, d: Duty, before = ''): Evidence {
        // The address of a report says where it stands, not whose work it is.
        const text = words.replace(REPORT_LINK, ' ')
        const said = flat(stripFiller(text))
        const nouns: { noun: string; w: number }[] = []
        let score = 0
        const mine = this.says(text, d)
        const elsewhereNamed = this.all.some((x) => x !== d && this.says(text, x).length > 0)
        const trade = !mine.length && !elsewhereNamed ? this.tradeWord(said, d) : null
        const near = mine.length > 0 || trade !== null || (before !== '' && this.says(before.replace(REPORT_LINK, ' '), d).length > 0 && !elsewhereNamed)
        for (const p of mine) {
            const w = 4 / Math.sqrt(this.productDf.get(p) ?? 1)
            score = Math.max(score, w)
            nouns.push({ noun: d.products.get(p)!, w: w + 0.1 })
        }
        if (trade) {
            score = Math.max(score, 2.6)
            nouns.push({ noun: [...d.products.values()][0] ?? trade, w: 3 })
        }
        // Where: a platform or a place that the duty names. It supports, it does not decide alone.
        const channels = platforms(text)
        const latinSaid = new Set(latin(text).map((w) => w.toLowerCase()))
        for (const c of channels) if (d.platforms.has(c) && !latinSaid.has(c)) score += 1 / Math.sqrt(this.all.filter((x) => x.platforms.has(c)).length)
        const where = [...places(text)].filter((x) => d.places.has(x))
        if (where.length) score += Math.min(1.5, 0.8 * where.length)
        for (const m of d.mentions) if (new RegExp(`(?<![a-z])${m}(?![a-z])`).test(said)) score += 1 / Math.sqrt(this.all.filter((x) => x.mentions.has(m) || x.products.has(m)).length)

        // Topics: a whole one counts, a fragment of one (搜索 of 搜索引擎) hardly.
        const found: number[] = []
        for (const t of d.topics) {
            if (d.products.has(t.key) || d.mentions.has(t.key)) continue
            const whole = said.includes(t.key)
            const run = whole ? t.key.length : longestRun(t.key.replace(/[a-z0-9]+/g, ' '), said)
            let w = whole ? (GENERIC.test(t.text) ? 0.5 : t.key.length >= 3 ? 3 : 2.5) : run >= 4 ? 2 : run === 3 ? 1.4 : run === 2 ? 0.3 : 0
            if (!w) continue
            // 「产品（PRD、交互、文案）」 is about that product only.
            if (t.aside && d.products.size && !near) w *= 0.3
            w /= Math.sqrt(this.all.filter((x) => x.topics.some((y) => y.key === t.key)).length)
            found.push(w)
            if (whole && cleanNoun(t.text)) nouns.push({ noun: t.text, w })
        }
        for (const { noun, w } of this.userWords(text, d)) {
            found.push(w)
            if (w >= SAID && cleanNoun(noun)) nouns.push({ noun, w })
        }
        found.sort((a, b) => b - a).slice(0, 3).forEach((w, i) => { score += w / 2 ** i })

        const kept = [...d.refrain].filter((w) => said.includes(w))
        for (const w of kept) score += 1.2 / Math.sqrt(this.all.filter((x) => x.refrain.has(w)).length)

        const makes = MAKES.test(text)
        const maker = d.concepts.some((c) => c.weight > 2 && c.label !== '设计' && hits(text, c.said).size > 0)
        if (makes && !maker && !mine.length) score *= 0.4
        for (const c of d.concepts) {
            const n = hits(text, c.said).size
            if (!n) continue
            const plainDesign = c.label === '设计' && !/设计|视觉|配色|风格|海报|logo|规范|一整?套/i.test(text) // 图标, 间距: any page has them
            let w = plainDesign ? 1.4 : (c.said === SITE && !this.owner && d === this.siteBuilder ? 2.6 : c.weight) + 0.4 * Math.min(2, n - 1) + (makes && c.weight > 2 && c.label !== '设计' ? 1.2 : 0)
            if (c.label === '账号内容' && [...hits(text, c.said)].every((x) => PLATFORM_ONLY.test(x))) w = Math.min(w, 1.8)
            // 「负责 X 的营销」 is about it; 「营销黄页」 only touches it.
            if (d.topics.some((t) => c.duty.exec(t.key)?.[0] === t.key)) w += 0.8
            // Someone bound to one product does this kind of work for that product.
            // The only one who does it at all gets it anyway.
            if (d.products.size && !near && this.all.some((x) => x !== d && x.concepts.includes(c))) w *= 0.3
            else if (near && !mine.length && c.weight > 2) w += 1.2
            score += w
            if (c.label) nouns.push({ noun: c.label, w: 0.4 })
        }

        let widgetsOnly = false, own = false
        if (d === this.owner) {
            const screens = hits(text, OWN_SCREENS).size
            const parts = hits(text, WIDGETS).size
            const elsewhere = OTHER_SITE.test(text) || this.all.some((x) => x !== d && this.says(text, x).length > 0)
            if ((screens || parts) && !(elsewhere && !screens)) {
                const w = screens ? 3.4 + 0.6 * Math.min(2, screens - 1) + 0.4 * Math.min(2, parts) : 2.6 + 0.3 * Math.min(2, parts - 1)
                score = Math.max(score, elsewhere || (makes && !parts) ? w * 0.4 : w)
                widgetsOnly = !screens && !mine.length
                own = true
                nouns.push({ noun: d.products.get(OWN_PRODUCT.find((p) => d.products.has(p)) ?? '') ?? 'Matemind', w: 9 })
            }
        }
        const best = nouns.sort((a, b) => b.w - a.w).filter((x, i, xs) => xs.findIndex((y) => y.noun === x.noun) === i)
        return { score, nouns: best.map((x) => x.noun), widgetsOnly, product: mine.length > 0, own }
    }
}
