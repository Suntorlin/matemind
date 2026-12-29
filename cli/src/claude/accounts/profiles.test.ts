import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { chmod, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { accountEnvironment, OAUTH_TOKEN_FILE, readAccountOAuthToken, verifyAccount } from './profiles';

const profile = { id: 'work', email: 'work@example.com', configDir: '/tmp/matemind-accounts/work', trustGroup: 'personal' };

describe('managed Claude account environment', () => {
    it('does not leak global Claude credentials into an isolated child', () => {
        const env = accountEnvironment({ ANTHROPIC_API_KEY: 'secret', CLAUDE_CODE_OAUTH_TOKEN: 'old', PATH: '/bin' }, profile);
        expect(env.ANTHROPIC_API_KEY).toBeUndefined();
        expect(env.CLAUDE_CODE_OAUTH_TOKEN).toBeUndefined();
        expect(env.CLAUDE_CONFIG_DIR).toBe('/tmp/matemind-accounts/work');
    });
});

describe('long-lived token of a managed account', () => {
    let dir: string;
    beforeEach(async () => { dir = await mkdtemp(join(tmpdir(), 'matemind-token-test-')); });
    afterEach(async () => { await rm(dir, { recursive: true, force: true }); });

    it('passes the token file of the account dir to the child, not a token from the parent', async () => {
        const own = { ...profile, configDir: join(dir, 'work') };
        await mkdir(own.configDir);
        expect(accountEnvironment({ CLAUDE_CODE_OAUTH_TOKEN: 'parent' }, own).CLAUDE_CODE_OAUTH_TOKEN).toBeUndefined();
        await writeFile(join(own.configDir, OAUTH_TOKEN_FILE), 'sk-ant-oat01-abc\n');
        expect(accountEnvironment({ CLAUDE_CODE_OAUTH_TOKEN: 'parent' }, own).CLAUDE_CODE_OAUTH_TOKEN).toBe('sk-ant-oat01-abc');
    });
    it('ignores a file that does not hold a Claude OAuth token', async () => {
        await writeFile(join(dir, OAUTH_TOKEN_FILE), 'not a token');
        expect(readAccountOAuthToken(dir)).toBeNull();
        expect(readAccountOAuthToken(undefined)).toBeNull();
    });
});

describe('managed Claude account identity check', () => {
    let dir: string;
    beforeEach(async () => { dir = await mkdtemp(join(tmpdir(), 'matemind-verify-test-')); });
    afterEach(async () => { await rm(dir, { recursive: true, force: true }); });
    // Stand-in for `claude auth status --json`: fixed stdout and exit code.
    const fakeClaude = async (stdout: string, exitCode: number) => {
        const file = join(dir, 'claude');
        await writeFile(file, `#!/bin/sh\nprintf '%s' '${stdout}'\nexit ${exitCode}\n`);
        await chmod(file, 0o755);
        return file;
    };

    it('tells a logged-out profile how to log in even though auth status exits 1', async () => {
        const claude = await fakeClaude('{"loggedIn":false,"authMethod":"none"}', 1);
        await expect(verifyAccount(claude, dir, {}, profile)).rejects.toThrow('尚未在隔离目录登录');
        await expect(verifyAccount(claude, dir, {}, profile)).rejects.toThrow('CLAUDE_CONFIG_DIR="/tmp/matemind-accounts/work" claude auth login');
    });
    it('accepts the configured identity and blocks any other', async () => {
        await expect(verifyAccount(await fakeClaude('{"loggedIn":true,"email":"Work@Example.com","authMethod":"claude.ai"}', 0), dir, {}, profile)).resolves.toBeUndefined();
        await expect(verifyAccount(await fakeClaude('{"loggedIn":true,"email":"other@example.com","authMethod":"claude.ai"}', 0), dir, {}, profile)).rejects.toThrow('已阻止启动');
    });
    it('accepts a long-lived token, which has no email, only when the token came from the account', async () => {
        const claude = await fakeClaude('{"loggedIn":true,"authMethod":"oauth_token"}', 0);
        await expect(verifyAccount(claude, dir, { CLAUDE_CODE_OAUTH_TOKEN: 'sk-ant-oat01-abc' }, profile)).resolves.toBeUndefined();
        await expect(verifyAccount(claude, dir, {}, profile)).rejects.toThrow('已阻止启动');
    });
    it('says the check did not finish when the answer is missing or cut off, whatever the exit code', async () => {
        for (const [out, code] of [['', 0], ['{"loggedIn": tr', 0], ['', 1], ['', 143], ['{"loggedIn":true,"em', 143], ['null', 0]] as const) {
            const said = await verifyAccount(await fakeClaude(out, code), dir, {}, profile).then(() => 'passed', (e: Error) => e.message);
            expect(said).toContain('账号检查没跑完');
            expect(said).not.toMatch(/请先执行|登录后重试|不符|timed out|timeout/i);
        }
    });
    it('a claude that ends by itself when the time is up did not finish either, also when it still printed something', async () => {
        const file = join(dir, 'claude');
        for (const last of ['exit 143', 'exit 0', `printf '%s' '{"loggedIn":false}'; exit 1`]) {
            await writeFile(file, `#!/bin/sh\ntrap 'kill $!; ${last}' TERM\nsleep 5 >/dev/null 2>&1 &\nwait\n`);
            await chmod(file, 0o755);
            await expect(verifyAccount(file, dir, {}, profile, 300)).rejects.toThrow('账号检查没跑完');
        }
    });
    it('a full answer still blocks: another account, another way to log in, logged in but failed', async () => {
        for (const [out, code] of [['{"loggedIn":true,"email":"other@example.com","authMethod":"claude.ai"}', 0], ['{"loggedIn":true,"email":"work@example.com","authMethod":"api_key"}', 0], ['{"loggedIn":true}', 0]] as const) {
            await expect(verifyAccount(await fakeClaude(out, code), dir, {}, profile)).rejects.toThrow('已阻止启动');
        }
        await expect(verifyAccount(await fakeClaude('{"loggedIn":true,"email":"work@example.com","authMethod":"claude.ai"}', 1), dir, {}, profile)).rejects.toThrow('账号身份检查失败');
    });
    it('says the check did not finish, not that the login is gone, when it ran out of time, was stopped or never started', async () => {
        const script = async (body: string) => {
            const file = join(dir, 'claude');
            await writeFile(file, `#!/bin/sh\n${body}\n`);
            await chmod(file, 0o755);
            return file;
        };
        const said = (claude: string, timeoutMs?: number) => verifyAccount(claude, dir, {}, profile, timeoutMs).then(() => 'passed', (e: Error) => e.message);
        const late = await said(await script('exec sleep 5'), 200);
        const stopped = await said(await script('kill -KILL $$'));
        const missing = await said(join(dir, 'missing'));
        expect(late).toContain('0.2 秒内没有结果，机器可能太忙');
        expect(stopped).toContain('SIGKILL');
        expect(missing).toContain('ENOENT');
        for (const message of [late, stopped, missing]) {
            expect(message).toContain('账号检查没跑完');
            expect(message).not.toMatch(/请先执行|登录后重试|timed out|timeout/i);
        }
    });
});
