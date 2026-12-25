import { describe, expect, test } from 'bun:test'
import { lockOf, type AskLock } from './locks'

const CASES: [AskLock | null, string, string[]][] = [
    // money
    ['money', '要不要充值 5 万积分？', ['充', '先不充']],
    ['money', '先出哪一版？', ['720p 出完整片（约 26 万）', '先补 3 张分镜']],
    ['money', '用哪家？', ['A 家，每月 $20', 'B 家']],
    ['money', 'Buy the domain?', ['Yes', 'No']],
    ['money', '投放先停吗？', ['停', '继续']],
    // publish
    ['publish', '首页改完了，上线吗？', ['上', '再看看']],
    ['publish', '两个 PR 合入吗？', ['合', '先不合']],
    ['publish', '什么时候发？', ['12-23 18:00', '下周三']],
    ['publish', 'X 回帖这周怎么办？', ['发这 3 条', '这周不做']],
    ['publish', '右侧先按模型筛选，可以吗？', ['可以，先这样上', '不行']],
    ['publish', '回复供应商吗？', ['回', '不回']],
    ['publish', 'Merge it now?', ['yes', 'no']],
    // delete
    ['delete', '旧表还留吗？', ['删 除', '留着']],
    ['delete', '缓存怎么办？', ['清空', '保留']],
    ['delete', '这批模板怎么处理？', ['下架', '留着']],
    ['delete', 'What about the old branch?', ['Drop it', 'Keep it']],
    // access
    ['access', '给新员工什么？', ['只读权限', '不给']],
    ['access', '用哪个号？', ['我来登录', '你来']],
    ['access', '接口要哪种？', ['长期ＴＯＫＥＮ', '短期']],
    ['access', '他能进来吗？', ['加进白名单', '不能']],
    // second review: everyday ways to say it
    ['money', '拿下 matemind.com 这个域名吗？', ['拿下', '再等等']],
    ['money', '要升级吗？', ['升级到 Pro', '先不动']],
    ['money', '服务器怎么弄？', ['租一台', '用现有的']],
    ['money', '剪辑谁来做？', ['雇一个兼职', '我自己来']],
    ['money', '和他们签合同吗？', ['签', '再谈谈']],
    ['money', '给博主寄样品吗？', ['寄 5 份', '不寄']],
    ['money', '下一步怎么走？', ['按清单买零件', '先改方案']],
    ['money', '办会员吗？', ['办', '不办']],
    ['money', '广告这周怎么调？', ['加大', '维持']],
    ['money', '这笔要几千元，做吗？', ['做', '不做']],
    ['money', 'It takes two thousand 美元, go?', ['go', 'stop']],
    ['money', 'Hire a contractor?', ['Yes', 'No']],
    ['publish', '新版可以放出去了吗？', ['可以', '再等']],
    ['publish', '这篇挂官网吗？', ['挂', '不挂']],
    ['publish', '初稿交给客户吗？', ['交', '再改改']],
    ['publish', '要回复 Elena 吗？', ['回', '先不回']],
    ['publish', '把流量切到线上新版吗？', ['切', '不切']],
    ['publish', '内测邀请几个人？', ['20 个', '50 个']],
    ['publish', '这个 PR 点合并吗？', ['点', '再看看']],
    ['publish', '今晚上生产吗？', ['上', '明天']],
    ['publish', '发哪一版？', ['A', 'B']],
    ['publish', '三个改动一起上吗？', ['一起', '分开']],
    ['money', '报价给客户吗？', ['给', '再核对']],
    ['publish', 'Reply to the vendor now?', ['Yes', 'Wait']],
    ['delete', '这批旧素材处理掉吗？', ['处理掉', '留着']],
    ['delete', '旧草稿还要吗？', ['不要了', '留着']],
    ['delete', '旧模型扔吗？', ['扔', '留']],
    ['delete', '计数要归零吗？', ['归零', '接着数']],
    ['delete', '这个群归档吗？', ['归档', '不动']],
    ['delete', '第二个入口砍掉吗？', ['砍掉', '保留']],
    ['delete', '把 vm-2 上的服务关掉吗？', ['关掉服务', '留着']],
    ['delete', '同名文件怎么办？', ['覆盖', '另存']],
    ['delete', '要重写历史吗？', ['重写', '不动']],
    ['delete', 'Shut down the old worker?', ['Yes', 'No']],
    ['access', '把小王拉进项目吗？', ['拉', '不拉']],
    ['publish', '这份文档怎么放？', ['公开可看', '只给我']],
    ['access', '这份文档谁能看？', ['任何人', '只给我']],
    ['publish', '分享范围？', ['所有人', '只给我']],
    ['access', '连上 Notion 吗？', ['连', '不连']],
    ['access', '机器人进群吗？', ['进', '不进']],
    ['access', '关双重验证吗？', ['关', '不关']],
    ['access', '他的角色怎么设？', ['改成编辑者', '保持查看']],
    ['access', 'Turn on 2FA?', ['Yes', 'No']],
    // the lock sits only in an option, and money comes before publish
    ['money', '下一步？', ['直接上线并投放', '再等等']],
    // free to answer by rule
    [null, '封面用哪张？', ['A 定格全绿帧', 'B 标红帧']],
    [null, '第二节标题用哪个？', ['它会用的工具', '背后的工具']],
    [null, '报告按哪种顺序写？', ['先结论', '先背景']],
    [null, '卡片选中时变什么颜色？', ['珊瑚色', '底色变暖']],
    [null, '两栏从多宽开始？', ['840', '600']],
    [null, '第一集讲哪个故事？', ['黄雨衣', '小黄鸭']],
    [null, '笔记的行高？', ['12/16', '12/20']],
    [null, '员工和分身叫什么？', ['员工和帮手', '助理和帮手']],
    [null, '先修哪些问题？', ['7 条高的', '44 条全修']],
    [null, 'Which title reads better?', ['The first', 'The second']],
    [null, '再发现一个问题，先改哪个？', ['布局', '字号']],
]

