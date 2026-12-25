import { expect, it } from 'vitest'
import { answerWords } from './answering'

it('an answer that is no option reads 你说; an option, and what the hub wrote itself, stay as they are', () => {
    const of = (answer: string) => answerWords({ answer, options: [{ label: '用 A' }, { label: '用 B' }] })
    expect(answerWords({ answer: 'b：先小范围', options: [{ id: 'a', label: '用 A' }, { id: 'b', label: '用 B' }] })).toBe('用 B。补充：先小范围')
    expect([of('用 A'), of('用 B。补充：先小范围'), of('都不要，换一张'), of('不用定了'), of('定过了')]).toEqual(['用 A', '用 B。补充：先小范围', '你说：都不要，换一张', '不用定了', '定过了'])
})
