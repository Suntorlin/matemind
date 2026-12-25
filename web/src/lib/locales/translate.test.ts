import { describe, expect, it } from 'vitest'
import { en, zhCN } from '@/lib/locales'
import { translateFrom } from '@/lib/locales/translate'

const english: Record<string, string> = en
const chinese: Record<string, string> = zhCN

describe('translateFrom', () => {
    it('uses the ".one" English text when n is 1', () => {
        expect(translateFrom([english], 'gallery.recent.count', { n: 1 })).toBe('1 report')
        expect(translateFrom([english], 'gallery.recent.count', { n: 2 })).toBe('2 reports')
    })

    it('keeps Chinese text when only English has a ".one" entry', () => {
        expect(translateFrom([chinese, english], 'gallery.recent.count', { n: 1 })).toBe('1 份')
    })

    it('every English ".one" entry has a base entry', () => {
        for (const key of Object.keys(english)) {
            if (key.endsWith('.one')) expect(english[key.slice(0, -4)], key).toBeDefined()
        }
    })
})
