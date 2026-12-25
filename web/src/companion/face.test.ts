import { describe, expect, it } from 'vitest'
import { sample } from './face'

describe('face model output to the few numbers 小哈 keeps', () => {
    it('no face is absent; a face gives position, smile, closed eyes and yawn', () => {
        expect(sample(1, [], []).present).toBe(false)
        const blend = [
            { categoryName: 'mouthSmileLeft', score: 0.8 }, { categoryName: 'mouthSmileRight', score: 0.6 },
            { categoryName: 'eyeBlinkLeft', score: 0.9 }, { categoryName: 'eyeBlinkRight', score: 0.7 },
            { categoryName: 'browDownLeft', score: 0.2 }, { categoryName: 'browDownRight', score: 0.4 },
            { categoryName: 'jawOpen', score: 0.65 }
        ]
        // A face on the right of the image is on the user's left in a mirrored selfie view.
        const s = sample(2, [[{ x: 0.75, y: 0.5 }, { x: 0.75, y: 0.7 }]], blend)
        expect(s).toMatchObject({ present: true, smile: 0.7, eyesClosed: 0.7, jawOpen: 0.65 })
        expect(s.x).toBeCloseTo(-0.5)
        expect(s.y).toBeCloseTo(0.2)
        expect(s.frown).toBeCloseTo(0.3)
    })
})
