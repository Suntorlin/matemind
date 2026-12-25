import { instantToLocalTime, localTimeToInstant, nextTiming, parseCron, type Cron } from '@matemind/protocol/schedules'
import { inEnglish, t as words } from '@/i18n/runtime'
import { askedOf, bareTime, dateInEnglish, fromEnglish, momentInEnglish, whenInEnglish } from './scheduleEnglish'

/**
 * The time of a schedule in words, both ways. Every phrase scheduleWhen writes can be read again by readTiming, so a time
 * that is edited in place starts from words that work.
 */

const two = (n: number | string) => String(n).padStart(2, '0')
const WEEK = '日一二三四五六' // i18n: raw

export const localZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone || 'Asia/Shanghai'
const ZONE: Record<string, string> = {
    'Asia/Shanghai': '北京时间', 'Asia/Tokyo': '东京时间', 'Asia/Hong_Kong': '香港时间', 'Asia/Taipei': '台北时间', 'Asia/Singapore': '新加坡时间', 'Asia/Seoul': '首尔时间', // i18n: raw
    'America/Los_Angeles': '洛杉矶时间', 'America/New_York': '纽约时间', 'America/Chicago': '芝加哥时间', 'Europe/London': '伦敦时间', 'Europe/Paris': '巴黎时间', 'Europe/Berlin': '柏林时间', 'Australia/Sydney': '悉尼时间', UTC: '世界标准时间', // i18n: raw
}
/** 「东京时间」. A place without a name here gets the one of the system. */
export function zoneName(timezone: string): string {
    if (ZONE[timezone]) return words(ZONE[timezone])
    try { return new Intl.DateTimeFormat(inEnglish() ? 'en' : 'zh-CN', { timeZone: timezone, timeZoneName: 'long' }).formatToParts(0).find((p) => p.type === 'timeZoneName')?.value ?? timezone } catch { return timezone }
}
/** Its clock shows another time than the one here now. */
export const otherClock = (timezone: string | undefined, here = localZone(), now = Date.now()) => !!timezone && timezone !== here && instantToLocalTime(now, timezone) !== instantToLocalTime(now, here)
/** The zones to choose from: the one it has and the one of this device first. */
export const zoneChoices = (now: string, here = localZone()) => [...new Set([now, here, 'Asia/Shanghai', 'Asia/Tokyo', 'America/Los_Angeles', 'America/New_York', 'Europe/London', 'UTC'])]

const dayOf = (local: string) => Date.UTC(Number(local.slice(0, 4)), Number(local.slice(5, 7)) - 1, Number(local.slice(8, 10))) / 86_400_000
/** A moment on the clocks of a timezone: 今天 18:00, 明天 09:00, 周五 09:00, 1-15 09:00, 2028-01-15 09:00. */
export function momentWords(at: number, timezone: string, now = Date.now()): string {
    const t = instantToLocalTime(at, timezone), days = dayOf(t) - dayOf(instantToLocalTime(now, timezone)), clock = t.slice(11)
    if (inEnglish()) return momentInEnglish(at, timezone, now, days)
    const near = ({ '-1': '昨天', 0: '今天', 1: '明天', 2: '后天' } as Record<number, string>)[days]
    if (near) return `${near} ${clock}`
    if (days > 0 && days < 7) return `周${WEEK[new Date(dayOf(t) * 86_400_000).getUTCDay()]} ${clock}`
    return `${t.slice(0, 4) === instantToLocalTime(now, timezone).slice(0, 4) ? '' : `${t.slice(0, 4)}-`}${t.slice(5, 10)} ${clock}`
}
/** The next run on the clock of the schedule, and on the clock of the user when that one shows something else. */
export function nextWords(at: number, timezone: string, now = Date.now(), here = localZone()): string {
    if (at <= now) return '马上'
    const there = momentWords(at, timezone, now), mine = instantToLocalTime(at, here) === instantToLocalTime(at, timezone) ? '' : momentWords(at, here, now)
    return mine ? `${there}（你这里 ${mine}）` : there
}

