import { describe, expect, test } from 'bun:test'
import { asksBack } from './asksBack'

/** Made-up examples of what stands in the box of a question. */
const ASKS = ['这是做什么用的', '这是啥菜啊', '这个是什么面', '酵头是什么', '这个是啥意思', '新烤箱是什么样的，怎么要换插座', '那把钥匙是哪个来着', '你觉得有别的馅吗', '不放糖吗', '如何了', '这样排有意义吗',
    '你这是画的，还是拍的啊', '这个你可以顺手做吗', '跟旁边那张一样怎么办', '这个是哪个炉子烤的啊', '换成黑麦会不会更好', '你这个是怎么量的啊', '去哪里找磨坊呢',
    '有点咸，是盐多了还是水少了。', '价目和照片怎么对应，有了照片还需要这行字吗，字太小。',
    '能换吗', '为什么是 B', '多少钱？', '有什么风险', '可以吗 这个纸', '要等我看么，还是直接印', '挺好的，什么时候能好', '？', 'what is this for', '没看懂，是要我选纸吗']
const DECIDES = ['用 B', '先不做，字再少一点', '没什么问题，印吧', '用 B，多少钱？', '可以，什么时候能印？', '感觉可以，两面是一样的吗', '怎么都行', '什么都不管', '都不合适', '不管啊', '还可以吧', '赶紧印吧', '先别印，为什么图是糊的？', '尽量都写大一点？',
    '回到第一版吧，加这行的目的是什么', '这是哪家的面，用隔壁家的吧', '我不是说用那一张吗', '味道挺好的，外皮要不要再脆一些', '摆法是否可以热闹一点', '灯光要不要换一个', '看下能否也做一份',
    '照着他的做就行，不管好不好看', '没有打印机吗，直接手写', '没什么不放的', '3 条批注，请逐条处理。\n1. 【首页】图：为什么画得这么小', '一张图都没看到', '颜色有点灰，纸也薄', '', 'yes', 'use B']

describe('words in the box of a question', () => {
    test('they ask and decide nothing: a question', () => { for (const t of ASKS) expect([t, asksBack(t)]).toEqual([t, true]) })
    test('one of the options, with a question behind it, is an answer', () => {
        for (const [t, asks] of [['海边日出，多久能好？', false], ['海边日出是什么', true], ['海边日出？', true], ['多久能好？', true]] as const) expect([t, asksBack(t, ['雪夜窗边（最安静）', '海边日出：最亮'])]).toEqual([t, asks])
    })
    test('they decide, also with a question beside it, a wish put as one, or an order to go and look', () => { for (const t of DECIDES) expect([t, asksBack(t)]).toEqual([t, false]) })
})
