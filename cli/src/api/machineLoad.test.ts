import { describe, expect, it } from 'vitest';
import { roomOf } from './machineLoad';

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
    it('no limit, no room; no pressure file, no figure', () => {
        expect(roomOf(files({ high: 'max\n', max: 'max\n' }))).toBeUndefined();
        expect(roomOf(files({ pressure: '' }))).toEqual({ usedMb: 5 * 1024, limitMb: 28 * 1024 });
    });
});
