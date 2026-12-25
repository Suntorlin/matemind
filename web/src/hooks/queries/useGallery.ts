import { useCallback, useEffect, useMemo, useState } from 'react'
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { localDayKey } from '@/components/gallery/galleryModel'
import type { ApiClient } from '@/api/client'
import type { GalleryCandidate, GalleryEntryInput, GalleryItem, GalleryResponse, Handbook } from '@/types/api'
import { queryKeys } from '@/lib/query-keys'

/** Every work in the gallery, on show or expired. */
export function useGallery(api: ApiClient | null) {
    const { data, isLoading, error } = useQuery({
        queryKey: queryKeys.gallery,
        queryFn: async () => {
            if (!api) throw new Error('No API client')
            return await api.getGallery()
        },
        enabled: Boolean(api)
    })
    return {
        items: (data?.items ?? []) as GalleryItem[],
        isLoading,
        error: error ? (error instanceof Error ? error.message : 'Failed to load the gallery') : null
    }
}

function useHandbooks(api: ApiClient | null): Handbook[] {
    const { data } = useQuery({
        queryKey: queryKeys.handbooks,
        queryFn: async () => {
            if (!api) throw new Error('No API client')
            return await api.getHandbooks()
        },
        enabled: Boolean(api)
    })
    return data?.handbooks ?? []
}

/** The handbook of one employee; null while it is not there (or not read yet). */
export function useHandbook(api: ApiClient | null, employeeId: string): Handbook | null {
    return useHandbooks(api).find((h) => h.employeeId === employeeId) ?? null
}

/** Is this report a handbook? */
export function useIsHandbook(api: ApiClient | null, reportId: string): boolean {
    return useHandbooks(api).some((h) => h.reportId === reportId)
}

/**
 * The user opens a handbook: the hub starts its time again. False until the hub answered (or could not), because the
 * links of a handbook that ran out open only after that. on = false (any other report) is ready at once.
 */
export function useKeepHandbook(api: ApiClient | null, reportId: string, on: boolean): boolean {
    const client = useQueryClient(), [kept, setKept] = useState<string | null>(null)
    useEffect(() => {
        if (!api || !on) return
        let gone = false
        api.openHandbook(reportId).then(({ item }) => {
            if (item) client.setQueryData<GalleryResponse>(queryKeys.gallery, (now) => now && { items: now.items.map((x) => (x.reportId === reportId ? item : x)) })
        }, () => { /* the page opens as it can */ }).finally(() => { if (!gone) setKept(reportId) })
        return () => { gone = true }
    }, [api, client, on, reportId])
    return !on || kept === reportId
}

const CANDIDATE_PAGE = 48

/**
 * Reports not on the wall, newest written first, a page at a time; a pasted share link finds its report.
 * since / until bound when they were written.
 */
export function useGalleryCandidates(api: ApiClient | null, query: string, range: { since: number | null; until: number | null }, enabled: boolean) {
    const q = query.trim()
    const result = useInfiniteQuery({
        queryKey: queryKeys.galleryCandidates(q, range.since, range.until),
        queryFn: async ({ pageParam }) => {
            if (!api) throw new Error('No API client')
            return await api.getGalleryCandidates(q, { since: range.since, until: range.until, before: pageParam, limit: CANDIDATE_PAGE })
        },
        initialPageParam: null as { at: number; id: string } | null,
        // The next page starts after the last report: its time, and its id for reports written in the same millisecond.
        getNextPageParam: (last) => {
            const end = last.candidates[last.candidates.length - 1]
            return last.candidates.length < CANDIDATE_PAGE || !end ? undefined : { at: end.createdAt, id: end.reportId }
        },
        enabled: Boolean(api) && enabled,
        placeholderData: (previous) => previous
    })
    const { hasNextPage, isFetchingNextPage, fetchNextPage } = result
    // Stable, and a no-op while a page is on its way: a new call would cancel the one in flight.
    const loadMore = useCallback(() => {
        if (hasNextPage && !isFetchingNextPage) void fetchNextPage()
    }, [hasNextPage, isFetchingNextPage, fetchNextPage])
    return {
        candidates: (result.data?.pages.flatMap((page) => page.candidates) ?? []) as GalleryCandidate[],
        isLoading: result.isLoading,
        hasMore: Boolean(hasNextPage),
        loadingMore: isFetchingNextPage,
        loadMore
    }
}

