import { renderHook } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import type { ApiClient } from '@/api/client'
import { journal } from './journal'
import { useJournalSync } from './xiaoha'

describe('useJournalSync', () => {
    // The full-screen /companion page has no XiaohaProvider; the journal must still reach the Hub there.
    it('connects the journal to the Hub without the provider, and clears there too', async () => {
        const api = {
            getCompanionJournal: vi.fn(async () => ({ entries: [] })),
            saveCompanionJournal: vi.fn(async () => ({ saved: 1 })),
            clearCompanionJournal: vi.fn(async () => ({ deleted: 1 }))
        } as unknown as ApiClient
        const { unmount } = renderHook(() => useJournalSync(api))
        journal.add({ t: Date.now(), k: 'call', a: 'start' })
        await journal.flush()
        expect(api.saveCompanionJournal).toHaveBeenCalled()
        journal.clear()
        await journal.flush()
        expect(api.clearCompanionJournal).toHaveBeenCalled()
        unmount()
    })

    it('stays on this device when signed out', async () => {
        renderHook(() => useJournalSync(null))
        journal.add({ t: Date.now(), k: 'call', a: 'end' })
        await journal.flush()
        expect(journal.all().some(e => e.k === 'call' && e.a === 'end')).toBe(true)
    })
})
