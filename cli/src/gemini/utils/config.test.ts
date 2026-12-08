import { afterEach, describe, expect, it } from 'vitest';
import {
    DEFAULT_ANTIGRAVITY_MODEL,
    MATEMIND_GEMINI_CLI_ENV,
    isLegacyGeminiCliModel,
    resolveGeminiCliKind,
    resolveGeminiRuntimeConfig
} from './config';

const saved = { cli: process.env[MATEMIND_GEMINI_CLI_ENV], model: process.env.GEMINI_MODEL };

afterEach(() => {
    if (saved.cli === undefined) delete process.env[MATEMIND_GEMINI_CLI_ENV];
    else process.env[MATEMIND_GEMINI_CLI_ENV] = saved.cli;
    if (saved.model === undefined) delete process.env.GEMINI_MODEL;
    else process.env.GEMINI_MODEL = saved.model;
});

describe('Gemini CLI selection', () => {
    it('honours the forced CLI', () => {
        process.env[MATEMIND_GEMINI_CLI_ENV] = 'gemini';
        expect(resolveGeminiCliKind()).toBe('gemini');
        process.env[MATEMIND_GEMINI_CLI_ENV] = 'agy';
        expect(resolveGeminiCliKind()).toBe('agy');
    });

    it('marks only old Gemini CLI models as legacy', () => {
        expect(isLegacyGeminiCliModel('gemini-2.5-pro')).toBe(true);
        expect(isLegacyGeminiCliModel('gemini-3-pro-preview')).toBe(true);
        expect(isLegacyGeminiCliModel('gemini-3.1-pro-preview')).toBe(true);
        expect(isLegacyGeminiCliModel('auto-gemini-3')).toBe(true);
        expect(isLegacyGeminiCliModel('gemini-3.8-flash-high')).toBe(false);
        expect(isLegacyGeminiCliModel('gemini-4-neon-high')).toBe(false);
        expect(isLegacyGeminiCliModel('claude-opus-5-5-high')).toBe(false);
    });

    it('defaults agy to Gemini 4 Neon and skips models agy rejects', () => {
        delete process.env.GEMINI_MODEL;
        expect(resolveGeminiRuntimeConfig({ cli: 'agy', model: 'gemini-2.5-pro' }).model).not.toMatch(/^gemini-2/);
        expect(resolveGeminiRuntimeConfig({ cli: 'agy', model: 'gemini-4-carbon-high' }).model).toBe('gemini-4-carbon-high');
        process.env.GEMINI_MODEL = 'gemini-2.5-flash';
        expect(resolveGeminiRuntimeConfig({ cli: 'agy' }).model).not.toBe('gemini-2.5-flash');
        expect(DEFAULT_ANTIGRAVITY_MODEL).toBe('gemini-4-neon-high');
    });

    it('keeps the old default for Gemini CLI', () => {
        process.env.GEMINI_MODEL = 'gemini-2.5-flash';
        expect(resolveGeminiRuntimeConfig({ cli: 'gemini' }).model).toBe('gemini-2.5-flash');
    });
});
