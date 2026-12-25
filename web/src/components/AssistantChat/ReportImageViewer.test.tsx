import { describe, expect, it } from 'vitest'
import { readReportImageMessage } from './ReportImageViewer'

describe('readReportImageMessage', () => {
    it('reads the images a report frame posts, keeping only http(s) sources', () => {
        const request = readReportImageMessage({
            type: 'matemind-report-image',
            index: 1,
            items: [
                { src: 'https://mate.example/share/r/t/assets/a', caption: 'A', download: 'https://mate.example/share/r/t/assets/a?download=1' },
                { src: 'javascript:alert(1)', caption: 'bad' },
                { src: 'https://mate.example/b.png' }
            ]
        })
        expect(request?.items.map((item) => item.src)).toEqual(['https://mate.example/share/r/t/assets/a', 'https://mate.example/b.png'])
        expect(request?.items[1]).toEqual({ src: 'https://mate.example/b.png', caption: '', download: 'https://mate.example/b.png' })
        expect(request?.index).toBe(1)
    })
    it('ignores other messages and empty lists', () => {
        expect(readReportImageMessage({ type: 'matemind-report-height', h: 10 })).toBeNull()
        expect(readReportImageMessage({ type: 'matemind-report-image', items: [] })).toBeNull()
        expect(readReportImageMessage(null)).toBeNull()
    })
})
