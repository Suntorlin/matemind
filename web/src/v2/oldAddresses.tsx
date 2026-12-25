import { useCallback, useEffect, useState } from 'react'
import { createRoute, useLocation, type AnyRoute } from '@tanstack/react-router'
import { useQuery } from '@tanstack/react-query'
import { decodeBase64 } from '@/lib/utils'
import { useSource } from './api/hooks'
import { Blank, Body, Button, Fail, Loading, P, Page, useGo } from './kit'

/** The groups of the old settings page and where their lines are now. */
const GROUP: Record<string, string> = { claudeAccounts: 'accounts', machines: 'machines', general: 'general', interaction: 'general', dataDiagnostics: 'data', about: 'about' }

/** An address of the old app for one session: the hub still puts it in notifications, and people have saved it. */
export const oldSession = (id: string) => `/sessions/${encodeURIComponent(id)}`

/** The parts of an old session page that are now on /tools. */
function toolsOf(session: string, part: string | undefined, query: string): string | null {
    const q = new URLSearchParams(query)
    if (part === 'terminal' || part === 'preview') return P.tools(session, part)
    if (part === 'files') return P.tools(session, q.get('tab') === 'changes' ? 'changes' : 'files')
    if (part !== 'file') return null
    // The path was base64. A + in it comes out of the address as a space.
    const raw = (q.get('path') ?? '').replace(/ /g, '+'), path = decodeBase64(raw)
    return raw ? P.tools(session, q.get('tab') === 'directories' ? 'files' : 'changes', path.ok ? path.text : raw, q.get('staged') === 'true') : P.tools(session, 'files')
}

/** Where an old address goes. `session`: the item it works on must be looked up first. Null: not an old address. */
export function newAddress(path: string): string | { session: string } | null {
    const [, top, rest, query] = /^\/(sessions|groups|settings|debug)(?:\/([^?#]*))?(?:\?([^#]*))?(?:#.*)?$/.exec(path) ?? []
    if (!top) return null
    const [first = '', part] = (rest ?? '').split('/').map(decodeURIComponent)
    if (top === 'settings') return P.settingsOf(GROUP[first])
    return top === 'sessions' && first && first !== 'new' ? toolsOf(first, part, query ?? '') ?? { session: first } : P.home
}

const useItemOfSession = (id: string | null) => { const s = useSource(); return useQuery({ queryKey: ['v2', 'itemOfSession', id], queryFn: () => s.itemOfSession(id!), enabled: !!id, staleTime: 60_000, retry: 0 }) }

/** Opens an address that may be an old one, without a stop on the old address. */
export function useOpenAddress() {
    const go = useGo(), source = useSource()
    return useCallback(async (address: string) => {
        const to = newAddress(address)
        if (to === null || typeof to === 'string') return go(to ?? address)
        const item = await source.itemOfSession(to.session).catch(() => null)
        // Not found: the old address itself says so (Moved), and opens nothing else.
        go(item ? P.item(item) : address)
    }, [go, source])
}

function Moved() {
    // The address it came in on: on the way out the location is already the new one.
    const here = useLocation({ select: (l) => l.href }), [path] = useState(here), to = newAddress(path) ?? P.home
    const item = useItemOfSession(typeof to === 'string' ? null : to.session), go = useGo()
    const known = typeof to === 'string' ? to : item.data ? P.item(item.data) : null
    // The target may carry a search part, so it goes through useGo like every other link.
    useEffect(() => { if (known) go(known, true) }, [known, go])
    return (
        <Page nav="items" title="Matemind" detail><Body>
            {known || item.isPending || item.isRefetching ? <Loading label="正在打开" />
                : item.isError ? <Fail what="这件事没取到" error={item.error} onRetry={() => void item.refetch()} />
                    : <Blank title="这个旧地址没有对应的事" text="可能没有迁过来，去事项里找找。"><Button kind="primary" onClick={() => go(P.items, true)}>去事项</Button></Blank>}
        </Body></Page>
    )
}

/** /sessions, /groups, /settings and /debug are gone. Old links to them open the page that has the thing now. */
export function oldAddresses(root: AnyRoute) {
    return ['/sessions', '/groups', '/settings', '/debug'].flatMap((p) => [p, `${p}/$`]).map((path) => createRoute({ getParentRoute: () => root, path, component: Moved }))
}
