/**
 * Which thinking levels each Codex model accepts, read from the Codex CLI 0.177.4 model catalog (`codex debug models`).
 * Codex quietly lowers a level the model does not have, so the pickers only offer the levels the chosen model has.
 * A model that is not listed here (auto, a custom model, a newer model) gets every level, and Codex decides.
 */
export const CODEX_EFFORT_LEVELS = ['low', 'medium', 'high', 'xhigh', 'max', 'ultra', 'persistent'] as const
export type CodexEffortLevel = typeof CODEX_EFFORT_LEVELS[number]

const UP_TO_XHIGH: readonly CodexEffortLevel[] = ['low', 'medium', 'high', 'xhigh']
const UP_TO_MAX: readonly CodexEffortLevel[] = [...UP_TO_XHIGH, 'max']
const UP_TO_ULTRA: readonly CodexEffortLevel[] = [...UP_TO_MAX, 'ultra']

const CODEX_MODEL_EFFORTS: Record<string, readonly CodexEffortLevel[]> = {
    'gpt-6.3-astra': CODEX_EFFORT_LEVELS,
    'gpt-6.2-sol': UP_TO_ULTRA,
    'gpt-6.2-astra': UP_TO_ULTRA,
    'gpt-6.1-terra': UP_TO_ULTRA,
    'gpt-6.1-sol': UP_TO_ULTRA,
    'gpt-6-astra': UP_TO_ULTRA,
    'gpt-6-sol': UP_TO_ULTRA,
    'gpt-6-luna': UP_TO_MAX,
    'gpt-5.6-sol': UP_TO_ULTRA,
    'gpt-5.6-terra': UP_TO_ULTRA,
    'gpt-5.6-luna': UP_TO_MAX,
}

/** The levels `model` accepts, or every level when the model is auto, empty or not known. */
export function codexEffortsForModel(model?: string | null): readonly CodexEffortLevel[] {
    const key = model?.trim().toLowerCase()
    if (!key || key === 'auto') {
        return CODEX_EFFORT_LEVELS
    }
    if (CODEX_MODEL_EFFORTS[key]) {
        return CODEX_MODEL_EFFORTS[key]
    }
    // Older GPT-5 models (gpt-5.5 and before) stop at xhigh.
    if (/^gpt-5(\.[0-5])?(-|$)/.test(key)) {
        return UP_TO_XHIGH
    }
    return CODEX_EFFORT_LEVELS
}

/** True when `effort` can be sent with `model`. `auto` always can. */
export function codexModelSupportsEffort(model: string | null | undefined, effort: string): boolean {
    if (effort === 'auto') {
        return true
    }
    return (codexEffortsForModel(model) as readonly string[]).includes(effort)
}
