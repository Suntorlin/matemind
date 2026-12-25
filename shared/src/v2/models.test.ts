import { describe, expect, test } from 'bun:test'
import { agentOfModel, AGENTS, CLAUDE_MODELS, defaultModelOf, DEFAULT_MODEL, modelForStart, MODELS_OF, familyOf, modelName, resolveModel } from './models'

describe('models by their real names', () => {
    test('a bare family is its newest one, never an old one', () => {
        for (const f of ['opus', 'sonnet', 'haiku', 'fable'] as const) { const m = CLAUDE_MODELS.find((x) => x.id === resolveModel(f))!; expect([familyOf(m.id), m.old]).toEqual([f, undefined]) }
        expect(resolveModel('opus')).toBe('claude-opus-5-6')
        expect(CLAUDE_MODELS.some((m) => m.id === DEFAULT_MODEL && !m.old)).toBe(true)
        expect([resolveModel('claude-opus-5-5'), resolveModel(''), resolveModel('auto'), resolveModel(null)]).toEqual(['claude-opus-5-5', undefined, undefined, undefined])
    })
    test('names', () => {
        expect(['claude-opus-5-6', 'claude-haiku-4-5-20251001', 'claude-opus-6', 'claude-opus-5-9[1m]', 'gpt-6.2-sol'].map(modelName)).toEqual(['Opus 5.6', 'Haiku 4.5', 'Opus 6', 'Opus 5.9（长文本）', 'GPT-6.2 Sol'])
        expect(new Set(CLAUDE_MODELS.map((m) => modelName(m.id))).size).toBe(CLAUDE_MODELS.length)
    })
    test('the name of a model says who runs it; every one in the lists', () => {
        for (const a of AGENTS) for (const m of MODELS_OF[a]) { expect([m.id, agentOfModel(m.id)]).toEqual([m.id, a]); expect(modelName(m.id)).not.toBe(m.id) }
        expect(['opus', 'codex', 'gemini', 'auto-gemini-3', 'some-other', '', null].map(agentOfModel)).toEqual(['claude', 'codex', 'gemini', 'gemini', null, null, null])
        expect([resolveModel('codex'), resolveModel('gemini'), defaultModelOf('claude')]).toEqual([MODELS_OF.codex[0]!.id, MODELS_OF.gemini[0]!.id, DEFAULT_MODEL])
        expect(['gemini-4-neon', 'gemini-helium', 'gemini-4-neon-xhigh', 'gpt-6.3-astra', 'gpt-5.3-codex'].map(modelName)).toEqual(['Gemini 4 Neon', 'Gemini Helium', 'Gemini 4 Neon（很高）', 'GPT-6.3 Astra', 'GPT-5.3 Codex'])
    })
    test('a Gemini starts with its level in the id, the others as they are', () => {
        expect([modelForStart('gemini-4-neon'), modelForStart('gemini-4-neon', 'low'), modelForStart('gemini-4-neon', 'max'), modelForStart('gemini-4-carbon', 'xhigh'), modelForStart('gemini-4-neon-low', 'high'), modelForStart('gpt-6.3-astra', 'max'), modelForStart(undefined, 'max')])
            .toEqual(['gemini-4-neon-high', 'gemini-4-neon-low', 'gemini-4-neon-xhigh', 'gemini-4-carbon-high', 'gemini-4-neon-low', 'gpt-6.3-astra', undefined])
    })
})
