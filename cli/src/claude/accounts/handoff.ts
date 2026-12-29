import { claudeAuthFailure, claudeQuotaRefusal, claudeQuotaResetsAt, isAccountWideRefusal, isClaudeAuthFailure, isClaudeQuotaRefusal } from '@matemind/protocol';
import type { SDKMessage } from '../sdk';
import type { AccountProfile, AccountsConfig } from './profiles';
import { SpentAccounts } from './spent';

/** A refusal that does not say when the quota is back: the account is tried again after this long. */
const RETRY_MS = 60 * 60_000;
/** The shortest time a refused account is left alone, so two accounts never take turns without end. */
const LEAST_MS = 60_000;

/** What the StopFailure hook says of a turn: did the account refuse it (quota, login)? */
export function isAccountRefusal(failure: { error: string; text: string }): boolean {
    return ['rate_limit', 'billing_error', 'authentication_failed'].includes(failure.error)
        || isClaudeQuotaRefusal(failure.text) || isClaudeAuthFailure(failure.text);
}

/**
 * Account switching keeps the native transcript: the runner copies the session
 * .jsonl into the target account's config dir and Claude resumes natively, so
 * no handoff prompt or history ledger is needed. Safety here is about timing
 * (idle session, one switch at a time) and scope (same trust group only).
 */
export class AccountHandoff {
    current: AccountProfile;
    automatic: boolean;
    /** Accounts this process may not use, until when (ms). Infinity: a login that failed. */
    private exhausted = new Map<string, number>();
    /** Of these the time is only RETRY_MS: nobody said when the quota is back. */
    private guessed = new Set<string>();
    private turnBeganAt = 0;
    private worked = false;
    /** The last thing the turn itself got was a refusal: it was not done. A rejected rate_limit_event alone does not say so. */
    turnRefused = false;
    private visited = new Set<string>();
    private quotaRejected = false;
    /** The current account's login is gone ("Failed to authenticate …"): every turn on it fails until a switch. */
    private loginFailed = false;
    private switching = false;

    constructor(readonly config: AccountsConfig, private readonly spent: SpentAccounts = new SpentAccounts()) {
        this.current = config.profiles.find(p => p.id === config.initialAccount)!;
        this.automatic = config.autoSwitch;
        this.visited.add(this.current.id);
    }

    /** A message goes to Claude now. */
    turnBegins(now = Date.now()): void {
        this.turnBeganAt = now;
        this.worked = false;
        this.turnRefused = false;
    }

    observe(message: SDKMessage, now = Date.now()): void {
        const event = message as unknown as { type: string; message?: unknown; parent_tool_use_id?: string | null; rate_limit_info?: { status?: string; rateLimitType?: string; resetsAt?: number; isUsingOverage?: boolean } };
        const info = event.rate_limit_info;
        const rejected = event.type === 'rate_limit_event' && info?.status === 'rejected' && !info.isUsingOverage &&
            ['five_hour', 'seven_day', 'seven_day_opus', 'seven_day_sonnet'].includes(info.rateLimitType ?? '');
        // The refused turn's synthetic reply also comes when no rejected rate_limit_event does.
        const text = event.type === 'assistant' ? claudeQuotaRefusal(event.message) : null;
        if (rejected || text) {
            this.quotaRejected = true;
            if (text && !event.parent_tool_use_id) this.turnRefused = true;
            const resetsAt = text ? claudeQuotaResetsAt(text, now) : info?.resetsAt ? info.resetsAt * 1000 : null;
            const known = this.exhausted.get(this.current.id);
            // The event has the time, and the reply after it may name none: the time stays.
            if (resetsAt !== null || !known || known <= now) this.refused(this.current.id, resetsAt, text ? isAccountWideRefusal(text) : ['five_hour', 'seven_day'].includes(info?.rateLimitType ?? ''), now);
            return;
        }
        if (event.type !== 'assistant') return;
        if (claudeAuthFailure(event.message)) {
            this.loginFailed = true;
            if (!event.parent_tool_use_id) this.turnRefused = true;
            this.exhausted.set(this.current.id, Infinity);
            return;
        }
        // A real answer. Not of a sub-agent: its answer can still come after the turn itself was refused.
        if (event.parent_tool_use_id || (event.message as { model?: unknown } | undefined)?.model === '<synthetic>') return;
        this.quotaRejected = false;
        this.loginFailed = false;
        this.turnRefused = false;
        if (this.worked) return;
        this.worked = true;
        this.spent.clear(this.current.id, this.turnBeganAt);
    }