/** 1, 2, 3, 5 → 「1 到 3、5」. */
function spans(list: number[], word: (n: number) => string = String): string {
    const out: number[][] = []
    for (const n of list) { const run = out.at(-1); if (run && run.at(-1) === n - 1) run.push(n); else out.push([n]) }
    return out.flatMap((r) => (r.length > 2 ? [`${word(r[0]!)} 到 ${word(r.at(-1)!)}`] : r.map(word))).join('、')
}
const sorted = (s: Set<number>) => [...s].sort((a, b) => a - b)
const inRow = (l: number[]) => l.at(-1)! - l[0]! === l.length - 1

/** 每天, 工作日, 每周一、周四, 每月 1、15 日, 每年 12 月 21、22 日. Both a date and a weekday: cron runs on either. */
function dayWords(c: Cron): string {
    const dom = sorted(c.day), dow = sorted(c.weekday), both = !c.dayAny && !c.weekdayAny
    const every = both ? dom.length === 31 || dow.length === 7 : c.dayAny ? dow.length === 7 : dom.length === 31
    const week = dow.join() === '1,2,3,4,5' ? '工作日' : dow.join() === '0,6' ? '周末' : `每${spans(dow, (d) => `周${WEEK[d]}`).replace(/ 到 /g, '到')}`
    const year = c.month.size < 12 ? `每年 ${spans(sorted(c.month))} 月` : ''
    if (every) return year ? `${year}每天` : '每天'
    if (c.dayAny) return year ? `${year}的${week}` : week
    return `${year ? `${year} ` : '每月 '}${spans(dom)} 日${both ? `和${week}` : ''}`
}

/** What stands in front of the date of a schedule that runs only once. */
export const ONCE = /^(?:只做一次|Once) · /

/** For a line that no clock can follow. The hub refuses these, so only an old row can have one. */
const UNREAD = '时间没看懂，重新写一个'

/**
 * A cron line in words, never the raw cron (it read 「每天 10 (every 3rd hour) * * *」 on screen):
 * minute 10 / every 3rd hour → 每 3 小时一次，10 分开始; every 15th minute → 每 15 分钟一次;
 * 0 9,18 → 每天 09:00、18:00; 30 9 on 1-5 → 工作日 09:30; 0 9 21,22 12 * → 每年 12 月 21、22 日 09:00.
 * 「09:00 到 17:30」 names the first and the last run. Every line that can run gets words.
 */
export function scheduleWhen(cron: string, timezone = localZone()): string {
    const once = cron.match(/^@once\s+(.+)$/)
    if (once) {
        const at = localTimeToInstant(once[1]!, timezone) ?? new Date(once[1]!).getTime()
        if (Number.isNaN(at)) return '只做一次'
        if (inEnglish()) return `Once · ${dateInEnglish(instantToLocalTime(at, timezone), instantToLocalTime(at, timezone).slice(0, 4) !== instantToLocalTime(Date.now(), timezone).slice(0, 4))}`
        const t = instantToLocalTime(at, timezone), year = t.slice(0, 4) === instantToLocalTime(Date.now(), timezone).slice(0, 4) ? '' : `${t.slice(0, 4)}-`
        return `只做一次 · ${year}${t.slice(5, 10)} ${t.slice(11)}`
    }
    if (cron.startsWith('@')) return ({ '@daily': '每天 00:00', '@hourly': '每小时整点', '@weekly': '每周日 00:00', '@monthly': '每月 1 日 00:00', '@yearly': '每年 1 月 1 日 00:00' } as Record<string, string>)[cron] ?? UNREAD
    let c: Cron
    try { c = parseCron(cron) } catch { return UNREAD }
    if (inEnglish()) return whenInEnglish(cron, c)
    const days = dayWords(c), prefix = days === '每天' ? '' : `${days}，`
    const mins = sorted(c.minute), hours = sorted(c.hour), first = mins[0]!, last = mins.at(-1)!
    const clock = (h: number, m: number) => `${two(h)}:${two(m)}`, between = (from: number, to: number) => `，${clock(from, first)} 到 ${clock(to, last)}`
    const all = hours.length === 24, row = inRow(hours), times = `${days} ${hours.flatMap((h) => mins.map((m) => clock(h, m))).join('、')}`
    if (mins.length === 1) {
        // Every N hours, starting at minute M.
        const step = /^\S+\s+(?:\*|\d+-\d+)\/(\d+)\s/.exec(cron.trim())
        if (step && step[1] !== '1' && hours.length > 1) return `${prefix}每 ${step[1]} 小时一次${hours[0]! < Number(step[1]) && hours.at(-1)! + Number(step[1]) > 23 && hours[0] === 0 ? `，${first ? `${first} 分` : '整点'}开始` : between(hours[0]!, hours.at(-1)!)}`
        if (all) return `${prefix}每小时${first ? ` ${first} 分` : '整点'}`
        return row && hours.length > 3 ? `${prefix}每小时一次${between(hours[0]!, hours.at(-1)!)}` : times
    }
    const gap = mins[1]! - first, even = first === 0 && last + gap > 59 && mins.every((m, i) => m === i * gap)
    const often = gap === 1 ? '每分钟一次' : `每 ${gap} 分钟一次`
    if (even && all) return `${prefix}${often}`
    if (hours.length * mins.length <= 4) return times
    if (even && row) return `${prefix}${often}${between(hours[0]!, hours.at(-1)!)}`
    const at = even ? often : `每小时 ${spans(mins)} 分`
    return all ? `${prefix}${at}` : row ? `${prefix}${at}${between(hours[0]!, hours.at(-1)!)}` : hours.length * mins.length <= 6 ? times : `${days} ${spans(hours)} 点，${at}`
}

