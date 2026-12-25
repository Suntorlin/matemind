/**
 * After an answer the next question often stands where the last one stood, so the second half of a double click would answer
 * it unread. Every choice is dead for a moment after a pick, and after any options appear, change or go away.
 */
const HOLD_MS = 400
let until = 0
export const holdChoices = () => { until = Date.now() + HOLD_MS }
export const choicesHeld = () => { const left = until - Date.now(); return left > 0 && left <= HOLD_MS }
