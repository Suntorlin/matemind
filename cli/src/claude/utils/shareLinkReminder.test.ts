import { describe, expect, it } from 'vitest';

import type { ClaudeHookEvent } from '@/claude/hooks';
import type { MessageMeta } from '@/api/types';
import { MessageMetaSchema } from '@/api/types';
import { holdForLink, hubHasNoPublicShares, isShortAnswer, newReportReminder, shareLinkReminder, TurnReader, TurnReports } from './shareLinkReminder';

/** A reply too long to count as a short answer. */
const LONG = '改好了，测试全过。'.repeat(30);

function stop(message: string | undefined, active = false): ClaudeHookEvent {
    return {
        session_id: 's1',
        hook_event_name: 'Stop',
        stop_hook_active: active,
        last_assistant_message: message
    } as ClaudeHookEvent;
}

describe('shareLinkReminder', () => {
    it('holds a reply without a share link once', () => {
        const response = shareLinkReminder(stop(LONG), true);
        expect(response?.exit_code).toBe(0);
        expect(JSON.parse(response!.stdout!)).toMatchObject({ decision: 'block' });
    });

    it('lets a one-line answer through without a report', () => {
        expect(shareLinkReminder(stop('改好了，测试全过。'), true)).toBeUndefined();
    });

    it('lets a reply with a share link through', () => {
        expect(shareLinkReminder(stop('报告：https://reports.example.com/share/r/T-NFLcAlOHr5C3I9_cB79ookZ5y9jfsU'), true)).toBeUndefined();
    });

    it('never holds twice in a row, when off, or without the last reply', () => {
        expect(shareLinkReminder(stop('改好了。', true), true)).toBeUndefined();
        expect(shareLinkReminder(stop('改好了。'), false)).toBeUndefined();
        expect(shareLinkReminder(stop(undefined), true)).toBeUndefined();
    });

    it('does not count a localhost link or another URL as a share link', () => {
        expect(shareLinkReminder(stop(LONG + '看这里 http://localhost:3006/share/r/abcdefghijklmnopqrstu'), true)).toBeDefined();
        expect(shareLinkReminder(stop(LONG + 'PR：https://github.com/org/repo/pull/12'), true)).toBeDefined();
    });
});

describe('short answers', () => {
    it('lets a one-line answer end without a report', () => {
        expect(isShortAnswer('线上 hub 跑的是 main 的 0d56bea4。')).toBe(true)
    })
    it('still asks for a report for a long answer, a table or code', () => {
        expect(isShortAnswer('长'.repeat(201))).toBe(false)
        expect(isShortAnswer('| a | b |\n|---|---|')).toBe(false)
        expect(isShortAnswer('```sh\nls\n```')).toBe(false)
    })
})

describe('hubHasNoPublicShares', () => {
    it('the runner environment says so: no question to the hub', async () => {
        let asked = 0;
        expect(await hubHasNoPublicShares('a1', async () => { asked++; return {}; }, { MATEMIND_PUBLIC_SHARES_DISABLED: '1' })).toBe(true);
        expect(asked).toBe(0);
    });

    it('else the hub whoami, asked once per session', async () => {
        let asked = 0;
        const off = async () => { asked++; return { publicShares: false }; };
        expect(await hubHasNoPublicShares('a2', off, {})).toBe(true);
        expect(await hubHasNoPublicShares('a2', off, {})).toBe(true);
        expect(asked).toBe(1);
        expect(await hubHasNoPublicShares('a3', async () => ({ publicShares: true }), {})).toBe(false);
        expect(await hubHasNoPublicShares('a4', async () => ({}), {})).toBe(false); // an older hub: links as before
    });

    it('a hub that cannot answer keeps the reminder', async () => {
        expect(await hubHasNoPublicShares('a5', async () => { throw new Error('down'); }, {})).toBe(false);
    });

    it('with no public links the reminder holds nothing', async () => {
        const off = await hubHasNoPublicShares('a6', async () => ({ publicShares: false }), {});
        expect(shareLinkReminder(stop(LONG), true && !off)).toBeUndefined();
    });
});

