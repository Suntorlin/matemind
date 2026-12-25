import { describe, expect, test } from 'bun:test'
import { markColleague } from './routes'

const m = (role: string, roundId: string | null = null) => ({ role, roundId })
describe('markColleague', () => {
    test('a round another employee started, and what was said in it, up to the next round or word of the user', () => {
        const got = markColleague([
            m('user', 'r1'), m('agent'),          // the user's round
            m('line', 'r2'), m('agent'), m('agent'), // a colleague asked
            m('user', 'r3'), m('agent'),          // the user again
            m('line', 'r4'), m('agent'), m('user'), m('agent'), // a word of the user ends it
        ]).map((x) => !!x.colleague)
        expect(got).toEqual([false, false, true, true, true, false, false, true, true, false, false])
    })
})
