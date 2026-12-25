import { describe, expect, it } from 'vitest'
import { CLAUDE_THINK_EFFORT_OPTIONS, CODEX_SERVICE_TIER_OPTIONS, CODEX_THINK_EFFORT_OPTIONS, MODEL_OPTIONS, getModelOptionsForAgent, getThinkEffortOptions } from './types'

describe('NewSession model options', () => {
    it('uses fixed Claude model presets', () => {
        const claudeValues = MODEL_OPTIONS.claude.map((option) => option.value)
        expect(claudeValues).toEqual([
            'auto',
            'claude-fable-5-2',
            'sonnet',
            'opus',
            'haiku',
            'claude-opus-5-5',
            'claude-sonnet-4-6',
            'claude-opus-4-6',
            'claude-haiku-4-5-20251001'
        ])
    })

    it('includes latest Codex model presets', () => {
        const codexValues = MODEL_OPTIONS.codex.map((option) => option.value)
        expect(codexValues.slice(0, 4)).toEqual(['auto', 'gpt-6.3-astra', 'gpt-6.2-sol', 'gpt-6.2-astra'])
        expect(codexValues).toContain('gpt-6.1-terra')
        expect(codexValues).toContain('gpt-6.1-sol')
        expect(codexValues).toContain('gpt-6-astra')
        expect(codexValues).toContain('gpt-6-sol')
        expect(codexValues).toContain('gpt-6-luna')
        expect(codexValues).toContain('gpt-5.6-sol')
        expect(codexValues).toContain('gpt-5.6-terra')
        expect(codexValues).toContain('gpt-5.6-luna')
        expect(codexValues).toContain('gpt-5.5')
        expect(codexValues).toContain('gpt-5.4')
        expect(codexValues).toContain('gpt-5.4-mini')
        expect(codexValues).toContain('gpt-5.3-codex')
    })

    it('offers the Antigravity Gemini 4 models between the default and manual presets', () => {
        const geminiValues = MODEL_OPTIONS.gemini.map((option) => option.value)
        expect(geminiValues[0]).toBe('auto-gemini-3')
        expect(geminiValues.at(-1)).toBe('manual')
        expect(geminiValues).toContain('gemini-4-neon-high')
        expect(geminiValues).toContain('gemini-4-neon-xhigh')
        expect(geminiValues).not.toContain('auto-gemini-2.5')
    })

    it('includes Claude think effort options', () => {
        const thinkEfforts = CLAUDE_THINK_EFFORT_OPTIONS.map((option) => option.value)
        expect(thinkEfforts).toEqual(['max', 'xhigh', 'high', 'auto', 'low', 'medium'])
    })

    it('includes codex think effort options', () => {
        const thinkEfforts = CODEX_THINK_EFFORT_OPTIONS.map((option) => option.value)
        expect(thinkEfforts).toEqual(['xhigh', 'auto', 'low', 'medium', 'high', 'max', 'ultra', 'persistent'])
    })

    it('offers each Codex model only the thinking levels it has', () => {
        const levels = (model?: string) => getThinkEffortOptions('codex', model).map((option) => option.value)
        expect(levels('gpt-6.3-astra')).toContain('persistent')
        expect(levels('gpt-6.2-sol')).toContain('ultra')
        expect(levels('gpt-6.2-sol')).not.toContain('persistent')
        expect(levels('gpt-6-luna')).toContain('max')
        expect(levels('gpt-6-luna')).not.toContain('ultra')
        expect(levels('gpt-5.5')).not.toContain('max')
        expect(levels('gpt-5.5')).toContain('xhigh')
        expect(levels('auto')).toContain('persistent')
        expect(levels('my-custom-model')).toContain('persistent')
        expect(levels()).toContain('persistent')
        expect(getThinkEffortOptions('claude', 'gpt-6.3-astra').map((option) => option.value)).not.toContain('persistent')
    })

    it('includes codex service tier options', () => {
        const serviceTiers = CODEX_SERVICE_TIER_OPTIONS.map((option) => option.value)
        expect(serviceTiers).toEqual(['auto', 'fast', 'flex'])
    })
})


it('filters model options by agent flavor', () => {
    const claudeValues = getModelOptionsForAgent('claude').map((option) => option.value)
    const codexValues = getModelOptionsForAgent('codex').map((option) => option.value)

    expect(claudeValues.every((value) => value === 'auto' || value === 'sonnet' || value === 'opus' || value === 'haiku' || value.startsWith('claude-') || value.startsWith('us.anthropic.') || value.startsWith('global.anthropic.'))).toBe(true)
    expect(claudeValues).not.toContain('gpt-5.5')
    expect(codexValues.filter((value) => value === 'gpt-5.6-sol')).toHaveLength(1)
    expect(claudeValues).toContain('claude-opus-5-5')
    expect(codexValues).toContain('gpt-6-luna')
    expect(codexValues.filter((value) => value === 'gpt-5.5')).toHaveLength(1)
})