describe("requireShareLink: 'new'", () => {
    const A = 'https://r.example.com/share/r/aaaaaaaaaaaaaaaaaaaaaaaa', B = 'https://r.example.com/share/r/bbbbbbbbbbbbbbbbbbbbbbbb';

    it('no report in this turn: a long reply passes, also one with an old link or none', () => {
        expect(newReportReminder(stop(LONG), new TurnReports())).toBeUndefined();
        expect(newReportReminder(stop(LONG + A), new TurnReports())).toBeUndefined();
    });

    it('a report was made or changed: a reply without it is held once, a short one and one with an old link too, and reads which link', () => {
        for (const reply of [LONG, '发好了。', `见 ${A}`]) {
            const reports = new TurnReports();
            reports.add(B);
            const held = newReportReminder(stop(reply), reports);
            expect(JSON.parse(held!.stdout!).decision).toBe('block');
            expect(JSON.parse(held!.stdout!).reason).toContain(B);
            expect(newReportReminder(stop(reply, true), reports)).toBeUndefined(); // never twice in a row
            expect(newReportReminder(stop(reply), reports)).toBeUndefined(); // and the next turn starts anew
        }
    });

    it('one of several is enough; a report without a public link asks nothing; another event changes nothing', () => {
        const reports = new TurnReports();
        reports.add(A); reports.add(B); reports.add(null);
        expect(newReportReminder({ hook_event_name: 'UserPromptSubmit' } as ClaudeHookEvent, reports)).toBeUndefined();
        expect(reports.missing('x')).toBe(B);
        expect(newReportReminder(stop(`见 ${A}`), reports)).toBeUndefined();
        const none = new TurnReports();
        none.add(null);
        expect(newReportReminder(stop(LONG), none)).toBeUndefined();
    });
});

describe('who reads the reply', () => {
    /** Through the schema, as a message from the hub comes in. */
    const round = (readBy?: string): MessageMeta => MessageMetaSchema.parse({ sentFrom: 'webapp', round: { roundId: 'r1', attemptId: 'a1', bindingVersion: 1, items: [{ queueId: 'q1', workLineId: 'l1', kind: 'message', text: '做这件' }], ...(readBy ? { readBy } : {}) } });
    const turn = (...metas: (MessageMeta | undefined)[]) => { const reader = new TurnReader(); for (const m of metas) reader.take(m); return { reader, reports: new TurnReports() }; };
    const held = async (t: ReturnType<typeof turn>, wanted: boolean | 'new' = true) => (await holdForLink(stop(LONG), t, async () => wanted)) !== undefined;

    it('a round for another line is not held; the setting and the hub are not even asked', async () => {
        let asked = 0;
        expect(await holdForLink(stop(LONG), turn(round('line')), async () => { asked++; return true; })).toBeUndefined();
        expect(asked).toBe(0);
    });

    it('a round for the user, one of a schedule and one of an older hub are held as before', async () => {
        expect(await held(turn(round()))).toBe(true);
        expect(await held(turn())).toBe(true);
        expect(await held(turn(round()), false)).toBe(false);
    });

    it('the user speaks in a clone: that turn is held, the next one from its owner is not', async () => {
        const t = turn(round('line'), round());
        expect(await held(t)).toBe(true);
        t.reader.take(round('line'));
        expect(await held(t)).toBe(false);
        t.reader.take({ sentFrom: 'webapp' }); // typed into the session itself, without a round
        expect(await held(t)).toBe(true);
    });

    it('a start context or a notice says nothing about the reader', async () => {
        expect(await held(turn(round('line'), { source: 'status-pack' }))).toBe(false);
        expect(await held(turn({ source: 'status-pack' }))).toBe(true);
    });

    it("with 'new' a report of a clone is not asked for either, and is not carried into the next turn", async () => {
        const t = turn(round('line'));
        t.reports.add('https://matemind.example.com/share/r/abcdefghijklmnopqrstu');
        expect(await held(t, 'new')).toBe(false);
        t.reader.take(round());
        expect(await held(t, 'new')).toBe(false);
        t.reports.add('https://matemind.example.com/share/r/abcdefghijklmnopqrstu');
        expect(await held(t, 'new')).toBe(true);
    });

    it('a value of a newer hub reads as not known, and the round still comes through', () => {
        const meta = round('somebody-new');
        expect(meta.round?.roundId).toBe('r1');
        expect(meta.round?.readBy).toBeUndefined();
    });

    it('only the end of a turn is looked at', async () => {
        expect(await holdForLink({ hook_event_name: 'UserPromptSubmit' } as ClaudeHookEvent, turn(round()), async () => true)).toBeUndefined();
    });
});
