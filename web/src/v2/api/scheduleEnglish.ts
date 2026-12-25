// i18n: raw file
import { instantToLocalTime, type Cron } from '@matemind/protocol/schedules'

/**
 * The time of a schedule in English, both ways. scheduleTime.ts has the rules and reads Chinese: what is written in English is
 * turned into those words first, so there is one set of rules and one set of refusals.
 */

const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December']
const two = (n: number | string) => String(n).padStart(2, '0')
const sorted = (s: Set<number>) => [...s].sort((a, b) => a - b)
const nth = (n: number) => `${n}${n % 100 > 10 && n % 100 < 14 ? 'th' : ['th', 'st', 'nd', 'rd'][n % 10] ?? 'th'}`
const listed = (l: string[]) => (l.length < 2 ? l.join('') : `${l.slice(0, -1).join(', ')} and ${l.at(-1)}`)
/** 1, 2, 3, 5 → 「1 to 3 and 5」. */
function spans(list: number[], word: (n: number) => string = String): string {
    const out: number[][] = []
    for (const n of list) { const run = out.at(-1); if (run && run.at(-1) === n - 1) run.push(n); else out.push([n]) }
    return listed(out.flatMap((r) => (r.length > 2 ? [`${word(r[0]!)} to ${word(r.at(-1)!)}`] : r.map(word))))
}
const Up = (s: string) => s[0]!.toUpperCase() + s.slice(1)

function dayWords(c: Cron): string {
    const dom = sorted(c.day), dow = sorted(c.weekday), both = !c.dayAny && !c.weekdayAny, months = c.month.size < 12 ? spans(sorted(c.month), (m) => MONTHS[m - 1]!) : ''
    const every = both ? dom.length === 31 || dow.length === 7 : c.dayAny ? dow.length === 7 : dom.length === 31
    const week = dow.join() === '1,2,3,4,5' ? 'weekdays' : dow.join() === '0,6' ? 'weekends' : spans(dow, (d) => `${DAYS[d]!}s`), during = months ? ` in ${months}` : ''
    if (every) return `every day${during}`
    if (c.dayAny) return week + during
    const date = !months ? `monthly on the ${spans(dom, nth)}` : c.month.size === 1 ? `every year on ${months} ${spans(dom)}` : `every year on the ${spans(dom, nth)} of ${months}`
    return both ? `${date} and ${week}` : date
}

/** The day and the clock of one moment: Dec 25 18:00, Jan 15, 2028 09:00. */
export const dateInEnglish = (local: string, withYear: boolean) => `${MONTHS[Number(local.slice(5, 7)) - 1]!.slice(0, 3)} ${Number(local.slice(8, 10))}${withYear ? `, ${local.slice(0, 4)}` : ''} ${local.slice(11)}`
export function momentInEnglish(at: number, timezone: string, now: number, days: number): string {
    const t = instantToLocalTime(at, timezone), clock = t.slice(11), near = ({ '-1': 'yesterday', 0: 'today', 1: 'tomorrow' } as Record<number, string>)[days]
    if (near) return `${near} ${clock}`
    if (days > 0 && days < 7) return `${DAYS[new Date(`${t.slice(0, 10)}T00:00:00Z`).getUTCDay()]!.slice(0, 3)} ${clock}`
    return dateInEnglish(t, t.slice(0, 4) !== instantToLocalTime(now, timezone).slice(0, 4))
}

/** The same cases as scheduleWhen, which gives a line that can run. */
export function whenInEnglish(cron: string, c: Cron): string {
    const days = dayWords(c), prefix = days === 'every day' ? '' : `${days}, `
    const mins = sorted(c.minute), hours = sorted(c.hour), first = mins[0]!, last = mins.at(-1)!
    const clock = (h: number, m: number) => `${two(h)}:${two(m)}`, between = (from: number, to: number) => `, ${clock(from, first)} to ${clock(to, last)}`
    const all = hours.length === 24, row = hours.at(-1)! - hours[0]! === hours.length - 1, times = `${days === 'every day' ? 'daily' : days} at ${listed(hours.flatMap((h) => mins.map((m) => clock(h, m))))}`
    if (mins.length === 1) {
        const step = /^\S+\s+(?:\*|\d+-\d+)\/(\d+)\s/.exec(cron.trim())
        if (step && step[1] !== '1' && hours.length > 1) return Up(`${prefix}every ${step[1]} hours${hours[0] === 0 && hours.at(-1)! + Number(step[1]) > 23 ? (first ? `, starting at minute ${first}` : ', on the hour') : between(hours[0]!, hours.at(-1)!)}`)
        if (all) return Up(`${prefix}every hour${first ? ` at minute ${first}` : ', on the hour'}`)
        return Up(row && hours.length > 3 ? `${prefix}every hour${between(hours[0]!, hours.at(-1)!)}` : times)
    }
    const gap = mins[1]! - first, even = first === 0 && last + gap > 59 && mins.every((m, i) => m === i * gap), often = gap === 1 ? 'every minute' : `every ${gap} minutes`
    if (even && all) return Up(prefix + often)
    if (hours.length * mins.length <= 4) return Up(times)
    const at = even ? often : `every hour at minutes ${spans(mins)}`
    return Up(all ? prefix + at : row ? prefix + at + between(hours[0]!, hours.at(-1)!) : hours.length * mins.length <= 6 ? times : `${days} during hours ${spans(hours)}, ${at}`)
}

