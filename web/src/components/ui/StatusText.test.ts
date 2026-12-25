import { describe, expect, it } from 'vitest'
import { sentences } from './StatusText'

describe('sentences', () => {
    it('keeps each Chinese sentence whole, with its mark', () => {
        expect(sentences('本机对话模型暂时没有响应，请再试一次。工作进度仍可查询。')).toEqual(['本机对话模型暂时没有响应，请再试一次。', '工作进度仍可查询。'])
    })
    it('splits English sentences and drops the space', () => {
        expect(sentences('The model did not answer. Try again!')).toEqual(['The model did not answer.', 'Try again!'])
    })
    it('keeps text without an end mark', () => {
        expect(sentences('暂时连不上小哈')).toEqual(['暂时连不上小哈'])
    })
})
