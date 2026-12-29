import { claudeRemote } from '../claudeRemote';
import type { EnhancedMode } from '../loop';
import { AccountHandoff } from './handoff';
import type { SpentAccounts } from './spent';
import { accountEnvironment, type AccountProfile, type AccountsConfig, verifyAccount } from './profiles';
import { getDefaultClaudeCodePath } from '../sdk/utils';
import { copyFile, mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { getProjectPath } from '../utils/path';
import { fetchClaudeUsageLimits } from '../utils/claudeUsage';

type RemoteOptions = Parameters<typeof claudeRemote>[0] & {
    onAccountState?: (state: import('@matemind/protocol/schemas').ClaudeAccountRuntime) => void;
    /** The account refused the turn and another one takes it over: the turn goes on, it is not over yet. */
    onTurnHeld?: () => void;
    /** The other account answers, or the turn ended in the usual way. */
    onTurnResumed?: () => void;
    /** The account refused the turn and nobody takes it over: it was not done. resetsAt (ms): when it can be tried again, null = not known. */
    onTurnRefused?: (refusal: { reason: 'quota' | 'login'; resetsAt: number | null }) => void;
};

/** A window that blocks every request (5h session or all-model weekly) is full: when the last of them is reset (ms). Null: none is. */
async function usageBlocked(configDir: string): Promise<number | null> {
    const limits = await fetchClaudeUsageLimits(configDir);
    const now = Date.now();
    const full = (limits ?? []).filter(limit => (limit.kind === 'session' || limit.kind === 'weekly_all') && (limit.percent ?? 0) >= 100)
        .map(limit => (limit.resetsAt ?? 0) * 1000).filter(at => at > now);
    return full.length ? Math.max(...full) : null;
}

/** The conversation a start with `--resume <id>` takes up. The session does not know its id before Claude says it. */
function resumedId(args: string[] | undefined): string | null {
    const id = args?.[args.indexOf('--resume') + 1];
    return args?.includes('--resume') && id && !id.startsWith('-') && id.includes('-') ? id : null;
}

/** Opt-in remote-only adapter. Keeps the outer Matemind client/session/queue untouched. */
export class ManagedClaudeRemote {
    readonly handoff: AccountHandoff;
    private initialized = false;
    private poisoned = false;
    // The outer launcher creates a new `claudeRemote` after every abort. A
    // resumed transcript needs one synthetic continuation prompt only on the
    // first launch; replaying it here makes Abort immediately start the turn
    // again.
    private hasLaunched = false;

    constructor(config: AccountsConfig, private readonly verify = verifyAccount, private readonly usageExhausted = usageBlocked, spent?: SpentAccounts) {
        this.handoff = new AccountHandoff(config, spent);
    }

    async run(opts: RemoteOptions, busy: () => boolean): Promise<void> {
        if (this.poisoned) throw new Error('接管进程异常，已禁止自动重试；需要人工检查执行状态');
        const base = { ...process.env, ...opts.claudeEnvVars };
        const envFor = (profile: AccountProfile) => accountEnvironment(base, profile);
        const verify = (profile: AccountProfile) => this.verify(getDefaultClaudeCodePath(), opts.path, envFor(profile), profile);
        const publish = (status: import('@matemind/protocol/schemas').ClaudeAccountRuntime['status']) => opts.onAccountState?.({
            id: this.handoff.current.id, email: this.handoff.current.email, automatic: this.handoff.automatic, status, updatedAt: Date.now()
        });
        const report = (message: string) => opts.onCompletionEvent?.(message);
        const copyTranscript = async (sessionId: string, from: AccountProfile, to: AccountProfile) => {
            const source = join(getProjectPath(opts.path, from.configDir), `${sessionId}.jsonl`);
            const targetDir = getProjectPath(opts.path, to.configDir);
            await mkdir(targetDir, { recursive: true, mode: 0o700 });
            await copyFile(source, join(targetDir, `${sessionId}.jsonl`));
        };
        if (!this.initialized) {
            // A restart loses the in-memory quota state, and the limit that killed the
            // previous process sends no live event here. Ask the usage API first, so the
            // session does not come back onto an account that is still over its limit.
            if (this.handoff.automatic) {
                try {
                    // What a session of this machine heard and wrote down counts first: then nobody has to ask.
                    const out = async (profile: AccountProfile) => {
                        if (this.handoff.isOut(profile.id)) return true;
                        const until = await this.usageExhausted(profile.configDir);
                        if (until !== null) this.handoff.refused(profile.id, until, true);
                        return until !== null;
                    };
                    if (await out(this.handoff.current)) {
                        let target = this.handoff.candidate();
                        while (target && await out(target)) target = this.handoff.candidate();
                        if (target) {
                            const from = this.handoff.current;
                            const conversation = opts.sessionId ?? resumedId(opts.claudeArgs);
                            if (conversation) await copyTranscript(conversation, from, target);
                            this.handoff.commit(target);
                            report(`账号 ${from.email} 仍超限，启动时切换为 ${target.email}`);
                        } else {
                            report(`账号 ${this.handoff.current.email} 仍超限，且同组没有可用账号`);
                        }
                    }
                } catch (error) {
                    // Stay on the configured account; verification below still runs.
                    report(`启动时的额度检查失败：${error instanceof Error ? error.message : String(error)}`);
                }
            }
            await verify(this.handoff.current);
            report(`账号已核验：${this.handoff.current.email}；自动切换${this.handoff.automatic ? '开启' : '关闭'}`);
            publish('verified');
            this.initialized = true;
        }
        let seed: { message: string; mode: EnhancedMode } | null = null;
        let sessionId = opts.sessionId;
        let lastMode: EnhancedMode | null = null;
        let quotaNoticeSent = false;
        /** The message that waits while its turn moves to another account. */
        let carried: { message: string; mode: EnhancedMode } | null = null;
        while (!opts.signal?.aborted) {
            const resumeRequested = !this.hasLaunched && Boolean(sessionId || opts.claudeArgs?.some((arg, index) =>
                ['--resume', '--continue', '-c', '-r'].includes(arg) && (arg !== '--resume' || Boolean(opts.claudeArgs?.[index + 1]))
            ));
            // A manually switched account already has the copied native transcript.
            // Start the resumed Claude process idle; injecting a synthetic prompt
            // would create an unsolicited duplicate turn after an otherwise idle
            // account switch.
            const resumeWithoutMessage = resumeRequested && process.env.MATEMIND_CLAUDE_ACCOUNT_RESUME_IDLE === '1';
            // A line that was asleep: Claude takes up the conversation when the first message comes, with its system prompt.
            const resumeOnMessage = process.env.MATEMIND_CLAUDE_ACCOUNT_RESUME_IDLE === 'message';
            let resumeSeedConsumed = false;
            let prepared: AccountProfile | null = null;
            /** Nobody gave a message yet: a result now is one of a turn Claude began by itself. */
            let waiting = false;
            /** A turn was refused, and it is not said yet what becomes of it. */
            let refused = false;
            /** Claude works on a turn it began by itself, and the message that came meanwhile: it is not read yet. */
            let ownTurn = false, unread: { message: string; mode: EnhancedMode } | null = null;
            const prepare = async (id: string) => {
                const profile = await this.handoff.prepare(id, busy, verify);
                // Only a fully prepared switch (transcript copied) may be committed later.
                if (sessionId) await copyTranscript(sessionId, this.handoff.current, profile);
                prepared = profile;
                publish('switching');
                report(`正在停止旧进程，准备由 ${profile.email} 接管当前 Matemind 会话`);
            };
            // Try each candidate once: one that is logged out too fails its identity check and is skipped.
            const moveAway = async () => {
                for (let target = this.handoff.automaticTarget(); target && lastMode && !busy(); target = this.handoff.automaticTarget()) {
                    try { await prepare(target.id); return true; }
                    catch (error) {
                        report(`${target.email} 接管失败：${error instanceof Error ? error.message : '账号预检失败'}`);
                        this.handoff.markExhausted(target.id);
                    }
                }
                return false;
            };
            try {
                this.hasLaunched = true;
                await claudeRemote({
                    ...opts,
                    sessionId,
                    childEnv: envFor(this.handoff.current),
                    stopChildOnReturn: true,
                    startWithoutMessage: resumeWithoutMessage,
                    onSessionFound: id => { sessionId = id; opts.onSessionFound(id); },
                    onMessage: message => {
                        this.handoff.observe(message);
                        if (message.type === 'assistant') {
                            publish('active');
                            if (waiting) ownTurn = true;
                            if (!this.handoff.turnRefused) opts.onTurnResumed?.();
                        }
                        opts.onMessage(message);
                    },
                    onReady: () => {
                        const missed = ownTurn ? unread : null;
                        ownTurn = false; unread = null;
                        // nextMessage comes right after this and finds out whether another account takes the turn over.
                        if (this.handoff.turnRefused && !waiting) { refused = true; carried = missed; opts.onTurnHeld?.(); return; }
                        opts.onTurnResumed?.();
                        opts.onReady();
                    },
                    nextMessage: async signal => {
                        if (resumeRequested && !resumeWithoutMessage && !resumeOnMessage && !resumeSeedConsumed) {
                            resumeSeedConsumed = true;
                            lastMode = lastMode ?? { permissionMode: 'default' };
                            this.handoff.turnBegins();
                            return { message: '继续当前会话。不要重复已经完成的工作。', mode: lastMode };
                        }
                        if (seed) {
                            const initial = seed; seed = null;
                            this.handoff.turnBegins();
                            return initial;
                        }
                        if (await moveAway()) return null;
                        carried = null;
                        if (this.handoff.blocked && !quotaNoticeSent) {
                            quotaNoticeSent = true;
                            publish('blocked');
                            const what = this.handoff.loginExpired
                                ? `账号 ${this.handoff.current.email} 的登录已失效（要本人重新登录）`
                                : '额度已拒绝';
                            const why = this.handoff.automatic ? '同组没有可接管的账号（都已超限、未登录或本进程已用过）' : '自动切换已关闭';
                            report(`${what}；${why}。可用 /account use <账号标识> 手动切换，不会无限轮换或开启付费兜底。`);
                        }
                        if (refused) {
                            refused = false;
                            if (opts.onTurnRefused) {
                                // An account is there, but work in the background keeps this process: soon, not at the reset.
                                const soon = this.handoff.automaticTarget() ? Date.now() : null;
                                opts.onTurnRefused({ reason: this.handoff.loginExpired ? 'login' : 'quota', resetsAt: soon ?? (this.handoff.automatic ? this.handoff.resetsAt() : this.handoff.ownResetsAt()) });
                            } else opts.onReady();
                        }
                        while (!opts.signal?.aborted && !signal?.aborted) {
                            waiting = true;
                            const next = await opts.nextMessage(signal).finally(() => { waiting = false; });
                            if (!next) return null;
                            lastMode = next.mode;
                            if (/^\/account(?:\s|$)/.test(next.message.trim())) {
                                const parts = next.message.trim().split(/\s+/);
                                if (parts.length === 1 || (parts.length === 2 && parts[1] === 'list')) {
                                    report(this.handoff.config.profiles.map(p => `${p.id}: ${p.email}${p.id === this.handoff.current.id ? '（当前）' : ''}`).join('\n'));
                                } else if (parts.length === 3 && parts[1] === 'auto' && ['on', 'off'].includes(parts[2])) {
                                    this.handoff.automatic = parts[2] === 'on';
                                    publish(this.handoff.blocked ? 'blocked' : 'verified');
                                    report(`自动切换已${this.handoff.automatic ? '开启（后续明确限额事件触发）' : '关闭'}`);
                                } else if (parts.length === 3 && parts[1] === 'use') {
                                    try { await prepare(parts[2]); return null; }
                                    catch (error) { report(error instanceof Error ? error.message : '切换失败'); }
                                } else report('用法：/account list | /account use <账号标识> | /account auto on|off');
                                continue;
                            }
                            // Refused before, and time has passed: this account has quota again, or another one.
                            if (this.handoff.recovered()) quotaNoticeSent = false;
                            else if (await moveAway()) { carried = next; return null; }
                            this.handoff.turnBegins();
                            if (ownTurn) unread = next;
                            return next;
                        }
                        return null;
                    }
                });
            } catch (error) {
                this.poisoned = true;
                throw error;
            }
            if (!prepared || !lastMode || opts.signal?.aborted) return;
            // claudeRemote has awaited actual child close, not merely sent SIGTERM.
            const next = prepared as AccountProfile;
            this.handoff.commit(next);
            publish('handoff');
            opts.onSessionReset?.();
            // Keep the same Claude session ID. The runner copied the transcript
            // into the target account directory, so Claude resumes natively.
            sessionId = sessionId ?? null;
            seed = carried ?? { message: '继续当前会话。不要重复已经完成的工作。', mode: lastMode };
            carried = null;
            quotaNoticeSent = false;
            report(`账号切换为 ${next.email}，继续原会话；Matemind 会话保持不变`);
        }
    }
}