/* ---------------------------------------------------------- English → the words of scheduleTime */
const D = '(?:mon|tue(?:s)?|wed(?:nes)?|thu(?:rs|r)?|fri|sat(?:ur)?|sun)(?:day)?s?', M = '(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\\.?'
const AND = '\\s*(?:,\\s*and|,|and|&|to|through|-|–)\\s*', T = '\\d{1,2}:\\d{2}(?!\\d)', N = '\\d{1,2}(?:st|nd|rd|th)?(?![\\d:])'
const many = (x: string) => `${x}(?:${AND}${x})*`
const re = (s: string, flags = 'gi') => new RegExp(s, flags)
const WEEK = '日一二三四五六'
/** Each word of a list in Chinese, what joins them too. */
const joined = (list: string, one: string, word: (x: string) => string | number) => list.replace(re(one), (x) => String(word(x))).replace(/\s*(?:to|through|-|–)\s*/gi, ' 到 ').replace(/\s*(?:,\s*and|,|and|&)\s*/gi, '、')
const dayNo = (x: string) => ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'].indexOf(x.slice(0, 3).toLowerCase())
const monthNo = (x: string) => MONTHS.findIndex((m) => m.slice(0, 3).toLowerCase() === x.slice(0, 3).toLowerCase()) + 1
const week = (l: string) => joined(l, D, (x) => `周${WEEK[dayNo(x)]}`).replace(/ /g, ''), nums = (l: string) => joined(l, N, (x) => parseInt(x, 10)), months = (l: string) => joined(l, M, monthNo)
const NUMBER = ['one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve']
const at24 = (h: string, m: string | undefined, half: string) => `${Number(h) > 12 ? h : (Number(h) % 12) + (/^p/i.test(half) ? 12 : 0)}:${m ?? '00'}`
const ZONES: Record<string, string> = { beijing: '北京', china: '北京', shanghai: '北京', tokyo: '东京', japan: '东京', 'hong kong': '香港', taipei: '台北', singapore: '新加坡', seoul: '首尔', 'los angeles': '洛杉矶', pacific: '太平洋', 'new york': '纽约', eastern: '美东', chicago: '芝加哥', london: '伦敦', paris: '巴黎', berlin: '柏林', sydney: '悉尼' }