/* ------------------------------------------------------------- words → time */
const DIGIT: Record<string, number> = { 零: 0, 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 }
const number = (n: string) => { const [a, b] = n.split('十'); return b === undefined ? DIGIT[n]! : (a ? DIGIT[a]! : 1) * 10 + (b ? DIGIT[b]! : 0) } // i18n: raw
/** 「九点」「十一点半」「二十点」「三个小时」 → 「9点」「11点半」「20点」「3个小时」. 「每周二十点」 is Tuesday, 10. */
export const digits = (t: string) => t
    .replace(/[０-９]/g, (c) => String(c.charCodeAt(0) - 0xff10)).replace(/：/g, ':')
    .replace(/(?:(?<![周期拜])二)?十[一二三四五六七八九]?(?=\s*(?:点|个?小时|分钟|号|日|月))|(?<![周期拜]|[周期拜]天)[零一二两三四五六七八九](?=\s*(?:点|个?小时|分钟|号|月))/g, (n) => String(number(n)))
    .replace(/(点\s*)([二三四五]?十[一二三四五六七八九]?)(?=\s*分)/g, (_, a: string, n: string) => a + number(n))

const PART = '(?:凌晨|早上|早晨|清晨|上午|中午|下午|傍晚|晚上|夜里|半夜|每晚|每早|(?<![今明昨每])[早晚](?=\\s*\\d))' // i18n: raw
/** One clock time. 「9 点 3 个」 is nine o'clock and three of something. */
const MARK = `(?::\\s*(\\d{2})(?!\\d)|点(?:\\s*(半|一刻|三刻|\\d{1,2}(?:\\s*分)?(?!\\d|\\s*[个条篇份次件张位家点]))|整)?)` // i18n: raw
const CLOCK = `(?:(${PART})\\s*)?(\\d{1,2})\\s*${MARK}`
const CLOCKS = new RegExp(`${CLOCK}(?:\\s*(?:[、,，和及]|还有)\\s*${CLOCK})*`)
/** 「9 点到 18 点」「9-18 点」「9:00 到 17:30」. */
const RANGE = `(?:从\\s*)?(?:(${PART})\\s*)?(\\d{1,2})\\s*${MARK}?\\s*(?:到|至|-|~|—)\\s*${CLOCK}` // i18n: raw
const DAYS = `(?:(?:周|星期|礼拜)?[一二三四五六日天](?!点))` // i18n: raw
const WEEKLY = new RegExp(`每个?(?:周|星期|礼拜)\\s*(${DAYS}(?:\\s*(?:[、,，和及]|到|至|-)?\\s*${DAYS})*)`, 'g')
/** 「1、15」「1 到 7」, not the hour that comes next. */
const NUMS = '\\d{1,2}(?:\\s*[号日])?(?:\\s*(?:[、,，和]|到|至|-)\\s*\\d{1,2}(?:\\s*[号日])?)*(?!\\s*[点:]|\\d)' // i18n: raw
const MONTHLY = new RegExp(`每个?月\\s*(${NUMS})`, 'g')
const YEARLY = new RegExp(`每年\\s*(\\d{1,2}(?:\\s*(?:[、,，和]|到|至|-)\\s*\\d{1,2})*)\\s*月\\s*(?:(${NUMS})|的?(?=\\s*(?:每|工作日|周末)))`, 'g')
const DATE = /(?:(\d{4})\s*[-/年]\s*)?(\d{1,2})\s*(?:月\s*(\d{1,2})\s*[号日]?|[-/]\s*(\d{1,2})(?!\d))/
const STEP = /每隔?\s*(\d+|半)\s*个?\s*(小时|分钟)(?:\s*一次)?(?:\s*[，,]?\s*(?:(整点)|(\d{1,2})\s*分)\s*开始)?/
const HOURLY = /每个?小时(?:\s*一次)?(?:\s*(?:整点|(\d{1,2}(?:\s*(?:[、,，和]|到)\s*\d{1,2})*)\s*分(?!钟)))?/
/** 「周末不做」「除了周末」: a cron line of ours cannot say it, and without it the time is another one. */
const SKIPS = /除(?:了|去|开)?\s*(?:每|周|星期|礼拜|工作日|节假日|假期|\d)|(?:周[一二三四五六日天末]|(?:星期|礼拜)[一二三四五六日天]|工作日|节假日|假期|假日)\s*(?:都|就|则)?\s*(?:除外|以外|之外|跳过|休息|不(?:用|要|需要)?\s*(?:做|跑|发|看|执行|提醒|算)?\s*(?:[，,。；;）)]|$))/

