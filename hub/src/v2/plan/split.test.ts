import { describe, expect, test } from 'bun:test'
import { classify, classifyAll, splitSegments } from './split'
import { shorten, tidy } from './text'

const kinds = (text: string) => classifyAll(splitSegments(text)).map((k) => k.kind)

describe('split: the original words are kept', () => {
    test('segments joined together equal the input, whatever it is', () => {
        for (const t of [
            '首页那个按钮太小了，帮我改大一点，然后封面也换一张，对了以后都不要用红色',
            '  嗯。那个，  标题改短\n\n还有https://example.com/a,b?x=1，这个页面打不开（手机上，尤其是）。',
            '。。。', '，', 'ok', '版本 3.5 比 1,200 大', '「没有关上的引号，后面还有。还有一句',
        ]) expect(splitSegments(t).join('')).toBe(t)
    })
})

describe('split: the longest message the route takes', () => {
    test('20,000 characters of commas do not block the hub', () => {
        const at = performance.now()
        const text = '把这个，'.repeat(5000)
        expect(classifyAll(splitSegments(text)).length).toBeGreaterThan(0)
        expect(performance.now() - at).toBeLessThan(1500)
    })
})

describe('split: where to cut', () => {
    test('a comma chain is cut at a new request and at a subject marker', () => {
        expect(splitSegments('帮我把视频剪短，封面也换一张，对了把字幕对齐')).toEqual(['帮我把视频剪短，', '封面也换一张，', '对了把字幕对齐'])
    })
    test('no punctuation at all: cut at 另外 / 然后把', () => {
        expect(splitSegments('帮我把视频剪短另外封面也换掉然后把字幕对齐')).toHaveLength(3)
    })
    test('the complaint and its fix stay together', () => {
        expect(splitSegments('首页那个按钮太小了，帮我改大一点')).toHaveLength(1)
    })
    test('先…然后…，做完发我 is one job', () => {
        expect(splitSegments('你先把数据拉出来，然后再做个表格，做完发我看下')).toHaveLength(1)
    })
    test('「先问我…」, 「给我三个选项」, 「等我选了再写」 belong to the work, they are no question', () => {
        for (const t of [
            '让测试员写一首关于冬天的四行短诗，并做成一份报告交给我。动笔前先问我要哪种风格，给我三个选项，等我选了再写。',
            '把首页的封面换一张，换之前先问我用哪张',
            '出一版新的定价页。拿不准的地方先问我，等我定了再改',
            '帮我改下登录页的文案，给我两个方案',
        ]) { expect(splitSegments(t)).toEqual([t]); expect(kinds(t)).toEqual(['do']) }
        expect(kinds('首页的字再大一点。昨晚的演练到底过了没有？')).toEqual(['do', 'question'])
    })
    test('a complaint that points back stays with what it is about, and asks 小哈 (cut in two, for two receivers)', () => {
        for (const t of ['我刚才问了营业时间，这两件怎么都没回复', '我刚才问了营业时间,这两件怎么都没回复', '上周的数据怎么样，这个怎么还没人回我']) { expect(splitSegments(t)).toEqual([t]); expect(kinds(t)).toEqual(['question']) }
        // An own subject after it is still another thing, and an order to reply is still work.
        expect(splitSegments('现在一共有多少个用户，首页那个按钮改大一点')).toHaveLength(2)
        expect(kinds('上周的数据怎么样，这个页面怎么不更新')).toEqual(['question', 'do'])
        expect(kinds('帮我回复一下那封邮件')).toEqual(['do'])
    })
    test('a condition is not cut from its request', () => {
        expect(splitSegments('如果数据不对的话，帮我重新跑一遍')).toHaveLength(1)
    })
    test('「第二个按钮」 is a thing, not a marker', () => {
        expect(splitSegments('把第二个按钮改成蓝色')).toHaveLength(1)
        expect(splitSegments('你做对了再看一下另外一个')).toHaveLength(1)
    })
    test('fillers do not become segments', () => {
        expect(splitSegments('嗯。那个。呃，标题改短一点。哈')).toHaveLength(1)
    })
})

describe('classify', () => {
    test('「…以后」 after something is done is no rule', () => {
        for (const t of ['派一个用 haiku 的分身去列两种常见的花，它交回来以后，你核对一下', '上线以后都检查一遍首页', '他写完以后你要改一下标题']) expect([t, classify(t).kind]).toEqual([t, 'do'])
        for (const t of ['以后都不要用红色', '对了以后都不要用红色', '以后报告都先写结论']) expect([t, classify(t).kind]).toEqual([t, 'rule'])
    })
    test('do: polite questions are requests', () => {
        for (const t of ['能不能帮我把标题改成两行', '是不是应该把旧入口去掉', '可以加一个返回按钮吗', '标题改短一点好吗', '按钮点不动了', '查一下为什么变慢了', '看看有没有漏掉的']) expect([t, classify(t).kind]).toEqual([t, 'do'])
    })
    test('question: facts and progress', () => {
        for (const t of ['上周的数据怎么样', '短视频那边进展到哪了', '帮我看下首页改完了没', '这个功能是什么意思', '现在一共有多少个用户？']) expect([t, classify(t).kind]).toEqual([t, 'question'])
    })
    test('rule: from now on', () => {
        for (const t of ['以后标题都不要超过二十个字', '每次发布前都要先给我看', '永远不要自动删文件', '从今天开始周报都用表格']) expect([t, classify(t).kind]).toEqual([t, 'rule'])
    })
    test('not a rule: 以后再说, 这次都要', () => {
        expect(classify('这个以后再说吧').kind).not.toBe('rule')
        expect(classify('这次的图都要改成横版').kind).toBe('do')
        expect(classify('我删掉了，以后会注意的').kind).not.toBe('rule')
    })
    test('ack: praise and small talk; praise with a defect is work', () => {
        for (const t of ['挺好的', '辛苦了', '这版做得不错', '好的，收到']) expect([t, classify(t).kind]).toEqual([t, 'ack'])
        expect(kinds('挺好的，就是标题有点长')).toEqual(['ack', 'do'])
    })
    test('progress of a report is a question, writing a progress report is work', () => {
        expect(classify('写一份项目进展报告').kind).toBe('do')
    })
})

describe('words for the page', () => {
    test('tidy drops fillers, politeness and particles', () => {
        expect(tidy('嗯，然后那个，能不能帮我把标题改短一点吧，')).toBe('把标题改短一点')
        expect(tidy('第一个呢？是。呃，竞品没写进去，')).toBe('竞品没写进去')
    })
    test('shorten cuts at a clause end', () => {
        expect(shorten('把首页的标题改短一点，然后把下面那一排按钮的颜色全部换成和新版一样的深蓝色', 20)).toBe('把首页的标题改短一点')
    })
})
