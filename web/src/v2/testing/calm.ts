import { vi } from 'vitest'

let ahead = 0
/** Choices are dead for a moment after the screen changes (kit/hold.ts). Moves the clock past it, as a user who looks first does. */
export function calm() {
    ahead += 500
    if (!vi.isMockFunction(Date.now)) { const now = Date.now.bind(Date); vi.spyOn(Date, 'now').mockImplementation(() => now() + ahead) }
}