export type Timing = { cron: string; words: string } | { error: string }
/** from, to: where the time stands in the sentence. inner: words inside of it that are not about time; left: all words that are not. */
type Found = { cron: string; from: number; to: number; inner: string; left: string } | { error: string }
type Span = { from: number; to: number }

const KNOWN = '现在只认每天、工作日、每周几、每月几号、每年几月几号、每几小时，或者一个日期'

const hourOf = (part: string, h: number) => ((/下午|傍晚|晚|夜/.test(part) && h < 12 && !(/夜/.test(part) && h < 6)) || (part === '中午' && h < 3) ? h + 12 : h) // i18n: raw
const minuteOf = (colon?: string, word?: string) => (colon ? Number(colon) : word === '半' ? 30 : word === '一刻' ? 15 : word === '三刻' ? 45 : word ? parseInt(word, 10) : 0) // i18n: raw
/** 「1、15」「1 到 7」 → the numbers. Null = 「7 到 1」. */
function numbers(text: string): number[] | null {
    const set = new Set<number>()
    for (const [, a, b] of text.matchAll(/(\d+)(?:\s*[号日])?(?:\s*(?:到|至|-)\s*(\d+))?/g)) {
        if (b !== undefined && Number(b) < Number(a)) return null
        for (let n = Number(a); n <= Number(b ?? a); n++) set.add(n)
    }
    return sorted(set)
}

type Day = Span & { kind: 'week' | 'month' | 'year' | 'daily'; days: string | { error: string } }
/** Every word that says on which days. days: the last three fields of the cron. */
function dayMatches(t: string): Day[] {
    const all = (re: RegExp, kind: Day['kind'], days: (m: RegExpMatchArray) => Day['days']) => [...t.matchAll(re)].map((m) => ({ kind, from: m.index!, to: m.index! + m[0].length, days: days(m) }))
    const list = (text: string, max: number, what: string) => { const l = numbers(text); return l && l.every((n) => n >= 1 && n <= max) ? l.join(',') : { error: what } }
    return [
        ...all(/每个?工作日|工作日|(?:每?周|每?星期)一\s*(?:到|至|-)\s*(?:周|星期)?五/g, 'week', () => '* * 1-5'),
        ...all(/每?个?周末/g, 'week', () => '* * 0,6'),
        ...all(WEEKLY, 'week', (m) => {
            const said = m[1]!.replace(/周|星期|礼拜|\s/g, ''), set = new Set<number>(), at = (c: string) => (c === '天' ? 0 : WEEK.indexOf(c)) // i18n: raw
            for (let i = 0; i < said.length; i++) {
                if (/[到至-]/.test(said[i]!)) { for (let d = at(said[i - 1]!) + 1, end = at(said[i + 1]!) || 7; d <= end; d++) set.add(d % 7) } else if (at(said[i]!) >= 0) set.add(at(said[i]!))
            }
            return `* * ${set.size === 7 ? '*' : sorted(set).join(',')}`
        }),
        ...all(MONTHLY, 'month', (m) => { const d = list(m[1]!, 31, '一个月没有这一天'); return typeof d === 'string' ? `${d} * *` : d }),
        ...all(YEARLY, 'year', (m) => {
            const mon = list(m[1]!, 12, '一年只有 12 个月'), dom = m[2] ? list(m[2], 31, '一个月没有这一天') : '*'
            return typeof mon !== 'string' ? mon : typeof dom !== 'string' ? dom : `${dom} ${mon} *`
        }),
        ...all(/每天|每日|天天|每晚|每早/g, 'daily', () => '* * *'),
    ]
}

