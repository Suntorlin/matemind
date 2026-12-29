import { describe, expect, it } from 'vitest';
import { roomOf, tighterRoom } from './machineLoad';

const GB = 2 ** 30;
const files = (o: Partial<Parameters<typeof roomOf>[0]> = {}) => ({
    current: `${28 * GB}\n`, high: `${28 * GB}\n`, max: `${32 * GB}\n`, stat: `anon ${4 * GB}\nfile ${24 * GB}\ninactive_file ${23 * GB}\n`,
    pressure: 'some avg10=1.00 avg60=66.18 avg300=1.00 total=1\nfull avg10=2.00 avg60=64.46 avg300=51.61 total=1\n', ...o
});

describe('the memory room of a runner', () => {
    it('counts against the lower limit, without the cache that is given back on demand', () => {
        expect(roomOf(files())).toEqual({ usedMb: 5 * 1024, limitMb: 28 * 1024, stallPct: 64.46 });
        expect(roomOf(files({ high: 'max\n' }))?.limitMb).toBe(32 * 1024);
    });
    it('sessions in groups of their own: the group closer to its limit counts, the empty one of the runner does not hide a full one', () => {
        const runner = { usedMb: 110, limitMb: 28 * 1024 }, sessions = { usedMb: 30 * 1024, limitMb: 36 * 1024 };
        expect(tighterRoom([runner, sessions])).toBe(sessions);
        expect(tighterRoom([{ usedMb: 27 * 1024, limitMb: 28 * 1024 }, sessions])?.limitMb).toBe(28 * 1024);
        expect([tighterRoom([undefined, sessions]), tighterRoom([runner, undefined]), tighterRoom([undefined])]).toEqual([sessions, runner, undefined]);
    });
    it('no limit, no room; no pressure file, no figure', () => {
        expect(roomOf(files({ high: 'max\n', max: 'max\n' }))).toBeUndefined();
        expect(roomOf(files({ pressure: '' }))).toEqual({ usedMb: 5 * 1024, limitMb: 28 * 1024 });
    });
});
