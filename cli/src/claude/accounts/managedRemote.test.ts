import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { claudeRemote } from '../claudeRemote';
import { ManagedClaudeRemote } from './managedRemote';
import type { AccountsConfig } from './profiles';
import { SpentAccounts } from './spent';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { getProjectPath } from '../utils/path';

vi.mock('../claudeRemote', () => ({ claudeRemote: vi.fn() }));
vi.mock('../sdk/utils', () => ({ getDefaultClaudeCodePath: () => '/fake/claude' }));

const config: AccountsConfig = {
    version: 1,
    initialAccount: 'test',
    autoSwitch: false,
    profiles: [{ id: 'test', email: 'test@example.com', configDir: '/tmp/matemind-test-account', trustGroup: 'test' }]
};

function options(sessionId: string | null): Parameters<typeof claudeRemote>[0] {
    return {
        sessionId,
        path: '/tmp/matemind-test-project',
        allowedTools: [],
        hookSettingsPath: '',
        canCallTool: async (_name, input) => ({ behavior: 'allow', updatedInput: (input ?? {}) as Record<string, unknown> }),
        nextMessage: vi.fn(async () => null),
        onReady: vi.fn(),
        isAborted: () => false,
        onSessionFound: vi.fn(),
        onMessage: vi.fn()
    };
}

beforeEach(() => vi.clearAllMocks());

const previousResumeIdle = process.env.MATEMIND_CLAUDE_ACCOUNT_RESUME_IDLE;
afterEach(() => {
    if (previousResumeIdle === undefined) delete process.env.MATEMIND_CLAUDE_ACCOUNT_RESUME_IDLE;
    else process.env.MATEMIND_CLAUDE_ACCOUNT_RESUME_IDLE = previousResumeIdle;
});