/**
 * How many reports not on the wall were written each local day (YYYY-MM-DD). The hub counts quarter hours and this
 * sums them in the browser's own time zone, so days follow daylight saving and half-hour zones.
 */
export function useGalleryCandidateDays(api: ApiClient | null, query: string, range: { since: number | null; until: number | null }, enabled: boolean): Map<string, number> {
    const q = query.trim()
    const { data } = useQuery({
        queryKey: queryKeys.galleryCandidateBuckets(q, range.since, range.until),
        queryFn: async () => {
            if (!api) throw new Error('No API client')
            return await api.getGalleryCandidateBuckets(q, range)
        },
        enabled: Boolean(api) && enabled,
        placeholderData: (previous) => previous
    })
    return useMemo(() => {
        const days = new Map<string, number>()
        for (const bucket of data?.buckets ?? []) {
            const key = localDayKey(bucket.at)
            days.set(key, (days.get(key) ?? 0) + bucket.count)
        }
        return days
    }, [data])
}

/** Add, change and remove gallery entries. A change shows on the wall at once and is undone if the hub refuses it. */
export function useGalleryActions(api: ApiClient | null) {
    const queryClient = useQueryClient()

    const patchItem = (reportId: string, change: (item: GalleryItem) => GalleryItem) => {
        queryClient.setQueryData<GalleryResponse>(queryKeys.gallery, (current) => current
            ? { items: current.items.map((item) => item.reportId === reportId ? change(item) : item) }
            : current)
    }

    const put = useMutation({
        mutationFn: async (args: { reportId: string; input: GalleryEntryInput }) => {
            if (!api) throw new Error('No API client')
            return await api.putGalleryEntry(args.reportId, args.input)
        },
        onMutate: async ({ reportId, input }) => {
            await queryClient.cancelQueries({ queryKey: queryKeys.gallery, exact: true })
            const previous = queryClient.getQueryData<GalleryResponse>(queryKeys.gallery)
            const now = Date.now()
            patchItem(reportId, (item) => ({
                ...item,
                starredAt: input.starred === undefined ? item.starredAt : input.starred ? (item.starredAt ?? now) : null,
                expiresAt: input.expiresInDays === undefined
                    ? item.expiresAt
                    : input.expiresInDays === null ? null : now + input.expiresInDays * 86_400_000
            }))
            return { previous }
        },
        onError: (_error, _args, context) => {
            if (context?.previous) queryClient.setQueryData(queryKeys.gallery, context.previous)
        },
        onSuccess: ({ item }) => {
            queryClient.setQueryData<GalleryResponse>(queryKeys.gallery, (current) => {
                // Not loaded yet: leave it to the next fetch instead of caching a one-work gallery.
                if (!current) return current
                const exists = current.items.some((entry) => entry.reportId === item.reportId)
                return { items: exists ? current.items.map((entry) => entry.reportId === item.reportId ? item : entry) : [item, ...current.items] }
            })
            void queryClient.invalidateQueries({ queryKey: ['gallery', 'candidates'] })
            void queryClient.invalidateQueries({ queryKey: ['gallery', 'token'] })
        }
    })

    const remove = useMutation({
        mutationFn: async (reportId: string) => {
            if (!api) throw new Error('No API client')
            await api.removeGalleryEntry(reportId)
            return reportId
        },
        onSuccess: (reportId) => {
            queryClient.setQueryData<GalleryResponse>(queryKeys.gallery, (current) => current
                ? { items: current.items.filter((item) => item.reportId !== reportId) }
                : current)
            void queryClient.invalidateQueries({ queryKey: ['gallery', 'candidates'] })
            void queryClient.invalidateQueries({ queryKey: ['gallery', 'token'] })
        }
    })

    return { put, remove }
}

/** Whether the report behind a share token is on the wall. */
export function useGalleryToken(api: ApiClient | null, token: string | null) {
    const { data } = useQuery({
        queryKey: queryKeys.galleryToken(token ?? ''),
        queryFn: async () => {
            if (!api || !token) throw new Error('No API client or token')
            return await api.getGalleryByToken(token)
        },
        enabled: Boolean(api && token),
        retry: false,
        staleTime: 60_000
    })
    return data ?? null
}
