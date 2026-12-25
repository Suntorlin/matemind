import { readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { assertPaidAllowed, DRILL_REFUSAL, DrillPaidCallError, isDrill } from './paidGuard'

/**
 * Jev (TypeSafe "System One") through OpenRouter: typed questions in, calibrated answers out.
 * Text only; one request can carry several questions, answered in parallel.
 */

export const JEV_URL = 'https://openrouter.ai/api/v1/systemone'
export const JEV_MODEL = 'jev-latest'

export type JevQuestion =
    | { type: 'noul'; instructions: unknown; criteria?: { true: unknown; false: unknown } }
    | { type: 'choice'; instructions: unknown; criteria: Record<string, unknown> }

export type JevNoul = { type: 'noul'; noul: number | { yes: number; no?: number } }
export type JevChoice = { type: 'choice'; choice: string; probabilities: Record<string, number>; confidence: number }
export type JevAnswer = JevNoul | JevChoice

export type JevResult = {
    answers: Record<string, JevAnswer>
    costUsd: number
    latencyMs: number
    model: string
}

export function yesProbability(answer: JevAnswer | undefined): number {
    if (!answer || answer.type !== 'noul') return 0
    return typeof answer.noul === 'number' ? answer.noul : answer.noul.yes
}

/**
 * The configured key, from these sources only: explicit key > JEV_API_KEY > OPENROUTER_API_KEY >
 * memoryCapture.jevApiKey in the Matemind settings file (MATEMIND_HOME or ~/.matemind; the key Matemind itself is
 * configured with). No other place is searched (the macOS keychain fallback is gone: it found an
 * unrelated, expired key). null = no key: the memory module runs offline. Drill mode throws.
 */
export function resolveJevApiKey(settingsKey?: string | null): string | null {
    if (isDrill()) throw new DrillPaidCallError(DRILL_REFUSAL)
    return settingsKey?.trim() || process.env.JEV_API_KEY?.trim() || process.env.OPENROUTER_API_KEY?.trim() || settingsFileKey()
}

export class JevError extends Error {}

export async function askJev(options: {
    apiKey: string
    state: Record<string, unknown>
    questions: Record<string, JevQuestion>
    timeoutMs?: number
    fetchFn?: typeof fetch
}): Promise<JevResult> {
    assertPaidAllowed('jev')
    const started = Date.now()
    const fetchFn = options.fetchFn ?? fetch
    let response: Response
    try {
        response = await fetchFn(JEV_URL, {
            method: 'POST',
            headers: { Authorization: `Bearer ${options.apiKey}`, 'Content-Type': 'application/json' },
            body: JSON.stringify({ model: JEV_MODEL, state: options.state, questions: options.questions }),
            signal: AbortSignal.timeout(options.timeoutMs ?? 15_000)
        })
    } catch (error) {
        throw new JevError(error instanceof Error ? error.message : 'Jev request failed')
    }
    if (!response.ok) {
        const body = await response.text().catch(() => '')
        throw new JevError(`Jev HTTP ${response.status}${body ? `: ${body.slice(0, 200)}` : ''}`)
    }
    const body = await response.json() as { answers?: Record<string, JevAnswer>; usage?: { cost?: number }; model?: string }
    if (!body.answers) throw new JevError('Jev returned no answers')
    return {
        answers: body.answers,
        costUsd: body.usage?.cost ?? 0,
        latencyMs: Date.now() - started,
        model: body.model ?? JEV_MODEL
    }
}

function settingsFileKey(): string | null {
    try {
        const file = join(process.env.MATEMIND_HOME ?? join(homedir(), '.matemind'), 'settings.json')
        const settings = JSON.parse(readFileSync(file, 'utf8')) as { memoryCapture?: { jevApiKey?: string } }
        return settings.memoryCapture?.jevApiKey?.trim() || null
    } catch {
        return null
    }
}
