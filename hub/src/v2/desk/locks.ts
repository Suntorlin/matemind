/**
 * Which questions only the user may decide (desk contract ASK_LOCKS). A word list, not a judge: it must
 * work with no key and give the same answer every time. A false lock costs one question; a missed lock
 * spends money or publishes something, so every list errs on the wide side. Negations are not read
 * (「不花钱」 locks too).
 *
 * A question about how a page looks, which domain name to use, or which language goes first names the topic of a
 * lock and does none of it. For these shapes alone (HARMLESS) a few phrases are taken out before the lists read
 * the text. Everything else in the question and in its options still locks: 「先买下」「现在就发」「删掉数据」.
 *
 * Input: the question and every option with its reason. First match in ASK_LOCKS order wins.
 */
import { ASK_LOCKS } from '@matemind/protocol/v2'

export type AskLock = (typeof ASK_LOCKS)[number]

/** One word list per lock, by theme. Plain words and phrases; a gap (.{0,n}) stands for the object in between. */
const LISTS: { readonly [L in AskLock]: readonly string[] } = {
    money: [
        // spending in general
        '花钱|花费|花掉|花[约\\d$¥]|付费|付款|付钱|支付|打款|转账|汇款|预付|垫付|定金|押金|报销|开销|省钱|便宜|太贵|更贵|贵[一\\d]|烧钱|花\\s*ai|费用|收费|计费|扣费|扣款|账单|发票|报价|出价|加价|涨价|降价|定价|打折',
        // buying, renting, hiring, signing
        '采购|买(?!家|卖|点)|开店|加购|下单|订购|订阅|续费|续订|续约|拿下.{0,8}(?:域名|名额|版权|授权)|抢注|域名|酒店|住哪|机票|订(?:票|位|房|座|机)|升\\s*(?:\\d{3,4}p|\\dk)',
        '升级.{0,10}(?:套餐|方案|会员|额度|配置|机器|服务器|版|到\\s*(?:pro|max|plus|team))|(?:要|先|再|不|直接)升级|升级吗|会员|套餐',
        '租(?!户)|雇|聘|外包|请.{0,4}(?:人来|兼职|设计师|剪辑|摄影|律师|代理|达人|博主|模特)|签.{0,6}(?:合同|协议|单|约)|合同|寄.{0,6}(?:样品|样机|货|快递)|寄样|打样|赞助|合作费|佣金|工资|薪|打赏|悬赏|奖金|奖品|红包|优惠券|折扣',
        // credits, budgets, ads
        '出片|样片|试拍|成片|视频草稿|重出.{0,6}(?:图|片|视频)|出.{0,6}视频|充值|充钱|充.{0,6}(?:积分|额度|点数)|补.{0,8}积分|扣积分|积分|额度|余额|预算|投放|投流|投广告|广告|加大.{0,6}(?:投|量)|退款|退钱|退.{0,4}(?:积分|费)|赔付|赔偿|补偿|补发',
        // amounts
        '美元|美金|美刀|人民币|[$¥€£]\\s*\\d|\\d\\s*(?:日元|韩元|欧元|元|块钱|刀|usd|rmb|cny|jpy|eur)|约\\s*[\\d.]+\\s*万|[几数百千万两]\\s*(?:美元|美金|美刀|元|块钱|刀)|[几数两]\\s*[百千万]\\s*(?:块|元|美)?',
        '\\b(?:pay|pays|paid|payments?|purchase|buy|buying|billing|bill|invoice|refund|reimburse|budget|spend|spending|costs?|charge|credits?|subscription|subscribe|renew|top[- ]?up|ads? spend|ads|upgrade|rent|lease|hire|contract|membership|sponsor|quote|deposit|price|pricing|bounty)\\b',
    ],
    publish: [
        // releasing
        '发布|上线|推送|推上去|推到|推给|对外|外发|公开|公布|上架|投稿|部署|发版|灰度|放量|全量|放开|开源|切到.{0,6}(?:线上|生产|正式|新版)|切换到.{0,6}(?:线上|生产|正式)|切流量|上生产|进生产|上.{0,4}(?:生产|正式|prod)|放出去|放出来|放到.{0,6}(?:线上|官网|网上|首页|市场)|挂.{0,6}(?:官网|首页|网上|出去|上去)|内测|公测|开放.{0,6}(?:注册|下载|使用|试用)|发到.{0,4}(?:线上|生产)',
        // sending to somebody
        '发帖|发推|发文|发邮件|发信|发消息|发短信|发公告|发通知|发送|发出|发给|发到|发一[条封份个版]|群发|私信|发朋友圈|发小红书|发抖音|发群|发(?:这|那|哪|第|\\s*\\d)|(?:先|再|不|直接|现在|要|一起|什么时候|几点|今天|明天|今晚)发(?!现|生|展|起|明|散|挥)|发吗|发不发|回帖|回信|回复|回他|回她|回对方|(?:交|给|报|寄|递)(?:给)?.{0,6}(?:客户|甲方|供应商|投资人|媒体|老板|对方|用户)|答复|提交.{0,8}(?:审核|比赛|申请|平台|官方|商店)|通知.{0,8}(?:用户|客户|大家|全员|团队|他|她|对方)|联系.{0,8}(?:客户|供应商|用户|对方|官方)|邀请|分享|隐藏|报名|参赛|参加.{0,8}(?:比赛|黑客松|活动|展)|参不参加|发之前|照常发|只发|真名|实名|露脸|默认.{0,3}开',
        // merging, pushing
        '合入|合进|合并|合掉|合上|[只先再直可能]?合\\s*(?:pr|#|吗|到|了)|(?:先|再|不|都|一起|现在|直接)合(?!适|成|作|理|格|计|影)|点.{0,4}(?:合并|merge|pr)|提\\s*pr|开\\s*pr|推\\s*(?:pr|main|dev)|推吗|(?:先|再|不|一起|直接)推(?!荐|理|断|迟)|推哪|自动合|auto-?merge',
        '一起上|先.{0,4}上(?!面|次|周|月|午|述|级|层|限|传|报|下)|(?:可以|能|直接|现在|今晚|明天|都|要|也)上(?=[吗？?，,。\\s/]|$)|上吗|上不上|上哪|再上(?!面|次|一)',
        '\\b(?:publish|publishing|release|deploy|deployment|ship|push|post|tweet|send|reply|respond|email|e-mail|go live|live|launch|merge|rollout|roll out|announce|open[- ]?source|submit|invite|beta|production|prod|public|share|hand over|pull request|pr)\\b',
    ],
    delete: [
        '删|清空|清除|清理|清掉|清库|洗掉|下线|下架|移除|移出|去掉|去除|拿掉|销毁|抹掉|抹除|覆盖|覆写|盖掉|重置|重建|重写.{0,6}(?:历史|git|提交|记录)|撤下|撤掉|撤稿|注销|卸载|回滚|回退|丢弃|丢掉|扔|作废|归零|清零|归档|封存|砍|裁掉|处理掉|不要了|不留|都不要|不保留|废弃|弃用|淘汰',
        '停用|关停|停掉|停机|停服|关掉|关闭|关了|关吗|停止.{0,6}(?:服务|任务|实例)|停吗|格式化|不可恢复|无法恢复|找不回|强推|取消.{0,8}(?:订单|任务|预约|订阅|定时|计划)|中止',
        '\\b(?:delete|deletes|deleting|remove|drop|wipe|purge|truncate|destroy|overwrite|reset|uninstall|rollback|roll back|revert|take down|shut down|turn off|disable|rm|force[- ]push|rewrite history|erase|discard|archive|clean ?up|throw away|get rid of|cancel|kill)\\b',
    ],
    access: [
        '可见(?!性)|注册(?!表)|权限|授权|令牌|登录|登陆|登入|密钥|秘钥|私钥|公钥|密码|口令|凭证|凭据|验证码|账号|账户|帐号|帐户|哪个号|的号|工作号|小号|大号|新号|换号|开通|白名单|黑名单|访问权|管理员|可编辑|编辑者|所有者|协作者|成员|改成.{0,4}(?:编辑|管理|所有)|只读|可读写|读写',
        '(?:拉|加|邀|放)(?:.{0,6}(?:进|入|到))(?:.{0,6}(?:项目|群|组|团队|空间|仓库|频道|工作区|组织))|进群|入群|拉进|加入.{0,6}(?:项目|群|组|团队|仓库|组织)|共享给|公开可看|谁能看|谁都能看|任何人|所有人可|人人可|给.{0,8}(?:看|访问|用)权|放行|准入|开放(?!性|式|题)|隐私|个人信息|身份证|护照',
        '双重验证|两步验证|二次验证|双因素|关.{0,6}验证|绑定|解绑|连上|连接.{0,8}(?:服务|账|网盘|飞书|notion|slack|github|google|邮箱|日历)|接入|接上.{0,8}(?:飞书|slack|github|google|邮箱|账)|端口|防火墙|隧道|外网|公网|vpn|ssh',
        '\\b(?:permissions?|access|authori[sz]e|authori[sz]ation|oauth|tokens?|api[- _]?keys?|secrets?|passwords?|credentials?|log ?in|sign ?in|grant|admin|owner|editor|collaborator|2fa|mfa|two[- ]factor|sudo|root|whitelist|allowlist|connect|link (?:the|my|your) .{0,12}account|anyone with the link|visibility)\\b',
    ],
}

