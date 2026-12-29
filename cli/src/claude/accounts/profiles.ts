import { execFile } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { readFile, realpath } from 'node:fs/promises';
import { isAbsolute, join, relative } from 'node:path';
import { z } from 'zod';

const ProfileSchema = z.object({
    id: z.string().regex(/^[a-z0-9_-]{1,40}$/),
    email: z.email(),
    configDir: z.string().refine(isAbsolute),
    // Same trust group explicitly authorizes sharing this conversation's context.
    trustGroup: z.string().min(1).max(80),
    enabled: z.boolean().optional()
}).strict();
export const AccountsSchema = z.object({
    version: z.literal(1),
    initialAccount: z.string(),
    autoSwitch: z.boolean().default(false),
    profiles: z.array(ProfileSchema).min(1).max(10)
}).strict();
export type AccountProfile = z.infer<typeof ProfileSchema>;
export type AccountsConfig = z.infer<typeof AccountsSchema>;

/** No credentials are stored in this registry. Isolated profiles must be local. */
export async function loadAccounts(home: string): Promise<AccountsConfig> {
    const config = AccountsSchema.parse(JSON.parse(await readFile(join(home, 'claude-accounts.json'), 'utf8')));
    const root = await realpath(join(home, 'claude-accounts'));
    const ids = new Set<string>();
    const paths = new Set<string>();
    const emails = new Set<string>();
    for (const profile of config.profiles) {
        const path = await realpath(profile.configDir);
        const child = relative(root, path);
        if (!child || child.startsWith('..') || isAbsolute(child)) {
            throw new Error('账号目录必须位于独立 MATEMIND_HOME/claude-accounts 内，禁止使用全局登录目录或外部符号链接');
        }
        const email = profile.email.toLowerCase();
        if (ids.has(profile.id) || paths.has(path) || emails.has(email)) {
            throw new Error('账号标识、邮箱与配置目录必须唯一');
        }
        profile.configDir = path;
        ids.add(profile.id); paths.add(path); emails.add(email);
    }
    if (!ids.has(config.initialAccount)) throw new Error('初始账号不在配置中');
    return config;
}

/**
 * A claude.ai login ends at a fixed time (`refreshTokenExpiresAt`, about a month), and a headless
 * machine cannot log in again by itself. A long-lived token from `claude setup-token`, saved in this
 * file inside the account's own config dir, is used instead of the stored login when it is there.
 */
export const OAUTH_TOKEN_FILE = '.matemind-oauth-token';

/** The long-lived token of this account dir, or null. Never logged or returned to a caller outside. */
export function readAccountOAuthToken(configDir: string | undefined): string | null {
    if (!configDir) return null;
    try {
        const token = readFileSync(join(configDir, OAUTH_TOKEN_FILE), 'utf8').trim();
        return /^sk-ant-oat\S+$/.test(token) ? token : null;
    } catch {
        return null;
    }
}

/** Build a fresh child environment; never modify process.env or global credentials. */
export function accountEnvironment(base: NodeJS.ProcessEnv, profile: AccountProfile): NodeJS.ProcessEnv {
    const env = { ...base };
    for (const key of Object.keys(env)) {
        if (key.startsWith('ANTHROPIC_') || key.startsWith('CLAUDE_CODE_OAUTH') || key.startsWith('CLAUDE_CODE_USE_')) {
            delete env[key];
        }
    }
    env.CLAUDE_CONFIG_DIR = profile.configDir;
    env.DISABLE_AUTOUPDATER = '1';
    // Only the token file of this account's own dir; a token from the parent was removed above.
    const token = readAccountOAuthToken(profile.configDir);
    if (token) env.CLAUDE_CODE_OAUTH_TOKEN = token;
    return env;
}

const CHECK_FAILED = '账号身份检查失败，请在隔离目录内登录后重试';
const ANSWER_CUT_OFF = '账号检查没跑完：没有拿到完整的回答，机器可能太忙。这不代表登录失效，先不用重新登录';
const CHECK_TIMEOUT_MS = 15_000;

/**
 * The check gave no answer, so it says nothing about the login: never ask for a new login here.
 * The hub reads 「账号检查没跑完」 as a failed start of this account (isAccountStartFailure). Keep "timed out" and
 * "timeout" out of the text: the hub reads those as "a session may have started", and here none did.
 */
function checkDidNotRun(error: { code?: unknown; signal?: unknown; killed?: boolean }, timeoutMs: number): Error {
    const why = error.killed ? `${timeoutMs / 1000} 秒内没有结果，机器可能太忙`
        : error.signal ? `中途被 ${String(error.signal)} 停掉，机器可能太忙`
        : `claude 没能启动或中途出错（${String(error.code ?? '原因不明').slice(0, 60)}）`;
    return new Error(`账号检查没跑完：${why}。这不代表登录失效，先不用重新登录`);
}

/** Read-only identity check. Never return raw CLI stdout/stderr (may contain secrets). */
export async function verifyAccount(executable: string, cwd: string, env: NodeJS.ProcessEnv, profile: AccountProfile, timeoutMs = CHECK_TIMEOUT_MS): Promise<void> {
    const { exitedNonZero, output } = await new Promise<{ exitedNonZero: boolean; output: string }>((resolve, reject) => {
        execFile(executable, ['auth', 'status', '--json'], { cwd, env, timeout: timeoutMs, maxBuffer: 64 * 1024 }, (error, stdout) => {
            // A logged-out `auth status` exits 1 but still prints its JSON. A spawn error, timeout or signal means the check never ran.
            // killed: the time was up. Claude then often ends by itself with 143, which is a number too.
            if (error && (error.killed || typeof error.code !== 'number')) reject(checkDidNotRun(error, timeoutMs));
            else resolve({ exitedNonZero: error !== null, output: stdout });
        });
    });
    const value = (() => { try { return JSON.parse(output) as unknown; } catch { return null; } })();
    const status = z.object({ loggedIn: z.boolean(), email: z.string().optional(), authMethod: z.string().optional() }).safeParse(value);
    // Nothing, or half of it: on a machine that is out of memory. It says nothing about the login (read as a wrong one,
    // the hub takes the account for logged out and moves its sessions away).
    if (!status.success) throw new Error(ANSWER_CUT_OFF);
    const loggedOut = !status.data.loggedIn;
    if (exitedNonZero && !loggedOut) throw new Error(CHECK_FAILED);
    if (loggedOut) {
        throw new Error(`账号 ${profile.email} 尚未在隔离目录登录，请先执行 CLAUDE_CONFIG_DIR="${profile.configDir}" claude auth login`
            + `（无人值守的机器可改用 claude setup-token，把长期 token 存进 ${join(profile.configDir, OAUTH_TOKEN_FILE)}）`);
    }
    // A long-lived token carries no email in `auth status`. It comes from the token file in this
    // account's own dir (accountEnvironment), so the file location is the identity.
    if (env.CLAUDE_CODE_OAUTH_TOKEN && status.data.loggedIn && status.data.authMethod === 'oauth_token') {
        return;
    }
    const parsed = z.object({
        loggedIn: z.literal(true),
        email: z.string(),
        authMethod: z.literal('claude.ai')
    }).safeParse(value);
    if (!parsed.success || parsed.data.email.toLowerCase() !== profile.email.toLowerCase()) {
        throw new Error('实际登录身份或鉴权方式与账号配置不符，已阻止启动');
    }
}