describe('受管理 Claude 会话中止后的恢复', () => {
    it('首次恢复历史时继续一次，中止后必须等待用户，不能自动续跑', async () => {
        const controller = new AbortController();
        const managed = new ManagedClaudeRemote(config, vi.fn(async () => {}));
        const initial = options('existing-session');
        vi.mocked(claudeRemote).mockImplementationOnce(async (opts) => {
            expect(await opts.nextMessage()).toMatchObject({ message: '继续当前会话。不要重复已经完成的工作。' });
            controller.abort();
        });
        await managed.run({ ...initial, signal: controller.signal }, () => false);

        const restarted = options('existing-session');
        vi.mocked(claudeRemote).mockImplementationOnce(async (opts) => {
            expect(await opts.nextMessage()).toBeNull();
        });
        await managed.run(restarted, () => false);
        expect(restarted.nextMessage).toHaveBeenCalledOnce();
    });

    it('休眠后唤醒：等第一条消息来了才接上原对话，不注入继续指令，也不提前启动', async () => {
        process.env.MATEMIND_CLAUDE_ACCOUNT_RESUME_IDLE = 'message';
        const managed = new ManagedClaudeRemote(config, vi.fn(async () => {}));
        const woken = options(null);
        woken.claudeArgs = ['--resume', '11111111-2222-4333-8444-555555555555'];
        woken.nextMessage = vi.fn(async () => ({ message: '接着做', mode: { permissionMode: 'default' as const, appendSystemPrompt: '你是测试员' } }));
        vi.mocked(claudeRemote).mockImplementationOnce(async (opts) => {
            expect(opts.startWithoutMessage).toBe(false);
            expect(await opts.nextMessage()).toMatchObject({ message: '接着做', mode: { appendSystemPrompt: '你是测试员' } });
        });
        await managed.run(woken, () => false);
        expect(woken.nextMessage).toHaveBeenCalledOnce();
    });

    it('新建会话获得历史 ID 后，中止重启也不能注入继续指令', async () => {
        const managed = new ManagedClaudeRemote(config, vi.fn(async () => {}));
        const first = options(null);
        first.nextMessage = vi.fn(async () => ({ message: '用户任务', mode: { permissionMode: 'acceptEdits' as const } }));
        vi.mocked(claudeRemote).mockImplementationOnce(async (opts) => {
            expect(await opts.nextMessage()).toMatchObject({ message: '用户任务' });
            opts.onSessionFound('new-session');
        });
        await managed.run(first, () => false);

        const restarted = options('new-session');
        vi.mocked(claudeRemote).mockImplementationOnce(async (opts) => {
            expect(await opts.nextMessage()).toBeNull();
        });
        await managed.run(restarted, () => false);
        expect(restarted.nextMessage).toHaveBeenCalledOnce();
    });

    it('中止后保留用户真实消息及权限模式，不用合成提示词覆盖', async () => {
        const managed = new ManagedClaudeRemote(config, vi.fn(async () => {}));
        vi.mocked(claudeRemote).mockImplementation(async (opts) => { await opts.nextMessage(); });
        await managed.run(options('existing-session'), () => false);

        const restarted = options('existing-session');
        const message = { message: '改做另一件事', mode: { permissionMode: 'acceptEdits' as const } };
        restarted.nextMessage = vi.fn(async () => message);
        vi.mocked(claudeRemote).mockImplementationOnce(async (opts) => {
            expect(await opts.nextMessage()).toEqual(message);
        });
        await managed.run(restarted, () => false);
    });

    it('启动时当前账号仍超限，先切到同组可用账号再核验', async () => {
        const multi: AccountsConfig = {
            version: 1,
            initialAccount: 'a',
            autoSwitch: true,
            profiles: [
                { id: 'a', email: 'a@example.com', configDir: '/tmp/matemind-test-a', trustGroup: 'test' },
                { id: 'b', email: 'b@example.com', configDir: '/tmp/matemind-test-b', trustGroup: 'test' }
            ]
        };
        const usage = vi.fn(async (configDir: string) => configDir === '/tmp/matemind-test-a' ? Date.now() + 3_600_000 : null);
        const managed = new ManagedClaudeRemote(multi, vi.fn(async () => {}), usage);
        vi.mocked(claudeRemote).mockImplementationOnce(async (opts) => { await opts.nextMessage(); });
        await managed.run(options(null), () => false);
        expect(managed.handoff.current.id).toBe('b');
        expect(usage).toHaveBeenCalledWith('/tmp/matemind-test-a');
        expect(usage).toHaveBeenCalledWith('/tmp/matemind-test-b');
    });

    it('启动切换时转录拷贝失败，留在原账号继续核验，不中断启动', async () => {
        const multi: AccountsConfig = {
            version: 1,
            initialAccount: 'a',
            autoSwitch: true,
            profiles: [
                { id: 'a', email: 'a@example.com', configDir: '/tmp/matemind-test-a', trustGroup: 'test' },
                { id: 'b', email: 'b@example.com', configDir: '/tmp/matemind-test-missing-' + Date.now(), trustGroup: 'test' }
            ]
        };
        const managed = new ManagedClaudeRemote(multi, vi.fn(async () => {}), vi.fn(async (configDir: string) => configDir === '/tmp/matemind-test-a' ? Date.now() + 3_600_000 : null));
        vi.mocked(claudeRemote).mockImplementationOnce(async (opts) => { await opts.nextMessage(); });
        // 源账号目录里没有这个会话的转录文件，拷贝必然失败。
        await managed.run(options('missing-transcript-session'), () => false);
        expect(managed.handoff.current.id).toBe('a');
        expect(claudeRemote).toHaveBeenCalledOnce();
    });

    it('显式切换账号时从历史会话空闲启动，不注入继续提示词', async () => {
        process.env.MATEMIND_CLAUDE_ACCOUNT_RESUME_IDLE = '1';
        const managed = new ManagedClaudeRemote(config, vi.fn(async () => {}));
        const initial = options('existing-session');
        const message = { message: '切换账号后的新任务', mode: { permissionMode: 'default' as const } };
        initial.nextMessage = vi.fn(async () => message);
        const controller = new AbortController();
        vi.mocked(claudeRemote).mockImplementationOnce(async (opts) => {
            expect(opts.startWithoutMessage).toBe(true);
            expect(await opts.nextMessage()).toEqual(message);
            controller.abort();
        });

        await managed.run({ ...initial, signal: controller.signal }, () => false);
        expect(initial.nextMessage).toHaveBeenCalledOnce();
    });

    it('登录失效后跳过同样未登录的账号，切到能核验的账号并继续', async () => {
        const pool: AccountsConfig = {
            version: 1, initialAccount: 'a', autoSwitch: true,
            profiles: ['a', 'b', 'c'].map(id => ({ id, email: `${id}@example.com`, configDir: `/tmp/matemind-${id}`, trustGroup: 'personal' }))
        };
        const verify = vi.fn(async (_path: string, _cwd: string, _env: unknown, profile: { id: string }) => {
            if (profile.id === 'b') throw new Error('尚未在隔离目录登录');
        });
        const managed = new ManagedClaudeRemote(pool, verify as never, async () => null);
        const initial = options(null);
        const reports: string[] = [];
        const user = { message: '干活', mode: { permissionMode: 'default' as const } };
        initial.nextMessage = vi.fn(async () => user);
        const controller = new AbortController();
        vi.mocked(claudeRemote)
            .mockImplementationOnce(async (opts) => {
                expect(await opts.nextMessage()).toEqual(user);
                opts.onMessage({ type: 'assistant', message: { model: '<synthetic>', role: 'assistant', content: [{ type: 'text', text: 'Failed to authenticate: this login reached its time limit and cannot be renewed.' }] } } as never);
                expect(await opts.nextMessage()).toBeNull();
            })
            .mockImplementationOnce(async (opts) => {
                expect((await opts.nextMessage())?.message).toContain('继续当前会话');
                controller.abort();
            });

        await managed.run({ ...initial, signal: controller.signal, onCompletionEvent: (m: string) => { reports.push(m); } } as never, () => false);
        expect(managed.handoff.current.id).toBe('c');
        expect(reports.some(r => r.includes('b@example.com 接管失败'))).toBe(true);
        expect(reports.some(r => r.includes('账号切换为 c@example.com'))).toBe(true);
    });
});