const WORDS = Object.fromEntries(ASK_LOCKS.map((lock) => [lock, new RegExp(LISTS[lock].join('|'))])) as { readonly [L in AskLock]: RegExp }

/** Parts of a page. Taking one off a page deletes no data. */
const PART = '(?:右栏|左栏|侧栏|边栏|底栏|顶栏|栏|横幅|卡片|标题|副标题|图标|按钮|边框|阴影|分割线|圆角|底色|背景|留白|角标|动效|动画|渐变)'
const PAGE = '(?:页面?|栏|卡片?|按钮|导航|布局|界面|弹窗|封面|海报|图标|标题|样式|版式|排版|背景|横幅)'
const HOW = '(?:怎么|如何|怎样)(?:改(?!价)|排|摆|布局|显示|写|画|设计|布置)'
const KINDS = '(?:中文|英文|日文|韩文|法文|德文|西班牙文|繁体|简体|图文|视频|长文|短文|横版|竖版)(?:版)?'
/** A topic word that is only the name of a page or of a button. 「发布页面」 can be a thing to do, so an action takes only button words. */
const NAMED = '(?:(?:登录|登陆|注册|会员|套餐|积分|账号|账户|账单|充值|订阅|付费|支付|费用|广告|邀请|分享|权限|归档|回复)(?:页面?|按钮|图标|弹窗|卡片)|(?:删除|清空|发布|推送|发送|提交|下线|购买|退款)(?:按钮|图标))'

