import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, join } from 'node:path';
import { logger } from '@/ui/logger';

export const GEMINI_API_KEY_ENV = 'GEMINI_API_KEY';
export const GOOGLE_API_KEY_ENV = 'GOOGLE_API_KEY';
export const GEMINI_MODEL_ENV = 'GEMINI_MODEL';
export const MATEMIND_GEMINI_PROMPT_TIMEOUT_MS_ENV = 'MATEMIND_GEMINI_PROMPT_TIMEOUT_MS';
export const DEFAULT_GEMINI_MODEL = 'gemini-2.5-pro';
export const DEFAULT_ANTIGRAVITY_MODEL = 'gemini-4-neon-high';
/** `gemini` forces the old Gemini CLI. `agy` forces Antigravity CLI. Unset: use agy when it is on PATH. */
export const MATEMIND_GEMINI_CLI_ENV = 'MATEMIND_GEMINI_CLI';

export type GeminiCliKind = 'gemini' | 'agy';

function isOnPath(command: string): boolean {
    const dirs = (process.env.PATH ?? '').split(delimiter).filter(Boolean);
    return dirs.some((dir) => existsSync(join(dir, command)));
}

/**
 * Google moved Google AI Pro / Ultra subscriptions and the Gemini 4 models from Gemini CLI
 * to Antigravity CLI (`agy`) on 2026-06-18. Prefer agy when it is installed.
 */
export function resolveGeminiCliKind(): GeminiCliKind {
    const forced = process.env[MATEMIND_GEMINI_CLI_ENV]?.trim().toLowerCase();
    if (forced === 'gemini') return 'gemini';
    if (forced === 'agy' || forced === 'antigravity') return 'agy';
    return isOnPath('agy') ? 'agy' : 'gemini';
}

/** Models that only the old Gemini CLI knows. Antigravity CLI rejects them. */
export function isLegacyGeminiCliModel(model: string): boolean {
    return /^(auto-)?gemini-(1|2|3)(\.|-|$)/.test(model) && !/^gemini-3\.8-/.test(model);
}
export const DEFAULT_GEMINI_PROMPT_TIMEOUT_MS = 30 * 60 * 1000;

export type GeminiLocalConfig = {
    token?: string;
    model?: string;
};

const GEMINI_DIR = join(homedir(), '.gemini');
const SETTINGS_PATH = join(GEMINI_DIR, 'settings.json');
const CONFIG_PATH = join(GEMINI_DIR, 'config.json');
const OAUTH_PATH = join(GEMINI_DIR, 'oauth_creds.json');

function readJsonFile(path: string): Record<string, unknown> | null {
    if (!existsSync(path)) {
        return null;
    }

    try {
        const raw = readFileSync(path, 'utf-8');
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed === 'object') {
            return parsed as Record<string, unknown>;
        }
    } catch (error) {
        logger.debug(`[gemini-config] Failed to read ${path}: ${error}`);
    }

    return null;
}

function extractModel(settings: Record<string, unknown>): string | undefined {
    const modelEntry = settings.model;
    if (modelEntry && typeof modelEntry === 'object') {
        const name = (modelEntry as Record<string, unknown>).name;
        if (typeof name === 'string' && name.trim().length > 0) {
            return name.trim();
        }
    }

    const model = settings.model;
    if (typeof model === 'string' && model.trim().length > 0) {
        return model.trim();
    }

    return undefined;
}

function extractToken(settings: Record<string, unknown>): string | undefined {
    const tokenKeys = ['access_token', 'token', 'apiKey', GEMINI_API_KEY_ENV, GOOGLE_API_KEY_ENV];
    for (const key of tokenKeys) {
        const value = settings[key];
        if (typeof value === 'string' && value.trim().length > 0) {
            return value.trim();
        }
    }
    return undefined;
}

export function readGeminiLocalConfig(): GeminiLocalConfig {
    const settingsFile = readJsonFile(SETTINGS_PATH);
    const configFile = readJsonFile(CONFIG_PATH);
    const oauthFile = readJsonFile(OAUTH_PATH);

    const model = settingsFile ? extractModel(settingsFile) : undefined;
    const token = oauthFile
        ? extractToken(oauthFile)
        : configFile
            ? extractToken(configFile)
            : undefined;

    return {
        model,
        token
    };
}

export function resolveGeminiRuntimeConfig(opts: {
    model?: string;
    token?: string;
    cli?: GeminiCliKind;
} = {}): { model: string; token?: string } {
    const local = readGeminiLocalConfig();
    const cli = opts.cli ?? resolveGeminiCliKind();

    const candidates = [opts.model, process.env[GEMINI_MODEL_ENV], local.model];
    const model = cli === 'agy'
        ? candidates.find((value) => value && !isLegacyGeminiCliModel(value)) ?? DEFAULT_ANTIGRAVITY_MODEL
        : candidates.find((value) => value) ?? DEFAULT_GEMINI_MODEL;

    const token = opts.token
        ?? process.env[GEMINI_API_KEY_ENV]
        ?? process.env[GOOGLE_API_KEY_ENV]
        ?? local.token;

    return { model, token };
}

export function resolveGeminiPromptTimeoutMs(): number {
    const raw = process.env[MATEMIND_GEMINI_PROMPT_TIMEOUT_MS_ENV];
    if (raw === undefined) {
        return DEFAULT_GEMINI_PROMPT_TIMEOUT_MS;
    }

    const normalized = raw.trim();
    if (normalized.length === 0) {
        return DEFAULT_GEMINI_PROMPT_TIMEOUT_MS;
    }

    const parsed = Number(normalized);
    if (!Number.isFinite(parsed)) {
        logger.debug(`[gemini-config] Invalid ${MATEMIND_GEMINI_PROMPT_TIMEOUT_MS_ENV}: "${raw}". Using default ${DEFAULT_GEMINI_PROMPT_TIMEOUT_MS}ms`);
        return DEFAULT_GEMINI_PROMPT_TIMEOUT_MS;
    }

    if (parsed <= 0) {
        return Number.POSITIVE_INFINITY;
    }

    return Math.floor(parsed);
}

export function buildGeminiEnv(opts: {
    model?: string;
    token?: string;
    hookSettingsPath?: string;
    cwd?: string;
}): NodeJS.ProcessEnv {
    const env: NodeJS.ProcessEnv = {
        ...process.env
    };

    if (opts.model) {
        env[GEMINI_MODEL_ENV] = opts.model;
    }

    if (opts.token && !env[GEMINI_API_KEY_ENV] && !env[GOOGLE_API_KEY_ENV]) {
        env[GEMINI_API_KEY_ENV] = opts.token;
    }

    if (opts.hookSettingsPath) {
        env.GEMINI_CLI_SYSTEM_SETTINGS_PATH = opts.hookSettingsPath;
    }

    if (opts.cwd) {
        env.GEMINI_PROJECT_DIR = opts.cwd;
    }

    return env;
}