/** What Claude Code writes in the place of an answer when the quota is used up. */
const WEEKLY = "You've hit your weekly limit · resets Dec 11 at 11am (Asia/Tokyo)";
const RESET = Date.parse('2026-12-11T11:00:00+09:00');
type Remote = Parameters<typeof claudeRemote>[0];

describe('额度用完时，这一轮还没结束', () => {
    const pool = (ids: string[], autoSwitch = true): AccountsConfig => ({
        version: 1, initialAccount: ids[0]!, autoSwitch,
        profiles: ids.map(id => ({ id, email: `${id}@example.com`, configDir: `/tmp/matemind-quota-${id}`, trustGroup: 'personal' }))
    });
    const mode = { permissionMode: 'default' as const };
    const refuse = (opts: Remote, text = WEEKLY) => {
        opts.onMessage({ type: 'assistant', message: { model: '<synthetic>', role: 'assistant', content: [{ type: 'text', text }] } } as never);
        opts.onReady();
    };
    const answer = (opts: Remote, extra: object = {}) => opts.onMessage({ type: 'assistant', message: { model: 'claude-opus-5-5', role: 'assistant', content: [{ type: 'text', text: '做好了' }] }, ...extra } as never);
    /** What the rest of the CLI hears of the turn, in order. */
    const run = (config: AccountsConfig, words: string[], over: object = {}, spent = new SpentAccounts()) => {
        const heard: string[] = [], refusals: { reason: string; resetsAt: number | null }[] = [], controller = new AbortController();
        const managed = new ManagedClaudeRemote(config, vi.fn(async () => {}), async () => null, spent);
        const queue = words.map(message => ({ message, mode }));
        const opts = {
            ...options(null), signal: controller.signal,
            nextMessage: vi.fn(async () => queue.shift() ?? null),
            onReady: () => { heard.push('ready'); },
            onTurnHeld: () => { heard.push('held'); },
            onTurnResumed: () => { if (heard.at(-1) !== 'resumed') heard.push('resumed'); },
            onTurnRefused: (r: { reason: string; resetsAt: number | null }) => { heard.push('refused'); refusals.push(r); },
            ...over
        };
        return { managed, heard, refusals, stop: () => controller.abort(), start: (busy = () => false) => managed.run(opts as never, busy) };
    };

    beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'], now: Date.parse('2026-12-08T22:00:00+09:00') }); });
    afterEach(() => vi.useRealTimers());

    it('换得到账号：不报结束，换好后接着做同一轮，做完才报一次', async () => {
        const t = run(pool(['a', 'b']), ['干活']);
        vi.mocked(claudeRemote)
            .mockImplementationOnce(async (opts) => {
                expect((await opts.nextMessage())?.message).toBe('干活');
                refuse(opts);
                expect(await opts.nextMessage()).toBeNull();
                expect(t.heard).toEqual(['held']);
            })
            .mockImplementationOnce(async (opts) => {
                expect((await opts.nextMessage())?.message).toContain('继续当前会话');
                expect(t.heard).toEqual(['held']);
                answer(opts); opts.onReady();
                t.stop();
            });
        await t.start();
        expect(t.managed.handoff.current.id).toBe('b');
        expect(t.heard).toEqual(['held', 'resumed', 'ready']);
    });

    it('下一个账号也用完了：再换一个，中间不报结束', async () => {
        const t = run(pool(['a', 'b', 'c']), ['干活']);
        const refusedOnce = async (opts: Remote) => { await opts.nextMessage(); refuse(opts); expect(await opts.nextMessage()).toBeNull(); };
        vi.mocked(claudeRemote).mockImplementationOnce(refusedOnce).mockImplementationOnce(refusedOnce)
            .mockImplementationOnce(async (opts) => { await opts.nextMessage(); answer(opts); opts.onReady(); t.stop(); });
        await t.start();
        expect(t.managed.handoff.current.id).toBe('c');
        expect(t.heard.filter(x => x === 'ready' || x === 'refused')).toEqual(['ready']);
    });

    it('没有账号可用：报没做成和恢复时间，不报成功', async () => {
        const t = run(pool(['a', 'b']), ['干活']);
        const spent = async (opts: Remote) => { await opts.nextMessage(); refuse(opts); await opts.nextMessage(); };
        vi.mocked(claudeRemote).mockImplementationOnce(spent).mockImplementationOnce(spent);
        await t.start();
        expect(t.heard).not.toContain('ready');
        expect(t.refusals).toEqual([{ reason: 'quota', resetsAt: RESET }]);
    });

    it('自动切换关着：不换，报没做成', async () => {
        const t = run(pool(['a', 'b'], false), ['干活']);
        vi.mocked(claudeRemote).mockImplementationOnce(async (opts) => { await opts.nextMessage(); refuse(opts); await opts.nextMessage(); });
        await t.start();
        expect(t.managed.handoff.current.id).toBe('a');
        expect(t.refusals).toEqual([{ reason: 'quota', resetsAt: RESET }]);
    });

    it('拒绝里没写几点恢复：恢复时间写不知道，不猜', async () => {
        const t = run(pool(['a']), ['干活']);
        vi.mocked(claudeRemote).mockImplementationOnce(async (opts) => { await opts.nextMessage(); refuse(opts, "You're out of usage credits. Switch to another model"); await opts.nextMessage(); });
        await t.start();
        expect(t.refusals).toEqual([{ reason: 'quota', resetsAt: null }]);
    });

    it('全用完以后到点了：这个账号自己接下一句，不再换', async () => {
        const t = run(pool(['a']), ['干活', '干活']);
        vi.mocked(claudeRemote).mockImplementationOnce(async (opts) => {
            await opts.nextMessage(); refuse(opts);
            vi.setSystemTime(RESET + 30_000);
            expect((await opts.nextMessage())?.message).toBe('干活');
            answer(opts); opts.onReady();
            t.stop();
        });
        await t.start();
        expect(t.heard).toEqual(['held', 'refused', 'resumed', 'ready']);
    });

    it('全用完以后别的账号先恢复：带着那句话换过去，不丢，也只发一次', async () => {
        const nextMessage = vi.fn().mockResolvedValueOnce({ message: '干活', mode })
            .mockImplementationOnce(async () => { vi.setSystemTime(Date.parse('2026-12-08T23:01:00+09:00')); return { message: '干活（再来）', mode }; });
        const t = run(pool(['a', 'b']), [], { nextMessage });
        vi.mocked(claudeRemote)
            .mockImplementationOnce(async (opts) => { await opts.nextMessage(); refuse(opts, "You've hit your session limit · resets 11pm (Asia/Tokyo)"); await opts.nextMessage(); })
            .mockImplementationOnce(async (opts) => {
                await opts.nextMessage(); refuse(opts);
                expect(await opts.nextMessage()).toBeNull();
            })
            .mockImplementationOnce(async (opts) => { expect((await opts.nextMessage())?.message).toBe('干活（再来）'); answer(opts); opts.onReady(); t.stop(); });
        await t.start();
        expect(t.managed.handoff.current.id).toBe('a');
        expect(t.refusals).toEqual([{ reason: 'quota', resetsAt: Date.parse('2026-12-08T23:00:00+09:00') }]);
        expect(t.heard.at(-1)).toBe('ready');
    });

    it('拒绝之后又能答了（换了模型、买了额度）：那一轮照常算做完', async () => {
        const t = run(pool(['a'], false), ['干活', '再来']);
        vi.mocked(claudeRemote).mockImplementationOnce(async (opts) => {
            await opts.nextMessage(); refuse(opts, "You've reached your Fable limit. Switch to another model");
            await opts.nextMessage(); answer(opts); opts.onReady(); t.stop();
        });
        await t.start();
        expect(t.heard).toEqual(['held', 'refused', 'resumed', 'ready']);
    });

    it('答完了才来一个限额事件：这一轮已经做完，照常报成功，不重做', async () => {
        const t = run(pool(['a'], false), ['干活']);
        vi.mocked(claudeRemote).mockImplementationOnce(async (opts) => {
            await opts.nextMessage(); answer(opts);
            opts.onMessage({ type: 'rate_limit_event', rate_limit_info: { status: 'rejected', rateLimitType: 'seven_day', resetsAt: RESET / 1000 } } as never);
            opts.onReady(); await opts.nextMessage(); t.stop();
        });
        await t.start();
        expect(t.heard).toEqual(['resumed', 'ready']);
    });

    it('后台还有活、暂时换不了：报没做成，让后台马上再送一次', async () => {
        const t = run(pool(['a', 'b']), ['干活']);
        vi.mocked(claudeRemote).mockImplementationOnce(async (opts) => { await opts.nextMessage(); refuse(opts); await opts.nextMessage(); });
        await t.start(() => true);
        expect(t.refusals).toEqual([{ reason: 'quota', resetsAt: Date.now() }]);
    });

    it('Claude 自己开的一轮被拒，中途进来的话还没读：换账号后送的是那句话', async () => {
        let give: (m: unknown) => void = () => {};
        const later = new Promise(resolve => { give = resolve; });
        const nextMessage = vi.fn().mockResolvedValueOnce({ message: '第一句', mode }).mockImplementationOnce(() => later).mockResolvedValue(null);
        const t = run(pool(['a', 'b']), [], { nextMessage });
        vi.mocked(claudeRemote)
            .mockImplementationOnce(async (opts) => {
                await opts.nextMessage(); answer(opts); opts.onReady();
                const pending = opts.nextMessage();
                await Promise.resolve(); await Promise.resolve();
                answer(opts);
                give({ message: '第二句', mode });
                expect((await pending)?.message).toBe('第二句');
                refuse(opts);
                expect(await opts.nextMessage()).toBeNull();
            })
            .mockImplementationOnce(async (opts) => { expect((await opts.nextMessage())?.message).toBe('第二句'); t.stop(); });
        await t.start();
    });

    describe('先选还有额度的账号', () => {
        const dir = mkdtempSync(join(tmpdir(), 'matemind-spent-'));
        const local = (ids: string[]): AccountsConfig => ({ ...pool(ids), profiles: ids.map(id => ({ id, email: `${id}@example.com`, configDir: join(dir, id), trustGroup: 'personal' })) });
        afterEach(() => rmSync(join(dir, 'claude-accounts-spent.json'), { force: true }));

        it('一个会话被拒，下一个新会话直接用别的账号，不再碰一次', async () => {
            const first = run(local(['a', 'b']), ['干活'], {}, new SpentAccounts(dir));
            vi.mocked(claudeRemote).mockImplementationOnce(async (opts) => { await opts.nextMessage(); refuse(opts); first.stop(); });
            await first.start();
            expect(JSON.parse(readFileSync(join(dir, 'claude-accounts-spent.json'), 'utf8'))).toMatchObject({ a: { until: RESET } });

            const second = run(local(['a', 'b']), ['干活'], {}, new SpentAccounts(dir));
            vi.mocked(claudeRemote).mockImplementationOnce(async (opts) => {
                expect(opts.childEnv?.CLAUDE_CONFIG_DIR).toBe(join(dir, 'b'));
                await opts.nextMessage(); second.stop();
            });
            await second.start();
            expect(second.managed.handoff.current.id).toBe('b');

            // Its quota is back: it goes first again.
            vi.setSystemTime(RESET + 1000);
            const third = run(local(['a', 'b']), ['干活'], {}, new SpentAccounts(dir));
            vi.mocked(claudeRemote).mockImplementationOnce(async (opts) => { await opts.nextMessage(); third.stop(); });
            await third.start();
            expect(third.managed.handoff.current.id).toBe('a');
        });

        it('续开的会话（只有 --resume）换账号时，原对话跟着过去', async () => {
            const spent = new SpentAccounts(dir), id = '11111111-2222-4333-8444-555555555555';
            spent.mark('a', RESET);
            const from = getProjectPath('/tmp/matemind-test-project', join(dir, 'a'));
            mkdirSync(from, { recursive: true }); writeFileSync(join(from, `${id}.jsonl`), 'talk');
            const t = run(local(['a', 'b']), ['接着做'], { claudeArgs: ['--resume', id] }, spent);
            vi.mocked(claudeRemote).mockImplementationOnce(async () => { t.stop(); });
            await t.start();
            expect(t.managed.handoff.current.id).toBe('b');
            expect(readFileSync(join(getProjectPath('/tmp/matemind-test-project', join(dir, 'b')), `${id}.jsonl`), 'utf8')).toBe('talk');
        });

        it('只是一个模型的额度：不写给别的会话；答得出来的账号从记录里去掉', async () => {
            const spent = new SpentAccounts(dir);
            const t = run(local(['a', 'b']), ['干活'], {}, spent);
            vi.mocked(claudeRemote).mockImplementationOnce(async (opts) => { await opts.nextMessage(); refuse(opts, "You've hit your Fable limit · resets Dec 11, 8pm (Asia/Tokyo)"); t.stop(); });
            await t.start();
            expect(spent.until('a')).toBeNull();

            spent.mark('a', RESET);
            vi.setSystemTime(Date.now() + 5000);
            const pinned = run({ ...local(['a', 'b']), autoSwitch: false }, ['干活'], {}, spent);
            vi.mocked(claudeRemote).mockImplementationOnce(async (opts) => { await opts.nextMessage(); answer(opts); pinned.stop(); });
            await pinned.start();
            expect(spent.until('a')).toBeNull();
        });
    });
});
