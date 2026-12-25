import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { afterAll, beforeAll, expect, it } from 'vitest'
import { setWords } from '../src/i18n/runtime'
import { transform } from './transform'

/**
 * The time reader as the build makes it, with every sentence of it turned into another one. A word that it compares with, or
 * builds a pattern of, must not go through the lookup, whatever the dictionary has: 「后天」 did, and was today.
 */
const FROM = 'src/v2/api/scheduleTime.ts', TO = 'node_modules/.cache/built/scheduleTime.ts'
type Reader = typeof import('../src/v2/api/scheduleTime')
let built: Reader
const made = transform(readFileSync(FROM, 'utf8'), FROM)!
beforeAll(async () => {
    mkdirSync('node_modules/.cache/built', { recursive: true })
    writeFileSync(TO, made.code.replace("'./scheduleEnglish'", "'@/v2/api/scheduleEnglish'"))
    setWords(Object.fromEntries(made.found.map(({ key }) => [key, `#${key}`])))
    built = await import(/* @vite-ignore */ `../${TO}`)
})
afterAll(() => setWords(null))

it('reads the same time in the English build', async () => {
    const plain: Reader = await import('../src/v2/api/scheduleTime'), now = Date.parse('2026-12-23T01:00:00Z'), cron = (r: Reader, t: string) => { const x = r.readTiming(t, 'Asia/Tokyo', now); return 'error' in x ? '!' : x.cron }
    const said = ['day after tomorrow at 9', 'tomorrow at 9', 'tonight at 8', 'every night at 11', 'every evening at 8', 'every day at noon', 'every weekday at 9:30am', 'every 15 minutes', 'every half hour', 'every hour from 9 to 6pm', 'every day at 9 Berlin time', 'every day at 9am Tokyo time', 'December 25 at 6pm', 'every Monday at 9', 'on the 1st of every month at 9',
        '后天 9 点', '大后天 9 点', '每晚 11 点', '每天晚上 8 点', '每天下午 3 点一刻', '每半小时', '每周二十点', '每天中午 12 点半', '每星期天 8 点', '中午 12 点到 3 点，每小时', '每天东京时间 9 点', '每天北京时间 9 点']
    expect(said.map((t) => [t, cron(built, t)])).toEqual(said.map((t) => [t, cron(plain, t)]))
    expect(cron(built, 'day after tomorrow at 9')).toBe('@once 2026-12-25T00:00:00.000Z')
    expect(built.readTiming('sometime', 'Asia/Tokyo', now)).toEqual({ error: expect.stringMatching(/^#/) })
})