/** Words that stand between the parts of a time and change nothing. */
const FILL = new RegExp(`只做一次|只一次|一次|准时|整点|的时候|之间|期间|[\\s，,、。；;（）()和及的在从内里整都做请钟]`, 'g')
const without = (t: string, spans: Span[], a = 0, b = t.length) => [...t].map((c, i) => (i < a || i >= b || spans.some((s) => i >= s.from && i < s.to) ? ' ' : c)).join('').replace(FILL, '')
const ZONED = new RegExp(`(${[...Object.values(ZONE).map((z) => z.slice(0, -2)), '美西', '美东', '太平洋', '当地', '本地'].join('|')})时间`, 'g') // i18n: raw

/** The time in a sentence, and where it stands in it. What it would get wrong it refuses: a wrong time is worse than none. */
function find(t: string, timezone: string, now: number): Found {
    // Offsets below count UTF-16 units, as the matches do.
    t = t.replace(/[\ud800-\udbff][\udc00-\udfff]/g, '  ')
    if (/(?:今天|明天|后天|周[一二三四五六日天]|[号日])\s*(?:开始|起)(?:，|,|\s|每)/.test(t) || /隔周|隔天|每两周|每隔?\s*\d+\s*(?:天|周|个?星期|个?月|年)|每(?:周|星期|月|天|日|年)\s*\d+\s*次|最后一天|月底/.test(t)) return { error: KNOWN }
    if (SKIPS.test(t)) return { error: '还不能跳过某几天。写要做的那几天，比如「每周一到周六 9 点」' }
    const step = STEP.exec(t), hourly = step ? null : HOURLY.exec(t), often = step ?? hourly, m = CLOCKS.exec(t), anchor = often ?? m
    const all = dayMatches(t)
    if (/每年/.test(t) && !all.some((d) => d.kind === 'year')) return { error: '还差几月几号，写成「每年 12 月 25 日 9 点」这样' }
    const known = (kind: Day['kind'], word: RegExp) => word.test(t) && !all.some((d) => d.kind === kind)
    if (known('week', /每个?(?:周|星期|礼拜)/) && !often) return { error: '还差周几，写成「每周一 9 点」这样' }
    if (known('month', /每个?月/) && !often && !all.some((d) => d.kind === 'year')) return { error: '还差几号，写成「每月 1 号 9 点」这样' }
    if (!anchor) return { error: '没看出几点，写成「每天 9 点」这样' }
    let core: Span = { from: anchor.index, to: anchor.index + anchor[0].length }
    const gap = (d: Span, c: Span) => without(t, all, Math.min(d.to, c.to), Math.max(d.from, c.from))

    // The hours of 每几小时: a range right before or right after it. Another one is about something else.
    let range: { a: number; b: number; from: number; to: number } | null = null
    if (often) {
        for (const r of t.matchAll(new RegExp(RANGE, 'g'))) {
            const at = { from: r.index!, to: r.index! + r[0].length }
            if (gap(at, core)) continue
            const p1 = r[1] ?? '', h1 = hourOf(p1, Number(r[2])), h2 = hourOf(r[5] ?? (p1 === '中午' ? '下午' : p1), Number(r[6])), m1 = minuteOf(r[3], r[4]), m2 = minuteOf(r[7], r[8]) // i18n: raw
            if (h1 > 23 || h2 > 23 || m1 > 59 || m2 > 59) return { error: '没有这个钟点' }
            if (h1 * 60 + m1 >= h2 * 60 + m2) return { error: '开始要比结束早，还不能跨过半夜' }
            range = { a: h1 * 60 + m1, b: h2 * 60 + m2, ...at }
            core = { from: Math.min(core.from, at.from), to: Math.max(core.to, at.to) }
            break
        }
        // 「9 点开始，每小时」: until when is not said, and all day is not what it says.
        if (!range) for (const c of t.matchAll(new RegExp(`${CLOCK}\\s*(?:开始|起|以后|之后|后)?`, 'g'))) if (!without(t, all, c.index! + c[0].length, core.from) && c.index! < core.from) return { error: '还差做到几点，写成「9 点到 18 点，每小时」这样' }
    }

    // Which of the words says the days: the ones that touch the time, 每天 last (「工作日每天 9 点」). Else the ones before it, with 每 first.
    const near = all.filter((d) => !gap(d, core)), said = near.filter((d) => d.kind !== 'daily'), kinds = new Set(said.map((d) => d.kind))
    const dist = (d: Day) => (d.to <= core.from ? core.from - d.to : 10_000 + d.from), far = all.filter((d) => !near.includes(d)).sort((a, b) => Number(t[b.from] === '每') - Number(t[a.from] === '每') || dist(a) - dist(b)) // i18n: raw
    const year = said.find((d) => d.kind === 'year' && typeof d.days === 'string' && d.days.startsWith('* '))
    if (kinds.size > (year ? 2 : 1) || (kinds.size === 1 && said.some((d) => said.some((e) => e.from >= d.to)))) return { error: '一个定时只能写一种日子，别的另建一个' }
    // 「明天 9 点看每天的数据」: a word after the time that does not touch it is part of what to do.
    const day = said.find((d) => d !== year) ?? year ?? near[0] ?? far.find((d) => d.to <= core.from)
    if (day && typeof day.days !== 'string') return day.days
    let which = (day?.days as string | undefined) ?? '* * *'
    if (year && day && day !== year) which = which.replace(/^(\S+) \*/, `$1 ${(year.days as string).split(' ')[1]}`)
    const used: Span[] = [core, ...near, ...(day ? [day] : [])]
    // 「每天晚上让他 8 点看」: the part of the day stands with the day, not with the hour.
    const lead = day && day.to <= core.from ? new RegExp(`^\\s*(${PART})(?!\\s*的)`).exec(t.slice(day.to, core.from)) : null
    if (lead) {
        if (often && !range) return { error: '还差几点到几点，写成「9 点到 12 点，每小时」这样' }
        used.push({ from: day!.to, to: day!.to + lead[0].length })
    }
    const end = (cron: string, extra: Span[] = []): Found => {
        const spans = [...used, ...extra], from = Math.min(...spans.map((s) => s.from)), to = Math.max(...spans.map((s) => s.to))
        // 「每天北京时间 9 点」: the clock is chosen next to the time. Another one than that would move it without a word.
        for (const z of t.matchAll(ZONED)) {
            const at = { from: z.index!, to: z.index! + z[0].length }
            if (at.from >= from && at.to <= to ? false : !!without(t, spans, Math.min(at.to, to), Math.max(at.from, from))) continue
            const place = `${z[1]}时间` // i18n: raw
            if (words(place) !== zoneName(timezone)) return { error: `这里按${zoneName(timezone)}算。先写钟点，哪里的时间点开以后选` }
            spans.push(at)
        }
        // A second time with days of its own, after the first.
        if (new RegExp(`^\\s*[、,，;；和及]\\s*(?:每[^，,。]{1,8}?|工作日|周末)\\s*${CLOCK}`).test(t.slice(to))) return { error: '几个时间不一样的，分开建' }
        return { cron, from, to, inner: without(t, spans, from, to) ? [...t.slice(from, to)].map((c, i) => (spans.some((s) => i + from >= s.from && i + from < s.to) ? '' : c)).join('') : '', left: without(t, spans) }
    }

    if (often) {
        const start = range ? range.a % 60 : 0, a = range ? Math.floor(range.a / 60) : 0
        const hours = (mins: number[]): string | { error: string } => {
            if (!range) return '*'
            const h2 = Math.floor(range.b / 60), m2 = range.b % 60, first = mins[0]!, last = mins.at(-1)!
            if (start > first || (m2 >= first && m2 < last)) return { error: `每次要能对上，写成「${a}:${two(first)} 到 ${m2 < last ? h2 - 1 : h2}:${two(last)}」这样` }
            const b = m2 >= last ? h2 : h2 - 1
            return a === b ? `${a}` : `${a}-${b}`
        }
        const put = (mins: number[], field: string, every = 0) => { const h = hours(mins); return typeof h !== 'string' ? h : end(`${field} ${h}${every ? `/${every}` : ''} ${which}`) }
        if (hourly) {
            const mins = hourly[1] ? numbers(hourly[1]) : [start]
            return !mins || mins.some((x) => x > 59) ? { error: '一小时只有 60 分' } : put(mins, mins.join(','))
        }
        const half = step![1] === '半', n = half ? 30 : Number(step![1]), min = Number(step![4] ?? start) // i18n: raw
        if (half || step![2] === '分钟') { // i18n: raw
            if (n === 60) return put([start], `${start}`)
            return n < 5 ? { error: '最短隔 5 分钟' } : 60 % n ? { error: '分钟只能写 5、10、15、20、30' } : put(Array.from({ length: 60 / n }, (_, i) => i * n), `*/${n}`)
        }
        if (min > 59) return { error: '没有这个钟点' }
        if (n === 1) return put([min], `${min}`)
        if (!n || n > 12 || 24 % n) return { error: '小时只能写 1、2、3、4、6、8、12' }
        return put([min], `${min}`, n)
    }

    if (/^\s*(?:到|至|-|~)\s*\d/.test(t.slice(core.to))) return { error: '要写几个钟点，不能写一段时间' }
    const clocks: [number, number][] = [], before = t.slice(0, core.from)
    let part = lead?.[1] ?? (/每晚/.test(before) ? '晚上' : '') // i18n: raw
    for (const c of m![0].matchAll(new RegExp(CLOCK, 'g'))) {
        part = c[1] ?? part
        if (/晚|夜|凌晨/.test(part) && Number(c[2]) === 12) return { error: '半夜 12 点请写成 0 点' }
        const h = hourOf(part, Number(c[2])), min = minuteOf(c[3], c[4])
        if (h > 23 || min > 59) return { error: '没有这个钟点' }
        clocks.push([h, min])
    }
    if (/(?:昨天|昨日|昨晚|前天|上周[一二三四五六日天]?|上个月)的?\s*$/.test(before)) return { error: '这个时间已经过了。要每天做，写成「每天 9 点」' }
    // A repeating word wins: 「总结今天的进展，每天 18 点」 repeats.
    if (!day) {
        const date = DATE.exec(before), word = /(大后天|今天|今晚|明天|明早|明晚|后天)/.exec(before), at = date ?? word
        if (at) {
            const made = clocks.length > 1 ? { error: '只做一次的，只能写一个钟点' } : one(date, word?.[1], clocks[0]!, timezone, now)
            return typeof made === 'string' ? end(made, [{ from: at.index, to: at.index + at[0].length }]) : made
        }
        if (/周|星期|礼拜/.test(before)) return { error: '是每周都做，写「每周一 9 点」；只做一次，写日期' }
        if (/\d\s*[号日]\s*$/.test(before)) return { error: '还差几月，写成「12 月 25 日 9 点」这样' }
    }
    // One cron line has the same minutes in every hour: 9:00、9:30 fits, 9:00、18:30 does not.
    const hs = sorted(new Set(clocks.map(([h]) => h))), ms = sorted(new Set(clocks.map(([, x]) => x)))
    if (new Set(clocks.map((c) => c.join(':'))).size !== hs.length * ms.length) return { error: '几个钟点的分钟要一样，比如 9:30、18:30' }
    return end(`${ms.join(',')} ${hs.join(',')} ${which}`)
}

