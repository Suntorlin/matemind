import { describe, expect, it } from 'vitest'
import { createDragDriver, decideFlip, glideMs, rubberBand } from './pagerDrag'

describe('decideFlip', () => {
    const width = 390
    it('flips after a long enough drag, either way', () => {
        expect(decideFlip(120, 0, width)).toBe(-1)
        expect(decideFlip(-120, 0, width)).toBe(1)
    })

    it('flips on a short quick flick, stays on a short slow drag', () => {
        expect(decideFlip(-40, -900, width)).toBe(1)
        expect(decideFlip(-40, -100, width)).toBe(0)
    })

    it('stays when the reader flings back against the drag', () => {
        expect(decideFlip(200, -600, width)).toBe(0)
    })
})

describe('rubberBand', () => {
    it('gives way less and less past the edge', () => {
        const a = rubberBand(50, 390)
        const b = rubberBand(200, 390)
        expect(a).toBeLessThan(50)
        expect(b).toBeLessThan(200)
        expect(b - a).toBeLessThan(150)
        expect(rubberBand(-50, 390)).toBeCloseTo(-a)
    })
})

describe('createDragDriver', () => {
    it('moves the strip 1:1 inside the range and resists past the first page', () => {
        let x = -390
        const released: number[] = []
        const driver = createDragDriver({
            getTranslate: () => x,
            setTranslate: (value) => { x = value },
            minTranslate: () => -780,
            maxTranslate: () => 0,
            width: () => 390
        }, (direction) => released.push(direction))
        driver.begin()
        driver.move(100)
        expect(x).toBe(-290)
        driver.move(400)
        expect(x).toBeGreaterThan(0)
        expect(x).toBeLessThan(110)
        driver.end()
        expect(released).toEqual([-1])
        expect(driver.active()).toBe(false)
    })
})

describe('glideMs', () => {
    it('stretches a long glide so it leaves at about the release speed, within bounds', () => {
        // 600 px left at 1500 px/s: 1.55 x 600 / 1.5 = 620 ms.
        expect(glideMs(600, 1500)).toBe(620)
        // 900 px at 1500 px/s would be 930 ms: capped at 640.
        expect(glideMs(900, 1500)).toBe(640)
        // 300 px left at 3000 px/s: 155 ms, raised to 280.
        expect(glideMs(300, -3000)).toBe(280)
        // 270 px at 900 px/s: 465 ms.
        expect(glideMs(270, 900)).toBe(465)
    })

    it('treats a slow release as the floor speed', () => {
        expect(glideMs(180, 0)).toBe(glideMs(180, 900))
    })
})

describe('createDragDriver.decision', () => {
    it('says flip once the drag is far enough, before any release', () => {
        let x = -390
        const released: Array<[number, number]> = []
        const driver = createDragDriver({
            getTranslate: () => x,
            setTranslate: (value) => { x = value },
            minTranslate: () => -780,
            maxTranslate: () => 0,
            width: () => 390
        }, (direction, velocity) => released.push([direction, velocity]))
        driver.begin()
        driver.move(-20)
        expect(driver.decision()).toBe(0)
        driver.move(-120)
        expect(driver.decision()).toBe(1)
        driver.end()
        expect(released[0]![0]).toBe(1)
    })
})
