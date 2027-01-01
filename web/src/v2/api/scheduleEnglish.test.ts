import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { setWords } from '@/i18n/runtime'
import { fromEnglish } from './scheduleEnglish'
import { momentWords, ONCE, readRequest, readTiming, scheduleWhen } from './scheduleTime'

const TOKYO = 'Asia/Tokyo', NOW = Date.parse('2026-12-23T01:00:00Z') // Wednesday, 10:00 in Tokyo
const cron = (text: string) => { const t = readTiming(text, TOKYO, NOW); return 'error' in t ? `!${t.error}` : t.cron }

describe('a schedule in English', () => {
    // The page writes the year of a date that is not in this year, by the clock of the machine. Here that clock stands at NOW.
    beforeAll(() => { vi.useFakeTimers({ toFake: ['Date'], now: NOW }); setWords({}) }); afterAll(() => { vi.useRealTimers(); setWords(null) })
    it('reads what people write', () => {
        const wrong = ([
            ['every day at 9', '0 9 * * *'], ['Every day at 9am', '0 9 * * *'], ['daily at 9:30', '30 9 * * *'], ['9am', '0 9 * * *'], ['every day at noon', '0 12 * * *'], ['every day at 12am', '0 0 * * *'], ['every evening at 8', '0 20 * * *'], ['every morning at 9', '0 9 * * *'], ['every day at 9 in the evening', '0 21 * * *'],
            ['every day at 9:00 and 18:00', '0 9,18 * * *'], ['every day at 9am, 1pm and 6pm', '0 9,13,18 * * *'], ['weekdays at 6:30 pm', '30 18 * * 1-5'], ['every weekday at 18:30', '30 18 * * 1-5'], ['Monday to Friday at 9', '!'], ['every Monday to Friday at 9', '0 9 * * 1-5'], ['every Monday at 10:30', '30 10 * * 1'], ['Mondays and Thursdays at 9am', '0 9 * * 1,4'], ['every Mon, Wed and Fri at 9:00', '0 9 * * 1,3,5'], ['weekly on Tuesday at 9', '0 9 * * 2'], ['on weekends at 9:00', '0 9 * * 0,6'],
            ['every month on the 1st at 9:00', '0 9 1 * *'], ['on the 1st and 15th of every month at 9:30', '30 9 1,15 * *'], ['every year on December 25 at 9', '0 9 25 12 *'], ['every hour', '0 * * * *'], ['hourly', '0 * * * *'], ['every 3 hours', '0 */3 * * *'], ['every three hours', '0 */3 * * *'], ['every 15 minutes', '*/15 * * * *'], ['every half hour', '*/30 * * * *'], ['every hour from 9am to 6pm', '0 9-18 * * *'], ['every hour, 9 to 6pm', '0 9-18 * * *'], ['every weekday, every 2 hours, 9:00 to 17:00', '0 9-17/2 * * 1-5'],
            ['tomorrow at 9', '@once 2026-12-24T00:00:00.000Z'], ['tonight at 8', '@once 2026-12-23T11:00:00.000Z'], ['Dec 25 at 6pm', '@once 2026-12-25T09:00:00.000Z'], ['25 December 18:00', '@once 2026-12-25T09:00:00.000Z'], ['January 5, 2027 at 9am', '@once 2027-01-05T00:00:00.000Z'], ['0 9 * * 1', '0 9 * * 1'], ['每天 9 点', '0 9 * * *'],
        ] as const).filter(([t, want]) => (want === '!' ? !cron(t).startsWith('!') : cron(t) !== want)).map(([t, want]) => [t, want, cron(t), fromEnglish(t)])
        expect(wrong).toEqual([])
    })
    it('refuses what it would get wrong', () => {
        for (const t of ['every other day at 9', 'biweekly on Monday at 9', 'every day at 9 except weekends', 'every day at 25:00', 'every day', 'Friday at 9', 'every day at 9 Berlin time', 'every day at 9am PST', 'yesterday at 9', 'every 5 hours', 'every 2 minutes', 'every month at 9', 'every day at 9 check comments', 'starting tomorrow, every day at 9']) expect([t, cron(t)]).toEqual([t, expect.stringMatching(/^!/)])
    })
    it('every phrase the page shows can be read again', () => {
        const said = ['5 9 * * *', '0 10,20 * * *', '0 9-23/2 * * *', '10 */3 * * *', '0 */3 * * *', '15 * * * *', '30 0,12 * * *', '15 9 * * 1', '30 8 * * 1,4', '0 9 * * 1,2,3,4', '0 9 1 * *', '0 9 1,15 * *', '0 9 1,2,3,4 * *', '*/15 * * * *', '30 18 * * 1-5', '0 9 * * 0,6', '5 * * * 1', '0 */2 * * 1-5', '0 9 21,22 12 *', '0 9 1 1 *', '30 9 1 3,6,9,12 *', '0 9 * 1 *', '0 9 * 12 1', '0 9-18 * * *', '*/15 9-17 * * *', '0,30 9 * * *', '10,40 * * * *', '5,35 9-17 * * *', '30 9-17 * * 1-5', '0 9,10,11 * * *', '@once 2026-12-25T09:00:00.000Z', '@once 2028-01-15T00:00:00.000Z']
            .map((c) => { const words = scheduleWhen(c, TOKYO).replace(ONCE, ''); return [c, words, cron(words), fromEnglish(words)] })
        expect(said.filter(([c, , got]) => c !== got)).toEqual([])
        expect(said.map((x) => x[1])).toMatchInlineSnapshot(`
          [
            "Daily at 09:05",
            "Daily at 10:00 and 20:00",
            "Every 2 hours, 09:00 to 23:00",
            "Every 3 hours, starting at minute 10",
            "Every 3 hours, on the hour",
            "Every hour at minute 15",
            "Daily at 00:30 and 12:30",
            "Mondays at 09:15",
            "Mondays and Thursdays at 08:30",
            "Mondays to Thursdays at 09:00",
            "Monthly on the 1st at 09:00",
            "Monthly on the 1st and 15th at 09:00",
            "Monthly on the 1st to 4th at 09:00",
            "Every 15 minutes",
            "Weekdays at 18:30",
            "Weekends at 09:00",
            "Mondays, every hour at minute 5",
            "Weekdays, every 2 hours, on the hour",
            "Every year on December 21 and 22 at 09:00",
            "Every year on January 1 at 09:00",
            "Every year on the 1st of March, June, September and December at 09:30",
            "Every day in January at 09:00",
            "Mondays in December at 09:00",
            "Every hour, 09:00 to 18:00",
            "Every 15 minutes, 09:00 to 17:45",
            "Daily at 09:00 and 09:30",
            "Every hour at minutes 10 and 40",
            "Every hour at minutes 5 and 35, 09:05 to 17:35",
            "Weekdays, every hour, 09:30 to 17:30",
            "Daily at 09:00, 10:00 and 11:00",
            "Dec 25 18:00",
            "Jan 15, 2028 09:00",
          ]
        `)
    })
    it('a moment, near and far', () => {
        const at = (iso: string) => momentWords(Date.parse(iso), TOKYO, NOW)
        expect([at('2026-12-23T09:00:00Z'), at('2026-12-24T00:05:00Z'), at('2026-12-25T00:00:00Z'), at('2026-12-30T00:00:00Z'), at('2027-01-15T00:00:00Z')]).toEqual(['today 18:00', 'tomorrow 09:05', 'Fri 09:00', 'Dec 30 09:00', 'Jan 15, 2027 09:00'])
    })
    it('a request: when, who, what', () => {
        const people = [{ id: 'mia', name: 'Mia' }, { id: 'dl', name: 'Design Lead' }], read = (t: string) => { const r = readRequest(t, people, TOKYO, NOW); return [r.employeeId, r.task, 'error' in r.timing ? `!${r.timing.error}` : r.timing.cron] }
        expect(read("Every day at 9am, have Mia check yesterday's numbers")).toEqual(['mia', "check yesterday's numbers", '0 9 * * *'])
        expect(read('Ask Design Lead to review the cover every Monday at 10:30')).toEqual(['dl', 'review the cover', '30 10 * * 1'])
        expect(read('every weekday at 18:00 Mia writes the daily report for today')).toEqual(['mia', 'writes the daily report for today', '0 18 * * 1-5'])
        expect(read('Make a cover tomorrow at 3pm')).toEqual([null, 'Make a cover', '@once 2026-12-24T06:00:00.000Z'])
        expect(read('Every day at 9 have Mia send 3 to 5 ideas for the weekend')).toEqual(['mia', 'send 3 to 5 ideas for the weekend', '0 9 * * *'])
    })
})

it('Chinese is read as before, also when a word of it is English', () => { expect(fromEnglish('每天 9 点看 daily report')).toBe('每天 9 点看 daily report') })
