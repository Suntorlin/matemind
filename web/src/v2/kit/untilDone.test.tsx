import { act, cleanup, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { I18nProvider } from '@/lib/i18n-context'
import { Toaster, clearToast, toast, untilDone } from './Overlays'

const LINE = '点到了，在等服务器回应'
beforeEach(() => { vi.useFakeTimers() })
afterEach(() => { cleanup(); clearToast(); vi.useRealTimers() })
const pass = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms) })

describe('untilDone', () => {
    it('says nothing for a quick answer; a late one is told until it is there, and what comes then takes its place', async () => {
        render(<I18nProvider><Toaster /></I18nProvider>)
        void untilDone(Promise.resolve())
        await pass(5_000)
        expect(screen.queryByText(LINE)).toBeNull()

        let yes = () => {}
        void untilDone(new Promise<void>((r) => { yes = r })).then(() => toast('关了'))
        await pass(1_400)
        expect(screen.queryByText(LINE)).toBeNull()
        await pass(20_000)
        expect(screen.getByText(LINE)).toBeTruthy()
        await act(async () => { yes(); await vi.advanceTimersByTimeAsync(0) })
        expect(screen.queryByText(LINE)).toBeNull()
        expect(screen.getByText('关了')).toBeTruthy()
    })

    it('takes away only its own line', async () => {
        render(<I18nProvider><Toaster /></I18nProvider>)
        let no = (_: unknown) => {}
        const work = untilDone(new Promise<void>((_, r) => { no = r })).catch(() => undefined)
        await pass(2_000)
        act(() => toast('别的事'))
        await act(async () => { no(new Error('x')); await work })
        expect(screen.getByText('别的事')).toBeTruthy()
    })
})
