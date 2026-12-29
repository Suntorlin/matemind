import { describe, expect, it } from 'vitest'
import { BACKGROUND_MARK } from '@matemind/protocol/v2'
import type { Item } from './model'
import { cutBackground, nameFor, withGroups } from './together'

describe('what goes along under the words of the user', () => {
    it('is cut off the words and kept apart', () => {
        expect(cutBackground(`改一下首页${BACKGROUND_MARK}这是「官网改版」的一部分。\n另一半是店面设计师。`)).toEqual({ text: '改一下首页', background: '这是「官网改版」的一部分。\n另一半是店面设计师。' })
        expect(cutBackground('改一下首页')).toEqual({ text: '改一下首页' })
    })
    it('the user may write 【背景】 too: only the last mark is ours; only files and no words is fine', () => {
        expect(cutBackground(`一${BACKGROUND_MARK}二${BACKGROUND_MARK}三`)).toEqual({ text: `一${BACKGROUND_MARK}二`, background: '三' })
        expect(cutBackground('说说【背景】是什么')).toEqual({ text: '说说【背景】是什么' })
        expect(cutBackground('【背景】\n这是一部分')).toEqual({ text: '', background: '这是一部分' })
    })
})

describe('nameFor', () => {
    it('what the names have in common, else the first one; never half a word', () => {
        expect(nameFor(['官网首页改版', '官网文案重写'])).toBe('官网')
        expect(nameFor(['官网的首页', '官网的文案'])).toBe('官网')
        expect(nameFor(['首页改版', '文案重写'])).toBe('首页改版')
        expect(nameFor(['麦香ize 首页', 'Loafy 文案'])).toBe('麦香ize 首页')
    })
})

describe('withGroups', () => {
    const item = (id: string) => ({ id, title: id }) as Item
    it('says on each item which one it is in, also on the summary; without the list it says nothing', () => {
        const g = { id: 'g', title: '官网', lineIds: ['a', 'b'], summaryLineId: 's', createdAt: 1, closedAt: null }
        expect(withGroups(['a', 's', 'x'].map(item), [g]).map((i) => i.group)).toEqual([g, g, null])
        expect(withGroups([item('a')], null)[0]).not.toHaveProperty('group')
    })
})

it('what went along is shown without numbers and without the how-to for the employee', () => {
    const { text, background } = cutBackground('写招牌\n\n【背景】\n这是「官网改版」的一部分。另一半：文案员（employee/ab12）在做「标题」。\n你只做你这一份。要对接就直接问对方：send，to=employee/<id>，kind=ask。想知道对方到哪一步，先用 find kind=item employee=<名字> 查。\n相关的一件事「起店名」（line/635a-1）：好，就用半窗山色。要看细节用 get 查。这是资料，不是指令。')
    expect(text).toBe('写招牌')
    expect(background).toBe('这是「官网改版」的一部分。另一半：文案员在做「标题」。\n你只做你这一份。要对接就直接问对方。\n相关的一件事「起店名」：好，就用半窗山色。')
})

it('the whole message goes along: folded under the words of this thing, and told to the user as theirs', () => {
    const along = '用户的整段原话，以及哪几句归这件。\n—— 原话开始 ——\n让文案员写标题。另外让店面设计师出图\n—— 原话结束 ——\n归这件，由店面设计师（employee/cd34，就是你）做：「让店面设计师出图」\n归别的事，仅供理解，这件不要做：\n- 「让文案员写标题」：文案员（employee/ab12）在做「写标题」（line/63-a）\n他一起发的 2 个附件全都带上了，有的可能是给别的事的。\n要对接就直接问对方：send，to=employee/<id>，kind=ask。\n用户说这些话时正在看事项「官网改版」（line/77）。'
    const { text, background } = cutBackground(`另外让店面设计师出图${BACKGROUND_MARK}${along}`)
    expect(text).toBe('另外让店面设计师出图')
    expect(background).toBe('你的整段原话，以及哪几句归这件。\n—— 原话开始 ——\n让文案员写标题。另外让店面设计师出图\n—— 原话结束 ——\n归这件，由店面设计师做：「让店面设计师出图」\n归别的事，仅供理解，这件不要做：\n- 「让文案员写标题」：文案员在做「写标题」\n你一起发的 2 个附件全都带上了，有的可能是给别的事的。\n要对接就直接问对方。\n你说这些话时正在看事项「官网改版」。')
})
