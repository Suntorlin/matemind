import { AcpSdkBackend } from '@/agent/backends/acp';
import {
    GEMINI_API_KEY_ENV,
    GOOGLE_API_KEY_ENV,
    buildGeminiEnv,
    resolveGeminiCliKind,
    resolveGeminiPromptTimeoutMs,
    resolveGeminiRuntimeConfig
} from './config';

function filterEnv(env: NodeJS.ProcessEnv): Record<string, string> {
    const result: Record<string, string> = {};
    for (const [key, value] of Object.entries(env)) {
        if (value !== undefined) {
            result[key] = value;
        }
    }
    return result;
}

export function createGeminiBackend(opts: {
    model?: string;
    token?: string;
    resumeSessionId?: string | null;
    hookSettingsPath?: string;
    cwd?: string;
    permissionMode?: string;
}): AcpSdkBackend {
    const cli = resolveGeminiCliKind();
    const { model, token } = resolveGeminiRuntimeConfig({
        model: opts.model,
        token: opts.token,
        cli
    });

    if (cli === 'agy') {
        // Antigravity CLI: signs in with its own Google login (subscription). It has no
        // --model or --resume flag; the model is set per session with session/set_model.
        const args = ['acp'];
        if (opts.permissionMode === 'yolo' || opts.permissionMode === 'safe-yolo') {
            args.push('--dangerously-skip-permissions');
        }
        const env = filterEnv({ ...process.env });
        // An old Gemini CLI token must not switch agy to API-key billing.
        if (!process.env[GEMINI_API_KEY_ENV]) delete env[GEMINI_API_KEY_ENV];
        if (!process.env[GOOGLE_API_KEY_ENV]) delete env[GOOGLE_API_KEY_ENV];
        if (opts.cwd) env.GEMINI_PROJECT_DIR = opts.cwd;
        return new AcpSdkBackend({
            command: 'agy',
            args,
            env,
            sessionModel: model,
            promptTimeoutMs: resolveGeminiPromptTimeoutMs()
        });
    }

    const args = ['--experimental-acp'];
    if (opts.resumeSessionId) {
        args.push('--resume', opts.resumeSessionId);
    }
    if (model) {
        args.push('--model', model);
    }
    if (opts.permissionMode === 'yolo' || opts.permissionMode === 'safe-yolo') {
        args.push('--yolo');
    }

    const env = buildGeminiEnv({
        model,
        token,
        hookSettingsPath: opts.hookSettingsPath,
        cwd: opts.cwd
    });

    return new AcpSdkBackend({
        command: 'gemini',
        args,
        env: filterEnv(env),
        promptTimeoutMs: resolveGeminiPromptTimeoutMs()
    });
}
