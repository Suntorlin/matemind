import { describe, expect, it, vi } from 'vitest'
import { mkdtempSync, writeFileSync, truncateSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { formatUploadFailures, MAX_ASSET_BYTES, readAssetFile, uploadLocalMedia } from './reportAssets'

const dir = mkdtempSync(join(tmpdir(), 'report-assets-'))
const png = join(dir, 'shot.png')
writeFileSync(png, Buffer.from([0x89, 0x50, 0x4e, 0x47]))

describe('readAssetFile', () => {
    it('reads the file as base64 content with its name and media type', async () => {
        const file = await readAssetFile(png)
        expect(file).toEqual({ filename: 'shot.png', mimeType: 'image/png', content: Buffer.from([0x89, 0x50, 0x4e, 0x47]).toString('base64') })
    })

    it('refuses a missing file and a file over the hub limit', async () => {
        await expect(readAssetFile(join(dir, 'nope.png'))).rejects.toThrow('file not found on this machine')
        const big = join(dir, 'big.mp4')
        writeFileSync(big, '')
        truncateSync(big, MAX_ASSET_BYTES + 1)
        await expect(readAssetFile(big)).rejects.toThrow('the limit is 20MB')
        await expect(readAssetFile(dir)).rejects.toThrow('not a file')
    })
})

describe('uploadLocalMedia', () => {
    it('sends content, not sourcePath, and puts the asset ref in the text', async () => {
        const post = vi.fn(async () => ({ asset: { markdownRef: 'asset://a1' } }))
        const result = await uploadLocalMedia('r1', `before\n![shot](${png})\nafter`, post)
        expect(post).toHaveBeenCalledTimes(1)
        const [reportId, body] = post.mock.calls[0] as unknown as [string, Record<string, unknown>]
        expect(reportId).toBe('r1')
        expect(body).not.toHaveProperty('sourcePath')
        expect(body).toMatchObject({ filename: 'shot.png', mimeType: 'image/png', caption: 'shot' })
        expect(Buffer.from(String(body.content), 'base64')).toEqual(Buffer.from([0x89, 0x50, 0x4e, 0x47]))
        expect(result).toEqual({ markdown: 'before\n![shot](asset://a1)\nafter', uploaded: 1, failed: [] })
    })

    it('lists a missing file as failed and keeps its path', async () => {
        const post = vi.fn(async () => ({ asset: { markdownRef: 'asset://a1' } }))
        const missing = join(dir, 'gone.png')
        const result = await uploadLocalMedia('r1', `![x](${missing})`, post)
        expect(post).not.toHaveBeenCalled()
        expect(result.markdown).toBe(`![x](${missing})`)
        expect(result.failed).toEqual([{ path: missing, reason: 'file not found on this machine' }])
    })

    it('lists an upload error as failed', async () => {
        const post = vi.fn(async () => { throw new Error('Asset too large') })
        const result = await uploadLocalMedia('r1', `![a](${png})`, post)
        expect(result.uploaded).toBe(0)
        expect(result.failed).toEqual([{ path: png, reason: 'Asset too large' }])
        expect(formatUploadFailures(result.failed)).toContain(`Not uploaded: 1 file(s): ${png} (Asset too large)`)
        expect(formatUploadFailures([])).toBe('')
    })
})
