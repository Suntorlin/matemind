import { describe, expect, it, vi } from 'vitest'
import { fireEvent, screen, waitFor } from '@testing-library/react'
import { prepareForUpload } from '@/lib/imageUploadCompression'
import { renderAt } from '../testing/renderPage'

describe('设置 › 按回车键', () => {
    it('换行: Enter leaves the words in the box, Shift and Enter sends them', async () => {
        localStorage.setItem('matemind:enterBehavior', 'newline')
        const runPlan = vi.fn(async () => ({ started: [{ partId: 'p0', lineId: 'new-1', memoryId: null }], failed: [] }))
        renderAt('/', { runPlan })
        const box = await screen.findByLabelText<HTMLTextAreaElement>('交代事情')
        fireEvent.change(box, { target: { value: '圣诞封面换成竖版' } })
        expect(fireEvent.keyDown(box, { key: 'Enter' })).toBe(true) // not stopped: the browser breaks the line
        expect(box.value).toBe('圣诞封面换成竖版')
        expect(runPlan).not.toHaveBeenCalled()
        fireEvent.keyDown(box, { key: 'Enter', shiftKey: true })
        await waitFor(() => expect(box.value).toBe(''))
    })
})

describe('设置 › 上传图片时', () => {
    it('不压缩, and a file that is no picture, go as they are', async () => {
        const text = new File(['a'], 'a.txt', { type: 'text/plain' }), image = new File(['a'], 'a.png', { type: 'image/png' })
        expect(await prepareForUpload(text)).toBe(text)
        localStorage.setItem('matemind:imageUploadCompressionEnabled', '0')
        expect(await prepareForUpload(image)).toBe(image)
    })
})
