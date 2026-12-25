import { describe, expect, it } from 'vitest'
import { ApiClient } from './client'

describe('ApiClient.hubUrl and private shares', () => {
    it('adds the login token to a /share/ path, after any query', () => {
        const api = new ApiClient('jwt-1')
        expect(api.hubUrl('/share/r/abc?embed=1&theme=light')).toBe('/share/r/abc?embed=1&theme=light&token=jwt-1')
        expect(api.hubUrl('/share/r/abc')).toBe('/share/r/abc?token=jwt-1')
    })
    it('uses the live token and keeps a fragment last', () => {
        const api = new ApiClient('old', { getToken: () => 'live', baseUrl: 'https://hub.example' })
        expect(api.hubUrl('/share/r/abc#p2')).toBe('https://hub.example/share/r/abc?token=live#p2')
    })
    it('leaves the report kit and other paths alone', () => {
        const api = new ApiClient('jwt-1')
        expect(api.hubUrl('/share/r/_kit/report.css')).toBe('/share/r/_kit/report.css')
        expect(api.hubUrl('/api/sessions')).toBe('/api/sessions')
    })
})