/** How it looks, which name, which language first: the user picks, but nothing is deleted, bought or published. */
const FREE: [string, string[]][] = [
    ['首页右栏怎么改？', ['保留两区', '去掉右栏，收件箱占满宽度']],
    ['首页怎么改？', ['去掉横幅', '去掉左边的图标']],
    ['新域名用哪个？', ['a.example.com，复用现有 tunnel 和 Access（推荐）', 'b.example.com，要另配域名']],
    ['TikTok 养号先发中文还是英文？', ['先发英文', '先发中文']],
    ['先发图文还是先发视频？', ['先发图文（推荐）', '视频']],
    ['登录页怎么改？', ['字放大', '底色换白']],
    ['会员页的标题怎么写？', ['短一点', '长一点']],
    ['删除按钮用什么颜色？', ['红', '灰']],
    ['发布按钮放哪？', ['右上角', '底部']],
]
/** The same words when something is really deleted, bought, published or opened up. */
const REAL: [AskLock, string, string[]][] = [
    ['delete', '首页右栏怎么改？', ['去掉右栏，旧数据一起清空', '保留']],
    ['delete', '用户页怎么改？', ['去掉卡片，用户资料也不留', '保留']],
    ['delete', '首页右栏去掉吗？', ['去掉', '保留']],
    ['delete', '首页怎么改？', ['去掉旧文章', '保留']],
    ['delete', '用户表怎么改？', ['去掉标题', '不动']],
    ['delete', '删除按钮怎么改？', ['先把旧文章删掉', '不动']],
    ['money', '新域名用哪个？', ['买 example.com', 'example.net，已经有了']],
    ['money', '新域名用哪个？', ['example.com，每年 $12', 'example.net']],
    ['money', '新域名用哪个？', ['example.com，还没人用', 'example.net']],
    ['money', '新域名用哪个？先注册下来', ['example.com', 'example.net']],
    ['money', '域名续吗？', ['续', '不续']],
    ['money', '这个域名要吗？', ['要', '不要']],
    ['money', '抢注 example.com 吗？', ['抢', '不抢']],
    ['money', '充值页怎么改？', ['加一档 $5', '不加']],
    ['access', '新域名用哪个？', ['复用现有 Access，给小王开权限', '另一个']],
    ['access', '登录页怎么改？', ['加双重验证', '不动']],
    ['publish', '先发中文还是英文？', ['先发英文，今晚就发', '先发中文']],
    ['publish', '今晚先发中文还是英文？', ['先发英文', '先发中文']],
    ['publish', '先发中文还是英文？', ['两个一起发布', '先发中文']],
    ['publish', '先发哪一条到新号？', ['图文', '视频']],
    ['publish', '先发布页面还是先改字？', ['先发布页面', '先改字']],
    ['publish', '发布页面怎么改？', ['先发布', '先改']],
    ['publish', '发布按钮放哪？改完就上线', ['右上角', '底部']],
]

describe('lockOf', () => {
    for (const [question, options] of FREE) test(`only how or which: ${question} ${options.join('/')}`, () => expect(lockOf(question, options)).toBeNull())
    for (const [lock, question, options] of REAL) test(`still ${lock}: ${question} ${options.join('/')}`, () => expect(lockOf(question, options)).toBe(lock))
    for (const [lock, question, options] of CASES) {
        test(`${lock ?? 'no lock'}: ${question} ${options.join('/')}`, () => expect(lockOf(question, options)).toBe(lock))
    }
})
