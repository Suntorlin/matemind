import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { pickedLanguage } from '@/i18n/language'
import { setWords } from '@/i18n/runtime'
import { demoBar } from './bar'
import { switchLanguage } from './language'

const at = (address: string) => window.history.replaceState(null, '', address)
const browser = (language: string) => vi.spyOn(window.navigator, 'language', 'get').mockReturnValue(language)

beforeEach(() => { localStorage.clear(); at('/'); vi.stubEnv('VITE_DEMO', '1') })
afterEach(() => { vi.unstubAllEnvs(); vi.restoreAllMocks(); setWords(null); at('/') })

describe('the language of the demo', () => {
    it('a link asks for one: it goes before the browser, and stays on the next page', () => {
        browser('zh-CN')
        expect(pickedLanguage()).toBe('zh-CN')
        at('/?lang=en')
        expect(pickedLanguage()).toBe('en')
        at('/items')
        expect(pickedLanguage()).toBe('en')
        at('/me?lang=zh')
        expect(pickedLanguage()).toBe('zh-CN')
    })
    it('a value that is no language counts for nothing', () => {
        browser('en-US'); at('/?lang=xx')
        expect(pickedLanguage()).toBe('en')
    })
    it('what the visitor picks goes before the link, now and after a reload, and the address no longer asks for the other', () => {
        browser('en-US'); at('/items/i-x?lang=en&r=r-walk#top')
        const reload = vi.fn()
        switchLanguage('zh-CN', reload)
        expect(reload).toHaveBeenCalledOnce()
        expect(window.location.pathname + window.location.search + window.location.hash).toBe('/items/i-x?r=r-walk#top')
        expect(pickedLanguage()).toBe('zh-CN')
        at('/?lang=en')
        expect(pickedLanguage()).toBe('zh-CN')
    })
    it('no storage: the address carries the pick', () => {
        vi.spyOn(localStorage, 'setItem').mockImplementation(() => { throw new Error('blocked') })
        vi.spyOn(localStorage, 'getItem').mockImplementation(() => { throw new Error('blocked') })
        browser('zh-CN')
        switchLanguage('en', () => undefined)
        expect(window.location.search).toBe('?lang=en')
        expect(pickedLanguage()).toBe('en')
    })
    it('the product does not read it', () => {
        vi.stubEnv('VITE_DEMO', ''); browser('zh-CN'); at('/?lang=en')
        expect(pickedLanguage()).toBe('zh-CN')
    })
})

describe('the demo bar', () => {
    it('names the other language, in that language', () => {
        const button = () => demoBar().querySelector('button')!
        expect([button().textContent, button().lang, button().title]).toEqual(['English', 'en', 'Switch to English'])
        setWords({ x: 'x' })
        expect([button().textContent, button().lang, button().title]).toEqual(['中文', 'zh-CN', '切换到中文'])
    })
})
