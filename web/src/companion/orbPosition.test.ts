import { describe, expect, it } from 'vitest'
import { floorY, liftFor, orbTop, panelBox, readLift, writeLift, ORB_LIFT_SLOT } from './orbPosition'

const phone = { width: 390, height: 844 }

describe('orb position', () => {
    it('stays above a tab bar and the safe area', () => {
        const tabBar = { left: 0, right: 390, top: 844 - 54 - 34, bottom: 844 }
        expect(floorY([tabBar], phone, 16, 34)).toBe(tabBar.top - 12)
        expect(floorY([], phone, 16, 34)).toBe(844 - 16 - 34)
    })

    it('ignores obstacles outside its column and headers at the top', () => {
        const leftCard = { left: 16, right: 200, top: 700, bottom: 780 }
        const header = { left: 0, right: 390, top: 0, bottom: 56 }
        expect(floorY([leftCard, header], phone, 16)).toBe(844 - 16)
    })

    it('takes the highest obstacle in its column (install prompt over the composer)', () => {
        const composer = { left: 0, right: 390, top: 780, bottom: 844 }
        const install = { left: 16, right: 374, top: 700, bottom: 828 }
        expect(floorY([composer, install], phone, 16)).toBe(688)
    })

    it('lift moves the orb up and is clamped between ceiling and floor', () => {
        expect(orbTop(800, 0, 72)).toBe(748)
        expect(orbTop(800, 100, 72)).toBe(648)
        expect(orbTop(800, 5000, 72)).toBe(72)
        expect(orbTop(800, -20, 72)).toBe(748)
    })

    it('a dragged top turns into a lift that restores the same place', () => {
        const lift = liftFor(800, 400, 72)
        expect(lift).toBe(348)
        expect(orbTop(800, lift, 72)).toBe(400)
        expect(liftFor(800, 900, 72)).toBe(0)
        expect(liftFor(800, 0, 72)).toBe(748 - 72)
    })

    it('reads and writes the lift', () => {
        const map = new Map<string, string>()
        const store = { getItem: (k: string) => map.get(k) ?? null, setItem: (k: string, v: string) => { map.set(k, v) } }
        expect(readLift(store)).toBe(0)
        writeLift(123.4, store)
        expect(map.get(ORB_LIFT_SLOT)).toBe('123')
        expect(readLift(store)).toBe(123)
        map.set(ORB_LIFT_SLOT, 'junk')
        expect(readLift(store)).toBe(0)
    })

    it('desktop panel sits above the orb, right edges aligned; below it when the top is short', () => {
        const desk = { width: 1280, height: 800 }
        const low = { left: 1204, right: 1256, top: 724, bottom: 776 }
        expect(panelBox(low, desk, 24)).toEqual({ left: 896, top: 156, width: 360, height: 560 })
        const high = { left: 1204, right: 1256, top: 120, bottom: 172 }
        expect(panelBox(high, desk, 24)).toEqual({ left: 896, top: 180, width: 360, height: 560 })
    })
})
