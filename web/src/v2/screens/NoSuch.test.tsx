import { expect, it, vi } from 'vitest'
import { fireEvent, screen, waitFor } from '@testing-library/react'
import { P } from '../kit'
import { renderAt, renderPage } from '../testing/renderPage'
import { NoSuchPage } from './NoSuch'

vi.mock('@/hooks/queries/useGallery', () => ({ useIsHandbook: () => false, useKeepHandbook: () => true, useGallery: () => ({ items: [], isLoading: false, error: null }), useGalleryActions: () => ({ put: {}, remove: {} }), useGalleryCandidateDays: () => new Map(), useGalleryCandidates: () => ({ candidates: [], isLoading: false }) }))
vi.mock('@/lib/use-translation', () => ({ useTranslation: () => ({ t: (k: string) => k, locale: 'zh-CN' }) }))
vi.mock('../kit/optionalApi', () => ({ useOptionalApi: () => ({}), useWallLink: () => ({ hubUrl: (p: string) => p }) }))

it('an address that leads nowhere says so and gives the way to 收件箱', async () => {
    const router = renderPage(<NoSuchPage />)
    await screen.findByText('网址可能写错了，或者这一页已经删掉了。')
    fireEvent.click(screen.getByRole('button', { name: '去收件箱' }))
    await waitFor(() => expect(router.state.location.pathname).toBe(P.home))
})

it('a work that is not in 展厅 says so, and its report is one press away', async () => {
    const { router } = renderAt('/me/gallery?r=gone1234')
    await screen.findByText('这件不在展厅里')
    fireEvent.click(screen.getByRole('button', { name: '看报告' }))
    await waitFor(() => expect(router.state.location.pathname).toBe('/r/gone1234'))
})
