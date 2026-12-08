import { describe, expect, it } from 'vitest';

import type { ClaudeHookEvent } from '@/claude/hooks';
import { isShortAnswer, shareLinkReminder } from './shareLinkReminder';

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
