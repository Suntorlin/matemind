import { QueryClient } from '@tanstack/react-query'
import { NoAnswer } from '@/v2/api/source'

export const queryClient = new QueryClient({
    defaultOptions: {
        queries: {
            // Live SSE events patch/invalidate queries in real time, so cached views stay
            // fresh across fast tab/session switches without redundant refetches.
            staleTime: 30_000,
            gcTime: 30 * 60_000,
            refetchOnWindowFocus: false,
            // After silence it was asked again already (v2/api/hub.ts): the page says so now, and asks again by itself later.
            retry: (failed, error) => failed < 1 && !(error instanceof NoAnswer),
        },
        mutations: {
            retry: 0,
        },
    },
})

// A report can be a web page of nine megabytes, which takes twice that in memory. A minute after the last page that shows
// it is gone, it goes too. Set here and not in the hook: the list that counts the minutes of reading puts reports in as well.
queryClient.setQueryDefaults(['v2', 'report'], { gcTime: 60_000 })