    /** Out of quota until resetsAt (null: nobody said when). wholeAccount: not only one model, so the other sessions of this machine leave it alone too. */
    refused(id: string, resetsAt: number | null, wholeAccount: boolean, now = Date.now()): void {
        const until = Math.max(resetsAt ?? now + RETRY_MS, now + LEAST_MS);
        this.exhausted.set(id, until);
        if (resetsAt === null) this.guessed.add(id);
        else this.guessed.delete(id);
        if (resetsAt !== null && wholeAccount) this.spent.mark(id, until, now);
    }

    /** This process cannot use the account: it is logged out, or its check failed. */
    markExhausted(id: string): void {
        this.exhausted.set(id, Infinity);
    }

    /** Out of quota or logged out, as this process saw it or as another session wrote it down. */
    isOut(id: string, now = Date.now()): boolean {
        return (this.exhausted.get(id) ?? 0) > now || this.spent.until(id, now) !== null;
    }

    /** The next enabled account of the same trust group that has quota. One this process left comes back only when its quota does. */
    candidate(now = Date.now()): AccountProfile | undefined {
        return this.config.profiles.find(p => p.enabled !== false && p.trustGroup === this.current.trustGroup && p.id !== this.current.id
            && !this.isOut(p.id, now) && (!this.visited.has(p.id) || this.exhausted.has(p.id)));
    }

    /** When the first account of the group has quota again (ms). Null: nobody said. */
    resetsAt(now = Date.now()): number | null {
        const times = this.config.profiles.filter(p => p.enabled !== false && p.trustGroup === this.current.trustGroup).flatMap(p => {
            const own = this.exhausted.get(p.id) ?? 0;
            if (own === Infinity) return [];
            const at = Math.max(this.guessed.has(p.id) ? 0 : own, this.spent.until(p.id, now) ?? 0);
            return at > now ? [at] : [];
        });
        return times.length ? Math.min(...times) : null;
    }

    /** The same for the current account alone: with automatic switching off nobody else takes over. */
    ownResetsAt(now = Date.now()): number | null {
        const own = this.exhausted.get(this.current.id) ?? 0;
        return own > now && own !== Infinity && !this.guessed.has(this.current.id) ? own : null;
    }

    /** The quota of the current account is back: it takes the next message itself. */
    recovered(now = Date.now()): boolean {
        if (!this.quotaRejected || this.loginFailed || this.isOut(this.current.id, now)) return false;
        this.quotaRejected = false;
        return true;
    }

    automaticTarget(): AccountProfile | undefined {
        if (!this.automatic || !this.blocked) return undefined;
        return this.candidate();
    }

    get waitingForQuota(): boolean { return this.quotaRejected; }

    get loginExpired(): boolean { return this.loginFailed; }

    /** The current account refuses every turn: over its quota, or logged out. */
    get blocked(): boolean { return this.quotaRejected || this.loginFailed; }

    async prepare(id: string, isBusy: () => boolean, verify: (profile: AccountProfile) => Promise<void>): Promise<AccountProfile> {
        if (this.switching) throw new Error('账号切换已经在进行中');
        const profile = this.config.profiles.find(p => p.id === id);
        if (!profile || profile.enabled === false) throw new Error('账号不存在或已停用');
        if (profile.id === this.current.id) throw new Error('已经使用这个账号');
        if (profile.trustGroup !== this.current.trustGroup) throw new Error('禁止跨授权组迁移会话上下文');
        if (isBusy()) throw new Error('会话仍在执行，暂不能切换账号');
        this.switching = true;
        try {
            await verify(profile);
            // A background turn can start while the read-only identity check is pending.
            if (isBusy()) throw new Error('身份检查期间会话重新变为忙碌，切换已取消');
            return profile;
        } finally { this.switching = false; }
    }

    /** Only call after the previous child has fully stopped. */
    commit(profile: AccountProfile): void {
        this.current = profile;
        this.visited.add(profile.id);
        this.quotaRejected = false;
        this.loginFailed = false;
    }
}
