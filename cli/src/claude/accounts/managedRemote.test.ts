import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { claudeRemote } from '../claudeRemote';
import { ManagedClaudeRemote } from './managedRemote';
import type { AccountsConfig } from './profiles';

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
        woken.claudeArgs = ['--resume', '0aa14da2-6cf5-4f43-8f0c-3e5b8f6f0a11'];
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
        const usage = vi.fn(async (configDir: string) => configDir === '/tmp/matemind-test-a');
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
        const managed = new ManagedClaudeRemote(multi, vi.fn(async () => {}), vi.fn(async (configDir: string) => configDir === '/tmp/matemind-test-a'));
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
        const managed = new ManagedClaudeRemote(pool, verify as never, async () => false);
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
