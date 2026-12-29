import { afterEach, describe, expect, it } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider, useQuery } from '@tanstack/react-query'
import { I18nProvider } from '@/lib/i18n-context'
import { SourceError } from '../api/source'
import { Load } from './Layout'

afterEach(cleanup)

describe('Load', () => {
    it('a failure stays while the page asks again by itself; 重试 shows that it loads', async () => {
        const answers: { yes: (v: string) => void; no: (e: unknown) => void }[] = []
        const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
        const Items = () => <Load q={useQuery({ queryKey: ['items'], queryFn: () => new Promise<string>((yes, no) => { answers.push({ yes, no }) }) })} what="事项">{(t) => <p>{t}</p>}</Load>
        render(<I18nProvider><QueryClientProvider client={qc}><Items /></QueryClientProvider></I18nProvider>)
        const fail = (n: number) => answers[n]!.no(new SourceError('服务器没响应'))

        await waitFor(() => expect(answers).toHaveLength(1))
        expect(screen.queryByRole('alert')).toBeNull()
        fail(0)
        expect((await screen.findByRole('alert')).textContent).toContain('事项没取到')

        void qc.invalidateQueries({ queryKey: ['items'] })
        await waitFor(() => expect(answers).toHaveLength(2))
        await new Promise((r) => setTimeout(r, 20))
        expect(screen.getByRole('alert').textContent).toContain('事项没取到')

        fail(1)
        await waitFor(() => expect(qc.getQueryState(['items'])!.status).toBe('error'))
        fireEvent.click(screen.getByRole('button', { name: '重试' }))
        await waitFor(() => expect(screen.queryByRole('alert')).toBeNull())
        await waitFor(() => expect(answers).toHaveLength(3))
        answers[2]!.yes('一件事')
        expect(await screen.findByText('一件事')).toBeTruthy()
    })
})
