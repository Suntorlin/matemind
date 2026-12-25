import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { I18nProvider } from '@/lib/i18n-context'
import { Journal } from './journal'
import { StatusView } from './StatusView'

function memory() {
    const data = new Map<string, string>()
    return { getItem: (k: string) => data.get(k) ?? null, setItem: (k: string, v: string) => { data.set(k, v) }, removeItem: (k: string) => { data.delete(k) } }
}
const live = { calling: false, reconnecting: false, watching: true, brainRoom: true }

afterEach(() => { cleanup(); vi.restoreAllMocks() })

describe('StatusView: clear records', () => {
    it('clears the local records only after the user confirms', () => {
        const log = new Journal(memory())
        log.add({ t: Date.now(), k: 'remind', why: 'seated' })
        render(<I18nProvider><StatusView log={log} live={live} back={() => {}} /></I18nProvider>)
        const button = screen.getByRole('button', { name: /清空记录|Clear records/ })

        const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false)
        fireEvent.click(button)
        expect(confirm).toHaveBeenCalledOnce()
        expect(log.all()).toHaveLength(1)

        confirm.mockReturnValue(true)
        fireEvent.click(button)
        expect(log.all()).toHaveLength(0)
    })
})