/** One date. Without a year it is the next one; one that was just over is refused, not moved a year. */
function one(date: RegExpExecArray | null, near: string | undefined, [h, min]: [number, number], timezone: string, now: number): string | { error: string } {
    const today = instantToLocalTime(now, timezone), clock = `T${two(h < 12 && /今晚|明晚/.test(near ?? '') ? h + 12 : h)}:${two(min)}`
    let at: number | null
    if (date) {
        const day = (y: number) => localTimeToInstant(`${y}-${two(date[2]!)}-${two(date[3] ?? date[4]!)}${clock}`, timezone), y = Number(date[1] ?? today.slice(0, 4))
        at = day(y)
        if (!date[1] && (at === null || now - at > 90 * 86_400_000)) at = day(y + 1)
    } else {
        const n = near === '大后天' ? 3 : near === '后天' ? 2 : /明/.test(near!) ? 1 : 0 // i18n: raw
        at = localTimeToInstant(new Date((dayOf(today) + n) * 86_400_000).toISOString().slice(0, 10) + clock, timezone)
    }
    if (at === null) return { error: '没有这一天' }
    return at <= now ? { error: '这个时间已经过了' } : `@once ${new Date(at).toISOString()}`
}

const RAW = /^[\d*,/-]+(?:\s+[\d*,/-]+){4}$/
/** Two runs less than 5 minutes apart, also over the end of an hour. */
function tooOften(c: Cron): boolean {
    const m = sorted(c.minute), hours = sorted(c.hour)
    return m.some((x, i) => i > 0 && x - m[i - 1]! < 5) || (hours.some((h) => c.hour.has((h + 1) % 24)) && m[0]! + 60 - m.at(-1)! < 5)
}
const said = (cron: string, timezone: string, now: number): Timing => (nextTiming(cron, timezone, now) === null ? { error: '没有这样的日子' } : { cron, words: scheduleWhen(cron, timezone).replace(ONCE, '') })

