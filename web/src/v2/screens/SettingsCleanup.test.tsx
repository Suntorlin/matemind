import { beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react'
import type { CleanupView } from '@/types/api'
import { I18nProvider } from '@/lib/i18n-context'
import { createMockSource } from '../api/mock'
import { renderPage } from '../testing/renderPage'
import { SettingsPage } from './Settings'

const app = vi.hoisted(() => ({ api: null as unknown }))
vi.mock('@/lib/app-context', () => ({ useAppContext: () => { if (!app.api) throw new Error('no app'); return { api: app.api } } }))

const report = (id: string, title: string) => ({ report: id, title, updatedAt: Date.now() - 40 * 86_400_000, files: 12, bytes: 340e6 })
const view: CleanupView = {
    on: false, days: 30, since: null, running: false, next: null, fail: null, due: [report('r1', '封面试了 12 版')], aside: { files: 0, bytes: 0, reports: [] },
    last: { startedAt: 1, endedAt: 1, moved: false, days: 30, since: null, files: 1200, bytes: 2.5e9, reports: 150, aside: 0, deleted: 0, back: 0 },
}
function open(start: CleanupView) {
    let now = start
    const api = {
        getUsageOverview: async () => ({ success: false, error: 'x' }), getReportDomainSettings: async () => ({ settings: { value: 'https://a.example', source: 'default', envOverride: false } }),
        getCleanup: async () => ({ cleanup: now }), updateCleanup: vi.fn(async (p: { on?: boolean; days?: number }) => { now = { ...now, ...p }; return { cleanup: now } }),
        listCleanup: vi.fn(async () => ({ cleanup: now })), restoreCleaned: vi.fn(async (_w: object) => { now = { ...now, aside: { files: 0, bytes: 0, reports: [] } }; return { files: 12, cleanup: now } }),
    }
    app.api = api
    renderPage(<I18nProvider><SettingsPage group="data" /></I18nProvider>, createMockSource({ latency: 0 }))
    return api
}
beforeEach(() => { app.api = null; cleanup() })

describe('临时报告的附件', () => {
    it('off, it shows what is due; turning it on says first what will go', async () => {
        const a = open(view)
        fireEvent.click(await screen.findByRole('button', { name: '到期的报告' }))
        expect(screen.getByText('封面试了 12 版').closest('a')!.getAttribute('href')).toContain('r1')
        expect(screen.getByText('只列最大的 1 份')).toBeTruthy()
        fireEvent.click(screen.getByRole('switch', { name: '自动清理临时报告的附件' }))
        const box = within(screen.getByRole('dialog', { name: '打开自动清理？' }))
        expect(box.getByText(/1,200 个文件（2\.5 GB）/)).toBeTruthy()
        expect(a.updateCleanup).not.toHaveBeenCalled()
        fireEvent.click(box.getByRole('button', { name: '打开' }))
        await waitFor(() => expect(a.updateCleanup).toHaveBeenCalledWith({ on: true }))
        await screen.findByText('先进回收区，7 天后删掉，正文不动')
    })
    it('cannot be turned on before there is a list for these days', async () => {
        open({ ...view, days: 60 })
        expect((await screen.findByRole<HTMLButtonElement>('switch', { name: '自动清理临时报告的附件' })).disabled).toBe(true)
    })
    it('says from when on, only when there is such a time; a list from before it was set does not count', async () => {
        const since = new Date(new Date().getFullYear(), 11, 27).getTime()
        open(view); await screen.findByRole('button', { name: '到期的报告' }); expect(screen.queryByText(/以前的报告不清理/)).toBeNull(); cleanup()
        open({ ...view, since }); await screen.findByText('12/27 以前的报告不清理')
        expect(screen.getByRole<HTMLButtonElement>('switch', { name: '自动清理临时报告的附件' }).disabled).toBe(true); cleanup()
        open({ ...view, since: new Date(2020, 0, 5).getTime() }); await screen.findByText('2020/1/5 以前的报告不清理')
    })
    it('with nothing due there is no line for it, and it can still be turned on', async () => {
        open({ ...view, due: [], last: { ...view.last!, files: 0, bytes: 0, reports: 0 } })
        expect((await screen.findByRole<HTMLButtonElement>('switch', { name: '自动清理临时报告的附件' })).disabled).toBe(false)
        expect(screen.queryByText('到期的')).toBeNull()
    })
    it('what is in the trash comes back, one report or all', async () => {
        const a = open({ ...view, on: true, aside: { files: 12, bytes: 340e6, reports: [{ ...report('r1', '封面试了 12 版'), goesAt: Date.now() + 86_400_000 }] } })
        fireEvent.click(await screen.findByRole('button', { name: '回收区里的报告' }))
        fireEvent.click(screen.getByRole('button', { name: '恢复：封面试了 12 版' }))
        await waitFor(() => expect(a.restoreCleaned).toHaveBeenCalledWith({ reports: ['r1'] }))
        await screen.findByText('放回了 12 个文件，以后不再清理')
        expect(screen.queryByRole('button', { name: '回收区里的报告' })).toBeNull()
    })
})
