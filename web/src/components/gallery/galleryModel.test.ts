import { describe, expect, it } from 'vitest'
import type { GalleryItem } from '@/types/api'
import { DAY_MS, countPhases, daysLeft, fadeStyle, lifeLeft, phaseOf, sortForWall, statusWord, vitalityOf } from './galleryModel'

const NOW = Date.UTC(2026, 11, 7)

function item(over: Partial<GalleryItem>): GalleryItem {
    return {
        reportId: 'r', sessionId: null, title: 't', status: 'done', createdAt: NOW, updatedAt: NOW, hasPage: false,
        lead: null, keyStat: null, stats: [], assetCount: 0, coverPath: null, sharePath: '/share/r/x', shareUrl: 'https://example.com/share/r/x',
        addedAt: NOW - 20 * DAY_MS, expiresAt: NOW + 10 * DAY_MS, starredAt: null, ...over
    }
}

describe('gallery lifecycle', () => {
    it('names the phase from the star and the period', () => {
        expect(phaseOf(item({}), NOW)).toBe('showing')
        expect(phaseOf(item({ expiresAt: NOW + 3 * DAY_MS }), NOW)).toBe('ending')
        expect(phaseOf(item({ expiresAt: NOW - 1 }), NOW)).toBe('expired')
        expect(phaseOf(item({ expiresAt: null }), NOW)).toBe('forever')
        expect(phaseOf(item({ expiresAt: NOW - 1, starredAt: NOW }), NOW)).toBe('starred')
    })

    it('fades a work over its last 7 days and greys it once expired', () => {
        expect(vitalityOf(item({}), NOW)).toBe(1)
        expect(vitalityOf(item({ expiresAt: NOW + 3.5 * DAY_MS }), NOW)).toBeCloseTo(0.725)
        expect(fadeStyle(vitalityOf(item({ expiresAt: NOW - 1 }), NOW))).toEqual({ filter: 'grayscale(1)', opacity: 0.55 })
        expect(fadeStyle(1)).toEqual({})
    })

    it('counts days left rounded up and the share of the period left', () => {
        expect(daysLeft(NOW + 2 * 3600_000, NOW)).toBe(1)
        // The page's clock is a minute behind the server that set 7 days.
        expect(daysLeft(NOW + 7 * DAY_MS + 60_000, NOW)).toBe(7)
        expect(daysLeft(NOW + 60_000, NOW)).toBe(1)
        expect(daysLeft(NOW, NOW)).toBe(0)
        expect(lifeLeft(item({}), NOW)).toBeCloseTo(1 / 3)
        expect(lifeLeft(item({ expiresAt: null }), NOW)).toBeNull()
    })

    it('hangs starred works first, then the newest', () => {
        const a = item({ reportId: 'a', addedAt: 1 })
        const b = item({ reportId: 'b', addedAt: 3 })
        const c = item({ reportId: 'c', addedAt: 2, starredAt: 5 })
        expect(sortForWall([a, b, c]).map((x) => x.reportId)).toEqual(['c', 'b', 'a'])
        expect(countPhases([a, b, c, item({ expiresAt: NOW - 1 })], NOW)).toEqual({ onShow: 3, starred: 1, ending: 0, expired: 1 })
    })
})

describe('statusWord', () => {
    it('is Chinese or nothing: codes never show', () => {
        expect(['review', 'done', 'waiting_decision', 'needs-review', 'in_progress', 'final', '已上线', 'done-pending-c10', 'unknown', '', null].map(statusWord)).toEqual(['待看', '完成', '等你定', '待看', '进行中', '完成', '已上线', null, null, null, null])
    })
})
