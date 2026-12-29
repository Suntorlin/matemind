import { beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react'
import type { BackupPatch, BackupView } from '@/types/api'
import { I18nProvider } from '@/lib/i18n-context'
import { createMockSource } from '../api/mock'
import { renderPage } from '../testing/renderPage'
import { SettingsPage } from './Settings'

const app = vi.hoisted(() => ({ api: null as unknown }))
vi.mock('@/lib/app-context', () => ({ useAppContext: () => { if (!app.api) throw new Error('no app'); return { api: app.api } } }))

const SECRET = 'AGE-SECRET-KEY-1TEST'
const empty: BackupView = {
    enabled: false, storage: { kind: 'r2', accountId: '', endpoint: '', region: '', bucket: '', folder: 'matemind' }, at: '04:30', timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    attachments: 'useful', database: true, memory: true, keepDatabaseDays: 7, keepMemoryDays: 30, accessKeyId: null, secretAccessKey: null, key: { made: false, savedAt: null, publicKey: null },
    missing: ['账号 ID', '桶名', '访问密钥 ID', '访问密钥', '加密密钥'], next: null, running: null, last: null, fail: null,
    github: { enabled: false, repo: '', login: 'token', token: null, missing: ['仓库', 'GitHub 令牌'], next: null, running: null, last: null, fail: null },
}
const full: BackupView = { ...empty, enabled: true, storage: { ...empty.storage, accountId: 'a'.repeat(32), bucket: 'my-backup' }, accessKeyId: '1a2b', secretAccessKey: '9z8y', key: { made: true, savedAt: 1, publicKey: 'age1x' }, missing: [], next: Date.now() + 3_600_000, last: { run: 'x', startedAt: 1, endedAt: Date.now() - 1000, sent: 312e6, sentFiles: 4, stored: 1.5e9, unread: 0 } }
function open(start: BackupView, over: object = {}) {
    let now = start
    const api = {
        getBackup: vi.fn(async () => ({ backup: now })),
        updateBackup: vi.fn(async (p: BackupPatch) => { const { storage, accessKeyId, secretAccessKey, keySaved, github, githubToken, ...rest } = p; now = { ...now, ...rest, github: { ...now.github, ...github, ...(githubToken ? { token: githubToken.slice(-4) } : {}) }, storage: { ...now.storage, ...storage }, ...(accessKeyId ? { accessKeyId: accessKeyId.slice(-4) } : {}), ...(secretAccessKey ? { secretAccessKey: secretAccessKey.slice(-4) } : {}), ...(keySaved ? { key: { ...now.key, savedAt: 1 } } : {}) }; return { backup: now } }),
        testBackup: vi.fn(async () => ({ ok: true })), runBackup: vi.fn(async () => { now = { ...now, running: { startedAt: Date.now(), step: 'files', done: 120, total: 2000 } }; return { backup: now } }),
        getBackupKey: vi.fn(async (_c: boolean) => { now = { ...now, key: { ...now.key, made: true } }; return { key: SECRET, created: true, backup: now } }), ...over,
    }
    app.api = api
    renderPage(<I18nProvider><SettingsPage group="backup" /></I18nProvider>, createMockSource({ latency: 0 }))
    return api
}
beforeEach(() => { app.api = null; cleanup() })

describe('备份', () => {
    it('says what is missing, and cannot be turned on before', async () => {
        open(empty)
        await screen.findByText('先填好：账号 ID，桶名，访问密钥 ID，访问密钥，加密密钥')
        expect(screen.getByRole<HTMLButtonElement>('switch', { name: '每天自动备份' }).disabled).toBe(true)
        expect(screen.getByRole<HTMLButtonElement>('button', { name: '现在备份一次' }).disabled).toBe(true)
        expect(screen.getByRole<HTMLButtonElement>('button', { name: '测试连接' }).disabled).toBe(true)
    })
    it('each value is changed where it stands; a secret shows its last 4 only, Esc keeps the old one', async () => {
        const a = open(full), bucket = await screen.findByLabelText('桶名')
        fireEvent.change(bucket, { target: { value: 'second' } }); fireEvent.blur(bucket)
        await waitFor(() => expect(a.updateBackup).toHaveBeenLastCalledWith({ storage: { bucket: 'second' } }))
        fireEvent.click(screen.getByRole('button', { name: '访问密钥：末 4 位 9z8y' }))
        const field = screen.getByLabelText<HTMLInputElement>('访问密钥')
        expect([field.type, field.value]).toEqual(['password', ''])
        fireEvent.change(field, { target: { value: 'dropped' } }); fireEvent.keyDown(field, { key: 'Escape' }); fireEvent.blur(field)
        fireEvent.click(await screen.findByRole('button', { name: '访问密钥：末 4 位 9z8y' }))
        const again = screen.getByLabelText('访问密钥')
        fireEvent.change(again, { target: { value: ' new-secret-7777 ' } }); fireEvent.blur(again)
        await screen.findByRole('button', { name: '访问密钥：末 4 位 7777' })
        expect(a.updateBackup.mock.calls.map((c) => c[0])).toEqual([{ storage: { bucket: 'second' } }, { secretAccessKey: 'new-secret-7777' }])
        fireEvent.click(screen.getByRole('button', { name: '几点：04:30' })); fireEvent.click(screen.getByRole('option', { name: '03:00' }))
        fireEvent.click(screen.getByRole('radio', { name: '全部' }))
        await waitFor(() => expect(a.updateBackup.mock.calls.slice(2).map((c) => c[0])).toEqual([{ at: '03:00' }, { attachments: 'all' }]))
    })
    it('the test says that it works, or why not', async () => {
        open(full); fireEvent.click(await screen.findByRole('button', { name: '测试连接' })); await screen.findByText('通了，能写、能读、能删'); cleanup()
        open(full, { testBackup: async () => { throw new Error('没有这个桶。看看桶名和账号 ID') } }); fireEvent.click(await screen.findByRole('button', { name: '测试连接' }))
        expect((await screen.findByRole('alert')).textContent).toContain('没通：没有这个桶')
    })
    it('the key shows when it is made, and is gone from the page after 我存好了; later it asks first', async () => {
        const a = open({ ...full, enabled: false, key: { made: false, savedAt: null, publicKey: null }, missing: ['加密密钥'] })
        fireEvent.click(await screen.findByRole('button', { name: '生成密钥' }))
        expect(within(await screen.findByRole('dialog', { name: '把它存进密码管理器' })).getByLabelText('加密密钥').textContent).toBe(SECRET)
        fireEvent.click(screen.getByRole('button', { name: '我存好了' }))
        await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
        expect(document.body.textContent).not.toContain(SECRET)
        expect(a.updateBackup).toHaveBeenCalledWith({ keySaved: true })
        fireEvent.click(screen.getByRole('button', { name: '再看一次' }))
        expect(a.getBackupKey).toHaveBeenCalledTimes(1)
        fireEvent.click(within(screen.getByRole('dialog', { name: '显示加密密钥？' })).getByRole('button', { name: '显示' }))
        await screen.findByText(SECRET)
        expect(a.getBackupKey.mock.calls.map((c) => c[0])).toEqual([false, true])
    })
    it('the text on GitHub is off by itself, needs a repository and a token, and names the reports that were not sent', async () => {
        open(full)
        expect((await screen.findByRole<HTMLButtonElement>('switch', { name: '每天推送报告正文' })).disabled).toBe(true)
        expect(screen.getByText('先填好：仓库，GitHub 令牌')).toBeTruthy()
        cleanup()
        const a = open({ ...full, github: { ...full.github, repo: 'me/notes', token: 'abcd', missing: [], last: { startedAt: 1, endedAt: Date.now(), commit: 'c', added: 12, changed: 3, total: 128, held: [{ id: 'r1', title: '登录怎么接', why: '密码或令牌', line: 8 }] } } })
        await screen.findByText('新增 12 份，更新 3 份，仓库里一共 128 份')
        fireEvent.click(screen.getByRole('button', { name: '没推的报告，1 份' }))
        expect(screen.getByText('登录怎么接').closest('a')!.getAttribute('href')).toContain('r1')
        expect(screen.getByText('第 8 行，密码或令牌')).toBeTruthy()
        fireEvent.click(screen.getByRole('switch', { name: '每天推送报告正文' }))
        await waitFor(() => expect(a.updateBackup).toHaveBeenLastCalledWith({ github: { enabled: true } }))
    })
    it('shows the last good one, a failure with its reason, and a run while it goes', async () => {
        open({ ...full, fail: { at: Date.now(), message: '连不上存储' }, last: { ...full.last!, unread: 3 } })
        await screen.findByText('传了 312 MB，存储里一共 1.5 GB')
        expect(screen.getByText('最近一次没做成').parentElement!.textContent).toContain('连不上存储')
        expect(screen.getByText('没读到的文件')).toBeTruthy()
        fireEvent.click(screen.getByRole('button', { name: '现在备份一次' }))
        await screen.findByText('在传图片和附件')
        expect(screen.getByText('120 / 2,000')).toBeTruthy()
        expect(screen.getByRole<HTMLButtonElement>('button', { name: '在备份' }).disabled).toBe(true)
    })
})
