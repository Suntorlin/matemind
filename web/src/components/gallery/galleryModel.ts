import type { GalleryItem } from '@/types/api'

export const DAY_MS = 24 * 60 * 60 * 1000
/** From this many days left, a work starts to fade on the wall. */
export const FADE_DAYS = 7

/**
 * Where a work is in its show:
 * - starred: starred, on show whatever the period says
 * - forever: on show until removed
 * - showing: on show, more than FADE_DAYS left
 * - ending: on show, FADE_DAYS or fewer left
 * - expired: the period is over
 */
export type GalleryPhase = 'starred' | 'forever' | 'showing' | 'ending' | 'expired'

export function phaseOf(item: Pick<GalleryItem, 'expiresAt' | 'starredAt'>, now: number): GalleryPhase {
    if (item.starredAt !== null) return 'starred'
    if (item.expiresAt === null) return 'forever'
    if (item.expiresAt <= now) return 'expired'
    return item.expiresAt - now <= FADE_DAYS * DAY_MS ? 'ending' : 'showing'
}

export function isOnShow(phase: GalleryPhase): boolean {
    return phase !== 'expired'
}

/** Whole days left, rounded up: a work with 2 hours left has 1 day left. */
export function daysLeft(expiresAt: number, now: number): number {
    return Math.max(0, Math.ceil((expiresAt - now) / DAY_MS))
}

/**
 * How alive a work looks, 0-1: 1 while it has more than FADE_DAYS left, then down to 0.45 on its last day; 0 once
 * it has expired. The wall maps it to colour and opacity, so a work fades out instead of vanishing.
 */
export function vitalityOf(item: Pick<GalleryItem, 'expiresAt' | 'starredAt'>, now: number): number {
    const phase = phaseOf(item, now)
    if (phase === 'expired') return 0
    if (phase !== 'ending' || item.expiresAt === null) return 1
    const left = Math.max(0, item.expiresAt - now) / (FADE_DAYS * DAY_MS)
    return 0.45 + 0.55 * left
}

/** The CSS filter for a work's vitality: less colour and a little transparency as it fades. */
export function fadeStyle(vitality: number): { filter?: string; opacity?: number } {
    if (vitality >= 1) return {}
    if (vitality <= 0) return { filter: 'grayscale(1)', opacity: 0.55 }
    return { filter: `saturate(${vitality.toFixed(2)})`, opacity: Number((0.7 + 0.3 * vitality).toFixed(2)) }
}

/** How much of its period a timed work has left, 0-1; null when it has no period (starred, or until removed). */
export function lifeLeft(item: Pick<GalleryItem, 'addedAt' | 'expiresAt' | 'starredAt'>, now: number): number | null {
    if (item.starredAt !== null || item.expiresAt === null) return null
    const span = item.expiresAt - item.addedAt
    if (span <= 0) return 0
    return Math.min(1, Math.max(0, (item.expiresAt - now) / span))
}

export type GalleryFilter = 'onShow' | 'starred' | 'ending' | 'expired'

export function matchesFilter(item: GalleryItem, filter: GalleryFilter, now: number): boolean {
    const phase = phaseOf(item, now)
    switch (filter) {
        case 'onShow': return isOnShow(phase)
        case 'starred': return phase === 'starred'
        case 'ending': return phase === 'ending'
        case 'expired': return phase === 'expired'
    }
}

/** Starred works first (last starred first), then the rest, last added first. */
export function sortForWall(items: readonly GalleryItem[]): GalleryItem[] {
    return [...items].sort((a, b) => {
        if ((a.starredAt !== null) !== (b.starredAt !== null)) return a.starredAt !== null ? -1 : 1
        if (a.starredAt !== null && b.starredAt !== null) return b.starredAt - a.starredAt
        return b.addedAt - a.addedAt
    })
}

export function countPhases(items: readonly GalleryItem[], now: number): { onShow: number; starred: number; ending: number; expired: number } {
    const counts = { onShow: 0, starred: 0, ending: 0, expired: 0 }
    for (const item of items) {
        const phase = phaseOf(item, now)
        if (isOnShow(phase)) counts.onShow += 1
        if (phase === 'starred') counts.starred += 1
        if (phase === 'ending') counts.ending += 1
        if (phase === 'expired') counts.expired += 1
    }
    return counts
}

/** The periods a user picks from. */
export type GalleryPeriod = '7' | '30' | '90' | 'forever'
export const GALLERY_PERIODS: readonly GalleryPeriod[] = ['7', '30', '90', 'forever']
export const DEFAULT_PERIOD: GalleryPeriod = '30'

export function periodDays(period: GalleryPeriod): number | null {
    return period === 'forever' ? null : Number(period)
}

/** A stable number from a string: the same report always gets the same cover. */
export function hashSeed(text: string): number {
    let hash = 2166136261
    for (let i = 0; i < text.length; i += 1) {
        hash ^= text.charCodeAt(i)
        hash = Math.imul(hash, 16777619)
    }
    return hash >>> 0
}

/** A small seeded random generator (mulberry32): numbers in [0, 1). */
export function seededRandom(seed: number): () => number {
    let state = seed || 1
    return () => {
        state = (state + 0x6d2b79f5) | 0
        let t = Math.imul(state ^ (state >>> 15), 1 | state)
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296
    }
}

/** A local day: YYYY-MM-DD in the browser's time zone. */
export function localDayKey(at: number): string {
    const date = new Date(at)
    return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`
}