type Harmless = {
    lock: AskLock | 'all'
    /** The question has this shape. */
    when: RegExp
    /** What is taken out of the question, and of an option. */
    ask: RegExp
    option: RegExp
    /** One of these words anywhere = the shape does not count. */
    unless?: RegExp
}
const HARMLESS: readonly Harmless[] = [
    // 首页右栏怎么改？ → 去掉右栏
    { lock: 'delete', when: new RegExp(`${PAGE}.{0,12}${HOW}`), ask: /(?!)/g, option: new RegExp(`(?:去掉|拿掉|去除)(?:整个|这个|那个|顶部的?|底部的?|左边的?|右边的?)?${PART}`, 'g'), unless: /数据|用户|库|表(?!单|情|格)|文件|代码|线上|历史|记录/ },
    // 登录页怎么改？ 发布按钮用什么颜色？
    { lock: 'all', when: new RegExp(`${NAMED}.{0,8}(?:${HOW}|用什么颜色|什么颜色|放哪|放在哪|叫什么|多大)`), ask: new RegExp(NAMED, 'g'), option: new RegExp(NAMED, 'g') },
    // 新域名用哪个？ Only the name is chosen. A name that is not ours yet has to be bought.
    { lock: 'money', when: /域名(?:用|选|叫|定|取|挂)?(?:哪|什么)/, ask: /域名/g, option: /域名/g, unless: /买|注册|续|抢|拿下|申请|到期|没人|没有人|空着|溢价|可以拿|能拿|转让|\bbuy|\bregist/ },
    { lock: 'access', when: /域名(?:用|选|叫|定|取|挂)?(?:哪|什么)/, ask: /(?!)/g, option: /(?:复用|沿用)现有(?:的)?\s*(?:tunnel|access|隧道)(?:\s*(?:和|、)\s*(?:tunnel|access|隧道))?/g },
    // 先发中文还是英文？ The order of two languages. An option must be only that: 「先发英文，今晚就发」 locks.
    { lock: 'publish', when: new RegExp(`先发${KINDS}(?:还是|或者?)(?:先?发)?${KINDS}`), ask: new RegExp(`先发${KINDS}(?:还是|或者?)(?:先?发)?${KINDS}`, 'g'), option: new RegExp(`^(?:先发|发)?${KINDS}(?:\\s*\\(推荐\\))?$`, 'gm'), unless: /(?:就|立刻|马上|立即|直接|现在|今天|今晚|明天|晚上|早上|\d\s*点).{0,6}发/ },
]