/** Only what says when is turned; the rest of the sentence stays as it is. A sentence with Chinese time words is left alone. */
export function fromEnglish(text: string): string {
    if (!/[a-z]/i.test(text) || /[每点]|小时|分钟|工作日|周末|[今明后昨]天|[今明昨]晚|\d\s*[月号日]/.test(text)) return text
    let t = text
    const put = (x: string, to: string | ((...m: string[]) => string)) => { t = t.replace(re(x), to as string) }
    // What the rules cannot do, in the words they refuse.
    put(`\\b(?:every|each)\\s+(?:other|second|(?:\\d+|two|three|four)(?:nd|rd|th)?)\\s+(?:day|week|month|year)s?\\b|\\b(?:bi-?weekly|fortnightly)\\b|\\b(?:twice|\\w+ times) a (?:day|week|month)\\b|\\bthe last day of (?:the|every|each) month\\b`, '每两周')
    put(`\\b(?:starting|from|beginning)\\s+(?:today|tomorrow)\\b`, '明天开始，')
    put(`\\b(?:except|excluding|but not|not)\\s+(?:on\\s+)?(?:(?:the\\s+)?weekends?|holidays|${D})\\b`, '除了周末')
    // The clock.
    put(`\\b(\\d{1,2})(?::(\\d{2}))?\\s*(to|until|-|–)\\s*(\\d{1,2})(?::(\\d{2}))?\\s*([ap])\\.?m\\b\\.?`, (_, h, m, to, h2, m2, p) => `${at24(h!, m, Number(h) % 12 < Number(h2) % 12 ? p! : 'a')} ${to} ${at24(h2!, m2, p!)}`)
    put(`\\b(\\d{1,2})(?::(\\d{2}))?\\s*([ap])\\.?m\\b\\.?`, (_, h, m, p) => at24(h!, m, p!))
    put(`\\b(at|to|until|from|and|day|days?,)\\s+(noon|midnight)\\b`, (_, a, w) => `${a} ${/noon/i.test(w!) ? '12:00' : '0:00'}`)
    put(`\\b(\\d{1,2})\\s*o['’]?clock\\b`, '$1:00')
    put(`\\bat\\s+(\\d{1,2})(?=\\s*(?:$|,|\\.(?!\\d)|and\\b|to\\b|on\\b|in the\\b|at night\\b|every\\b|each\\b|have\\b|ask\\b|let\\b|tell\\b|get\\b|[a-z]))(?!\\s*(?:minutes?|percent|a?p?m)\\b)`, 'at $1:00')
    put(`(${T})\\s+(?:in the (morning|afternoon|evening)|at (night))\\b`, (_, x, a, b) => `${/morning/i.test(a ?? b!) ? '早上' : /after/i.test(a ?? b!) ? '下午' : '晚上'} ${x}`)
    put(`\\b(?:between|from)\\s+(${T})\\s*(?:and|to|until|till|-|–)\\s*(${T})`, '$1 到 $2')
    put(`(${T})\\s*(?:to|until|till|through|-|–)\\s*(${T})`, '$1 到 $2')
    for (let i = 0; i < 3; i++) put(`(${T})\\s*(?:,\\s*and|,|and|&)\\s*(?:at\\s+)?(?=(?:早上|下午|晚上)?\\s*${T})`, '$1、')
    // Every few hours.
    put(`\\bevery\\s+half(?:\\s+an)?(?:\\s+|-)hour\\b`, '每 30 分钟')
    put(`\\b(?:every|each)\\s+(\\d+|${NUMBER.join('|')})[\\s-]*(hours?|hrs?|minutes?|mins?)\\b(?:,?\\s*(?:(on the hour)|(?:starting\\s+)?(?:at|from)\\s+minute\\s+(\\d{1,2})))?`, (_, n, unit, sharp, min) => `每 ${NUMBER.indexOf(n!.toLowerCase()) + 1 || n} ${/^h/i.test(unit!) ? '小时' : '分钟'}${sharp ? '，整点开始' : min ? `，${min} 分开始` : ''}`)
    put(`\\b(?:every|each)\\s+minute\\b`, '每 1 分钟')
    put(`\\b(?:(?:every|each)\\s+hour|hourly)\\b(?:,?\\s*(?:on the hour|at\\s+(?:minutes?\\s+|:)(\\d{1,2}(?:${AND}\\d{1,2}(?![\\d:]))*)))?`, (_, l) => `每小时${l ? ` ${joined(l, '\\d+', Number)} 分` : ''}`)
    // The days.
    put(`\\b(?:every|each)\\s+year\\s+on\\s+(?:the\\s+)?(${many(N)})\\s+of\\s+(${many(M)})(?![a-z])`, (_, d, m) => `每年 ${months(m!)} 月 ${nums(d!)} 日`)
    put(`\\b(?:(?:every|each)\\s+year\\s+on|every|each)\\s+(${M})\\s+(${many(N)})`, (_, m, d) => `每年 ${monthNo(m!)} 月 ${nums(d!)} 日`)
    put(`\\b(?:(?:every|each)\\s+month\\s+on|monthly\\s+on)\\s+(?:the\\s+|day\\s+)?(${many(N)})`, (_, d) => `每月 ${nums(d!)} 日`)
    put(`\\b(?:on\\s+)?the\\s+(${many(N)})\\s+(?:day\\s+)?of\\s+(?:every|each|the)\\s+month\\b`, (_, d) => `每月 ${nums(d!)} 日`)
    put(`\\b(?:(?:every|each)\\s+|on\\s+)?(?:weekdays|workdays|business days|working days)\\b|\\b(?:every|each)\\s+(?:weekday|workday|business day|working day)\\b`, '工作日')
    put(`\\b(?:every|each)\\s+weekend\\b|\\bon\\s+weekends\\b|\\bweekends(?=,?\\s*(?:at\\s+)?${T})`, '周末')
    put(`\\b(?:(?:every\\s+week|weekly)\\s+on|every|each)\\s+(${many(D)})\\b`, (_, l) => `每${week(l!)}`)
    put(`\\b(?:on\\s+)?((?:${D}${AND})*(?:mon|tues|wednes|thurs|fri|satur|sun)days)\\b`, (_, l) => `每${week(l!)}`)
    put(`\\b(?:every|each)\\s+(morning|afternoon|evening|night)\\b`, (_, p) => `每天${/morning/i.test(p!) ? '早上' : /after/i.test(p!) ? '下午' : '晚上'}`)
    put(`\\b(?:every|each)\\s+day\\b|\\beveryday\\b|^\\s*daily\\b|\\bdaily(?=\\s*(?:at\\b|,|$|\\d))`, '每天')
    put(`(每天|工作日|周末|每周[^\\s,]+)\\s+in\\s+(${many(M)})(?![a-z])`, (_, d, m) => `每年 ${months(m!)} 月的${/^每|^工/.test(d!) || d === '周末' ? d : ''}`)
    put('\\b(?:every|each)\\s+month\\b|\\bmonthly(?=\\s*(?:at\\b|,|$|\\d))', '每月')
    put('\\b(?:every|each)\\s+year\\b|\\byearly(?=\\s*(?:at\\b|,|$|\\d))', '每年')
    put('\\b(?:every|each)\\s+week\\b|\\bweekly(?=\\s*(?:at\\b|,|$|\\d))', '每周')
    // One day: only beside the clock, or it is about what to do.
    const near = { 'day after tomorrow': '后天', tomorrow: '明天', today: '今天', tonight: '今晚', yesterday: '昨天' } as Record<string, string>, NEAR = '(?:the\\s+)?(day after tomorrow|tomorrow|today|tonight|yesterday)', clock = `((?:早上|下午|晚上)?\\s*${T})`
    put(`\\b${NEAR}(?:\\s+(morning|afternoon|evening|night))?,?\\s+(?:at\\s+)?${clock}`, (_, d, p, c) => `${near[d!.toLowerCase()]}${p ? (/morning/i.test(p) ? '早上' : /after/i.test(p) ? '下午' : '晚上') : ''} ${c}`)
    put(`(?:\\bat\\s+)?${clock}\\s+${NEAR}\\b(?!['’])`, (_, c, d) => `${near[d!.toLowerCase()]} ${c}`)
    const date = (y: string | undefined, m: string, d: string) => `${y ? `${y} 年 ` : ''}${monthNo(m)} 月 ${parseInt(d, 10)} 日`
    put(`\\b(?:on\\s+)?(${M})\\s+(${N})(?:,?\\s+(\\d{4}))?,?\\s+(?:at\\s+)?${clock}`, (_, m, d, y, c) => `${date(y, m!, d!)} ${c}`)
    put(`\\b(?:on\\s+)?(?:the\\s+)?(${N})\\s+(?:of\\s+)?(${M})(?:,?\\s+(\\d{4}))?,?\\s+(?:at\\s+)?${clock}`, (_, d, m, y, c) => `${date(y, m!, d!)} ${c}`)
    put(`(?:\\bat\\s+)?${clock}\\s+on\\s+(${M})\\s+(${N})(?:,?\\s+(\\d{4}))?`, (_, c, m, d, y) => `${date(y, m!, d!)} ${c}`)
    put(`\\b(?:on\\s+)?(${D}),?\\s+(?:at\\s+)?(?=${T})`, (_, d) => `周${WEEK[dayNo(d!)]} `)
    put(`(${T})\\s+(?:in\\s+)?(?:(${Object.keys(ZONES).join('|')})\\s+time\\b|(?:[a-z]+\\s+time|[pmce][sd]?t|gmt|utc|bst|cet|jst|local time)\\b)`, (_, c, z) => `${c} ${z ? ZONES[z.toLowerCase()] : '当地'}时间`)
    put('^\\s*(?:only\\s+)?once(?:\\s+only)?\\s*,?', '只做一次，')
    // 「每天 at 9:00」: the small words between two of them.
    put(`\\b(?:at|on|from|and|by|around)\\s+(?=(?:早上|下午|晚上)?\\s*${T})`, '')
    put(`(${T}|[日天末一二三四五六])\\s*,?\\s+(?:at|on|from)\\s+(?=[每工周早下晚\\d])`, '$1 ')
    return t
}
/** The small words that may still stand around a time when nothing else is written. */
export const bareTime = (t: string) => t.replace(/\b(?:at|on|the|of|and|from|in|a|once|only|sharp|please|run|it)\b/gi, ' ')
/** 「have Mia check the numbers」 → 「check the numbers」. */
export function askedOf(task: string, name?: string): string {
    const v = task.replace(/^(?:please\s+)?(?:have|ask|tell|let|get|make)\s+/i, '')
    return name && v !== task && v.startsWith(name) ? v.slice(name.length).replace(/^\s*[,:]?\s*(?:to\s+)?/i, '') : task
}
