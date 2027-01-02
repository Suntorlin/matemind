import { afterEach, describe, expect, it } from 'vitest'
import { isDemo, missing, sentences } from './list'
import { transform } from './transform'
import { en } from '../src/i18n/en'
import { enDemo } from '../src/i18n/enDemo'
import { enHub } from '../src/i18n/enHub'
import { fromHub, hubInEnglish, isOurs, setHubWords, setWords, t } from '../src/i18n/runtime'

const holes = (s: string) => [...new Set([...s.matchAll(/\{(\d+)/g)].map((m) => m[1]))].sort().join()

describe('the English of the pages', () => {
    it('has every sentence. A new one: bun i18n/list.ts --missing, and put it in src/i18n/en.ts', () => expect(missing().map(([key, at]) => `${at} ${key}`)).toEqual([]))
    it('has the same values in both languages, and no Chinese left', () => {
        expect(Object.entries(en).filter(([zh, text]) => holes(zh) !== holes(text))).toEqual([])
        expect(Object.values(en).filter((text) => /[　-〿一-鿿＀-￯]/.test(text))).toEqual(['简体中文'])
    })
})

describe('the English of the demo site', () => {
    // cardMock.ts is a page for developers (/preview.html), not part of the demo.
    it('has every sentence of the made-up data', () => expect([...sentences()].filter(([key, at]) => isDemo(at.split(':')[0]!) && !at.includes('cardMock') && !(key in en) && !(key in enDemo)).map(([key, at]) => `${at} ${key}`)).toEqual([]))
    it('has the same values in both languages, and no Chinese left', () => {
        expect(Object.entries(enDemo).filter(([zh, text]) => holes(zh) !== holes(text))).toEqual([])
        expect(Object.values(enDemo).filter((text) => /[　-〿一-鿿＀-￯]/.test(text))).toEqual([])
    })
})

describe('the lookup', () => {
    afterEach(() => setWords(null))
    it('Chinese as it is written; English with the values in their places', () => {
        expect(t('{0} 件，{1}', 3, '好')).toBe('3 件，好')
        setWords({ '{0} 件': '{0} {0|item|items}', '周{0}': '{0:day}', 好: 'Good', '没存上：{0}': 'Not saved: {0}' })
        expect([t('{0} 件', 1), t('{0} 件', 2), t('周{0}', '一'), t('好'), t('没有的')]).toEqual(['1 item', '2 items', 'Mon', 'Good', '没有的'])
        expect([isOurs('Good'), isOurs('Not saved: no network'), isOurs('Cannot read properties of undefined'), isOurs('3 items')]).toEqual([true, true, false, false])
        setWords({ '正在取{0}': 'Loading {0:mid}' })
        expect([t('正在取{0}', 'Report'), t('正在取{0}', 'Claude accounts')]).toEqual(['Loading report', 'Loading Claude accounts'])
    })
})

describe('what the hub wrote', () => {
    afterEach(() => setHubWords(null))
    it('has the same values in both languages, and no Chinese left', () => {
        expect(Object.entries(enHub).filter(([zh, text]) => [...holes(text)].some((x) => !holes(zh).includes(x)))).toEqual([])
        expect(Object.values(enHub).filter((text) => /[　-〿一-鿿＀-￯]/.test(text))).toEqual([])
    })
    it('is turned, one sentence inside of another too', () => {
        expect(fromHub('还在做。')).toBe('还在做。')
        setHubWords(enHub)
        expect(fromHub('系统试过一次，没解决：主管有 3 条消息等了 20 分钟，还没开始看')).toBe('One automatic try did not help: Supervisor has 3 messages waiting for 20 min, not read yet')
        expect(fromHub('做完的有《封面》、《标题》等。没做完的，2 件卡住，1 件等你定。')).toBe('Done: 《封面》、《标题》 and more. Not done: 2 stuck, 1 waiting for you.')
        expect(fromHub('冬季橱窗用哪张海报？')).toBe('冬季橱窗用哪张海报？')
        // Two employees who ask each other: the card of today, its two lines, and the cards of older versions.
        expect(['主管和小哈互相提问 6 次，还想接着问', '主管和小哈互相提问 6 次，还要让他们接着问吗？', '主管和小哈为「改首页」互相提问 6 次，还要让他们接着问吗？', '主管这次想问小哈，没有送出：one or two?', '主管和小哈来回问了 6 次，还没定'].map(fromHub)).toEqual([
            'Supervisor and Xiaoha asked each other 6 times and want to go on', 'Supervisor and Xiaoha asked each other 6 times. Let them go on asking?', 'Supervisor and Xiaoha asked each other 6 times about “改首页”. Let them go on asking?', 'Supervisor now wants to ask Xiaoha (not sent): one or two?', 'Supervisor and Xiaoha asked each other 6 times without an answer',
        ])
    })
    it('only in the fields of the hub: a title a person wrote stays', () => {
        setHubWords(enHub)
        expect(hubInEnglish({ items: [{ kind: 'delivery', title: '部署' }, { kind: 'fault', title: '危险命令：部署' }, { name: '主管', title: '还在做。', note: '还在做。' }] })).toEqual({ items: [{ kind: 'delivery', title: '部署' }, { kind: 'fault', title: 'Dangerous command: deploying' }, { name: 'Supervisor', title: '还在做。', note: 'In progress.' }] })
    })
})

describe('the build step', () => {
    const out = (code: string) => transform(code, 'a.tsx')?.code.replace(/^import .*\n/, '')
    it('words, words with values, and text between tags', () => {
        expect(out("const a = '好'")).toBe('const a = __t("好")')
        expect(out('const a = `还能写 ${n} 字`')).toBe('const a = __t("还能写 {0} 字", (n))')
        expect(out('const a = <p title="好">还没有 <b>x</b> 报告</p>')).toBe('const a = <p title={__t("好")}>{__t("还没有")}{" "}<b>x</b>{" "}{__t("报告")}</p>')
        expect(out("const a = `${x ? '是' : '否'}，好`")).toBe('const a = __t("{0}，好", (x ? __t("是") : __t("否")))')
    })
    it('leaves keys, types, patterns, what is looked for, and what is marked', () => {
        for (const code of ["const a = { 好: 1, '坏': 2 }", "type A = '好' | '坏'", 'const a = /好/.test(b)', "b.startsWith('好')", "b.replace('好', '')", "const a = '好' // i18n: raw", "// i18n: raw file\nconst a = '好'", "const a = inTwo('打开', 'Open')"]) expect([code, out(code)]).toEqual([code, undefined])
    })
})