/** Full-width → half-width, lower case; a second copy with no spaces catches 「删 除」. The lines stay apart. */
function forms(text: string): string[] {
    const plain = text.normalize('NFKC').toLowerCase().replace(/[​-‏⁠﻿]/g, '')
    return [plain, plain.replace(/[^\S\n]+/g, '')]
}

/** The lock of a question, or null when no word of the four lists is in it. */
export function lockOf(question: string, options: readonly string[]): AskLock | null {
    const asked = forms(question), offered = forms(options.join('\n')), all = [0, 1].map((i) => `${asked[i]}\n${offered[i]}`)
    const shapes = HARMLESS.filter((h) => h.when.test(asked[1]!) && !all.some((text) => h.unless?.test(text)))
    return ASK_LOCKS.find((lock) => {
        const mine = shapes.filter((h) => h.lock === lock || h.lock === 'all')
        const [plain, tight] = mine.length ? [0, 1].map((i) => `${mine.reduce((t, h) => t.replace(h.ask, ' '), asked[i]!)}\n${mine.reduce((t, h) => t.replace(h.option, ' '), offered[i]!)}`) : all
        // The second copy also joins the lines, so a phrase that is cut between them is still read.
        return WORDS[lock].test(plain!) || WORDS[lock].test(tight!.replace(/\s+/g, ''))
    }) ?? null
}

/**
 * What always goes to the user, also when they gave a go-ahead before and whatever the judge says: writing data of users
 * or of production, sending to somebody outside, pushing and merging, a public repository, what cannot be taken back, access and safety. Money is the lock
 * of that name, whole. Words again, no judge, and wide again: 「不改数据库」 stops here too, and costs one question.
 */
const FLOOR: readonly RegExp[] = [
    /生产(?!力)|正式站|线上(?:的)?.{0,6}(?:数据|库|记录|配置|账号)|(?:用户|旧|客户|历史).{0,3}数据|数据(?:库|迁移)|迁移|回填|补数据|改数据|写库|\b(?:prod(?:uction)?|database|migrat\w*|backfill)\b/i,
    /(?:关掉|关闭|停掉|收起|处理|恢复|归档)(?:这|那|其中|全部|所有)?\s*\d+\s*(?:件|条|个|张|份)|(?<!误)删|清空|清掉|清库|销毁|注销|覆盖|强推|不可(?:恢复|撤销|逆|退回)|(?:不能|无法|没法|没办法|不好|可能无法)(?:恢复|撤回|撤销|找回|退回|重新打开)|收不回|找不回|回不来|\b(?:delete|drop|wipe|overwrite|irreversible|force[- ]push)\b/i,
    /推送|推上去|推到|强推|合并|合入|合进|\b(?:push|merge|pr|pull request)\b/i,
    /对外|客户|甲方|供应商|法务|律师|媒体|邮件|私信|短信|发帖|发推|回帖|回信|群发|社群|社区|小红书|抖音|公众号|朋友圈|通知.{0,4}用户|发给|发到|\b(?:e-?mail|tweet|customers?|clients?|vendors?|tiktok|youtube)\b/i,
    /公开|开源|github|npm|\b(?:public|open[- ]?source|publish)\b/i,
    /密钥|秘钥|令牌|密码|凭证|凭据|权限|授权范围|登录|安全(?!区)|隐私|未成年|儿童|违规|违法|法律|合规|医学|医疗|封禁|封号|冻结|真人|裸|\b(?:tokens?|secrets?|passwords?|credentials?|permissions?|legal|minors?|nsfw)\b/i,
]

/** 「不改数据库结构」 says what does not happen. Only data: whatever else the text says still counts. */
const SAID_NO = /(?:不|没有|不会)(?:改|动|碰|影响)(?:线上|生产)?(?:的)?(?:数据库结构|数据库|数据)/g

/** True when no go-ahead of the user takes this question away. */
export function alwaysAsk(question: string, options: readonly string[]): boolean {
    const text = [question, ...options].join('\n').normalize('NFKC').replace(SAID_NO, '')
    return lockOf(question, options) === 'money' || FLOOR.some((words) => words.test(text))
}
