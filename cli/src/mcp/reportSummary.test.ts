import { describe, expect, it } from 'vitest';
import { NO_PUBLIC_SHARES, reportLine, shareLine } from './reportSummary';

describe('report tool answers (no public links on the trial instance)', () => {
    it('a hub with public links: the address', () => {
        expect(reportLine({ report: { publicShareUrl: 'https://matemind.example.com/share/r/abc', assets: [{}] } })).toBe('Public share: https://matemind.example.com/share/r/abc\nAssets: 1');
        expect(shareLine({ share: { shareUrl: 'https://matemind.example.com/share/r/abc' } }, 'r1')).toBe('Report share created: https://matemind.example.com/share/r/abc');
    });

    it('a hub without: one sentence and no address, also when a share row exists', () => {
        const line = reportLine({ report: { publicShares: 'disabled', publicShareUrl: null, assets: [] } });
        expect(line).toBe(NO_PUBLIC_SHARES);
        expect(line).not.toContain('/share/');
        expect(shareLine({ publicShares: 'disabled', share: { shareUrl: 'https://matemind.example.com/share/r/abc' } }, 'r1')).toBeNull();
    });
});
