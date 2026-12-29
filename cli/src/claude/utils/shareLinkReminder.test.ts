import { describe, expect, it } from 'vitest';

import type { ClaudeHookEvent } from '@/claude/hooks';
import { hubHasNoPublicShares, isShortAnswer, newReportReminder, shareLinkReminder, TurnReports } from './shareLinkReminder';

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