/** Only a time: 「每周一、周四 9 点」「每月 1 号 9:30」「每 3 小时」「9 点到 18 点，每小时」「明天 9 点」「12-25 18:00」, or five cron fields. A word it does not know is refused, not left out. */
export function readTiming(text: string, timezone = localZone(), now = Date.now()): Timing {
    const english = fromEnglish(text), t = digits(english === text ? text : bareTime(english)).trim()
    if (RAW.test(t)) {
        try { if (tooOften(parseCron(t))) return { error: '最短隔 5 分钟' } } catch { return { error: '这个时间没看懂' } }
        return said(t.replace(/\s+/g, ' '), timezone, now)
    }
    const f = find(t, timezone, now)
    if ('error' in f) return f
    if (new RegExp(CLOCK).test(f.left)) return { error: '几个钟点写成「每天 9 点、18 点」；日子也不一样的，分开建' }
    return f.left ? { error: `没看懂「${f.left.slice(0, 12)}」，这里只写时间` } : said(f.cron, timezone, now)
}

/** The first line says when, who and what; the lines under it are more of what. */
export function readRequest(text: string, people: { id: string; name: string }[], timezone = localZone(), now = Date.now()): { employeeId: string | null; task: string; timing: Timing } {
    const lines = text.trim().split('\n'), first = digits(fromEnglish(lines[0]!)), rest = lines.slice(1).join('\n').trimEnd()
    const byLength = [...people].sort((a, b) => b.name.length - a.name.length), who = byLength.find((e) => lines[0]!.includes(e.name)) ?? byLength.find((e) => rest.includes(e.name))
    const found = find(first, timezone, now), timing = 'error' in found ? found : said(found.cron, timezone, now)
    const clean = (s: string) => {
        let v = s.replace(/^[，,、。；;\s]+/, '').replace(/^(?:的时候)?(?:让|叫|请|由)\s*/, '')
        if (who && v.startsWith(who.name)) v = v.slice(who.name.length)
        v = askedOf(v, who?.name)
        return v.replace(/^[，,、\s]+/, '').replace(/[，,、\s]+$/, '')
    }
    const task = 'error' in found ? clean(first) : clean(found.inner) + clean(first.slice(found.to)) || clean(first.slice(0, found.from))
    return { employeeId: who?.id ?? null, task: [task, rest].filter((x) => x.trim()).join('\n'), timing }
}
