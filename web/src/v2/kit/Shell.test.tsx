import { screen, waitFor } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { renderAt } from '../testing/renderPage'

const entries = () => document.querySelectorAll('.m-main > .m-askentry').length

describe('问小哈 on the phone', () => {
    for (const path of ['/', '/items', '/staff', '/me']) {
        it(`${path}: once, first in the page`, async () => {
            renderAt(path)
            await waitFor(() => expect(entries()).toBe(1))
            expect(document.querySelector('.m-main')!.firstElementChild!.className).toBe('m-askentry')
        })
    }
    it('not on a page one level down', async () => {
        renderAt('/handover')
        await screen.findByText('值得看的')
        expect(entries()).toBe(0)
    })
})
