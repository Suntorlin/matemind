import { describe, expect, it } from 'bun:test'

import { ownReportTokens, reportIdsInToolResults, type TurnForReports } from './turnReports'

const OLD = 'zOf3uOLuBQhzyGO2SObrkxPpOq6KqEy9'
const NEW = 'NewReportToken000000000000000001'
const CLONE = 'CloneReportToken0000000000000001'
const ID_OLD = '5c427adb-9809-42d3-8be5-5784e92b2c68'
const ID_NEW = '11111111-2222-4333-8444-555555555555'
const ID_CLONE = '99999999-2222-4333-8444-555555555555'

function turn(index: number, from: number, at: number, reply: string, status: 'open' | 'closed' = 'closed'): TurnForReports {
    return { id: `t${index}`, turnIndex: index, status, userSeq: from, agentStartSeq: from + 1, agentEndSeq: from + 9, assistantPreview: reply, createdAt: at, updatedAt: at + 50 }
}

const reports: Record<string, { id: string; createdAt: number }> = {
    [OLD]: { id: ID_OLD, createdAt: 100 },
    [NEW]: { id: ID_NEW, createdAt: 50 },
    [CLONE]: { id: ID_CLONE, createdAt: 320 }
}

describe('ownReportTokens', () => {
    const turns = [
        turn(1, 10, 100, `报告：https://x/share/r/${OLD}`),
        turn(2, 20, 200, `还是这份：https://x/share/r/${OLD}`),
        turn(3, 30, 300, `分身的报告：https://x/share/r/${CLONE}，旧的 https://x/share/r/${OLD}`),
        turn(4, 40, 400, `更新了 https://x/share/r/${NEW}`, 'open')
    ]
    const results = [
        { seq: 12, content: `{"text":"Report created: ${ID_OLD}\\nPublic share: ..."}` },
        { seq: 45, content: `{"text":"Report updated: ${ID_NEW} (part \\"结论\\")"}` }
    ]
    const own = ownReportTokens(turns, {
        toolResults: (from, to) => results.filter((r) => r.seq >= from && r.seq <= to),
        reportOfToken: (token) => reports[token] ?? null
    })

    it('counts a report the turn created', () => {
        expect(own.get('t1')).toEqual([OLD])
    })

    it('does not count an old report the reply names again', () => {
        expect(own.get('t2')).toEqual([])
    })

    it('counts a report created while the turn ran, and not the old one beside it', () => {
        expect(own.get('t3')).toEqual([CLONE])
    })

    it('counts an older report the turn updated', () => {
        expect(own.get('t4')).toEqual([NEW])
    })

    it('works out only the turns asked for, with the same windows', () => {
        const some = ownReportTokens(turns, {
            toolResults: (from, to) => results.filter((r) => r.seq >= from && r.seq <= to),
            reportOfToken: (token) => reports[token] ?? null
        }, new Set(['t2', 't4']))
        expect([...some.keys()].sort()).toEqual(['t2', 't4'])
        expect(some.get('t2')).toEqual([])
        expect(some.get('t4')).toEqual([NEW])
    })

    it('reads the report id from both result formats', () => {
        expect(reportIdsInToolResults(`Report updated: ${ID_OLD}\n\n{"report":{"id":"${ID_OLD}"}}`)).toEqual([ID_OLD])
        expect(reportIdsInToolResults('no report here')).toEqual([])
    })
})
