import { describe, expect, it, vi } from 'vitest'
import { fireEvent, screen, waitFor } from '@testing-library/react'
import { createMockSource } from '../api/mock'
import { SourceError } from '../api/source'
import { renderPage } from '../testing/renderPage'
import { Toaster } from './Overlays'
import { Dock } from './Work'

const file = new File(['x'], '需求.txt', { type: 'text/plain' })
const box = () => screen.findByRole<HTMLTextAreaElement>('textbox', { name: '接着说' })
const send = () => screen.getByRole('button', { name: '发送' })

describe('Dock: the box of a dialogue', () => {
    it('a pasted file goes along with the words, and both are gone after sending', async () => {
        const onSend = vi.fn(async () => undefined)
        renderPage(<Dock placeholder="接着说" files onSend={onSend} />)
        fireEvent.paste(await box(), { clipboardData: { files: [file] } })
        expect(await screen.findByText('需求.txt')).toBeTruthy()
        await waitFor(() => expect(send()).toBeDisabled()) // a file alone says nothing
        fireEvent.change(await box(), { target: { value: '照这张改' } })
        await waitFor(() => expect(send()).toBeEnabled())
        fireEvent.click(send())
        await waitFor(() => expect(onSend).toHaveBeenCalledWith('照这张改', [expect.objectContaining({ name: '需求.txt' })]))
        await waitFor(() => expect(screen.queryByText('需求.txt')).toBeNull())
        expect((await box()).value).toBe('')
    })

    it('a picture shows itself without its file name; a document keeps its name', async () => {
        const made = URL.createObjectURL, freed = URL.revokeObjectURL
        URL.createObjectURL = () => 'blob:x'; URL.revokeObjectURL = () => undefined
        try {
            renderPage(<Dock placeholder="接着说" files onSend={() => undefined} />)
            fireEvent.paste(await box(), { clipboardData: { files: [new File(['x'], 'image.webp', { type: 'image/webp' }), file] } })
            expect(await screen.findByRole('img', { name: 'image.webp' })).toBeTruthy()
            expect(screen.queryByText('image.webp')).toBeNull()
            expect(screen.getByText('需求.txt')).toBeTruthy()
            expect(screen.getByRole('button', { name: '去掉 image.webp' })).toBeTruthy()
        } finally { URL.createObjectURL = made; URL.revokeObjectURL = freed }
    })

    it('a failed send brings the words back and keeps the file', async () => {
        renderPage(<Dock placeholder="接着说" files onSend={async () => { throw new SourceError('x') }} />)
        fireEvent.paste(await box(), { clipboardData: { files: [file] } })
        await screen.findByText('需求.txt')
        fireEvent.change(await box(), { target: { value: '照这张改' } })
        await waitFor(() => expect(send()).toBeEnabled())
        fireEvent.click(send())
        await waitFor(async () => expect((await box()).value).toBe('照这张改'))
        expect(screen.getByText('需求.txt')).toBeTruthy()
    })

    it('a file that did not arrive says why and holds the words until it is sent again or taken out', async () => {
        let up = false
        const onSend = vi.fn(async () => undefined), src = createMockSource({ latency: 0 })
        renderPage(<><Dock placeholder="接着说" files onSend={onSend} /><Toaster /></>, { ...src, upload: async (f) => { if (!up) throw new SourceError('机器满了'); return src.upload(f) } })
        fireEvent.paste(await box(), { clipboardData: { files: [file] } })
        expect(await screen.findByText('没传上：机器满了')).toBeTruthy()
        fireEvent.change(await box(), { target: { value: '先说这个' } })
        fireEvent.click(send())
        expect(await screen.findByText('「需求.txt」没传上：机器满了。还没发，字还在框里')).toBeTruthy()
        expect(onSend).not.toHaveBeenCalled()
        expect((await box()).value).toBe('先说这个')
        up = true
        fireEvent.click(screen.getByRole('button', { name: '重传 需求.txt' }))
        await waitFor(() => expect(screen.queryByText(/没传上/, { selector: '.m-file .m-note' })).toBeNull())
        await waitFor(() => expect(send()).toBeEnabled())
        fireEvent.click(send())
        await waitFor(() => expect(onSend).toHaveBeenCalledWith('先说这个', [expect.objectContaining({ name: '需求.txt' })]))
    })

    it('while the employee works, the empty box stops it; with words it sends', async () => {
        const onStop = vi.fn()
        renderPage(<Dock placeholder="接着说" onSend={() => undefined} onStop={onStop} />)
        fireEvent.click(await screen.findByRole('button', { name: '停下' }))
        expect(onStop).toHaveBeenCalled()
        fireEvent.change(await box(), { target: { value: '等等' } })
        expect(screen.queryByRole('button', { name: '停下' })).toBeNull()
        expect(send()).toBeEnabled()
    })

    it('no 附件 where files cannot go', async () => {
        renderPage(<Dock placeholder="接着说" onSend={() => undefined} />)
        await box()
        expect(screen.queryByRole('button', { name: '附件' })).toBeNull()
    })
})
