import { createContext, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import type { ApiClient } from '@/api/client'
import type { CallOptions } from './call'
import { roomBrain } from './cerebellum'
import { journal, type Entry } from './journal'
import { Proactive, ProactiveStore } from './proactive'
import { CompanionSession, type VoicePort } from './session'

/**
 * The brain-room call (Gemini cerebellum + Matemind brain) for the whole app: one per window.
 * It sits above the router outlet, so switching pages or folding the orb's panel keeps the call up.
 * Only the hang-up button, closing the page or a long silence ends it.
 */
export type Xiaoha = {
    room: CompanionSession
    call: CallOptions
    /** Is the brain room open on this Hub? undefined while unknown. */
    roomOpen: () => Promise<boolean>
    /** 主动开口：工作台「需要你」的新事项、去重、稍后和免打扰。 */
    proactive: Proactive
}

const Context = createContext<Xiaoha | null>(null)

export function XiaohaProvider({ api, children }: { api: ApiClient | null; children: ReactNode }) {
    // The app swaps its ApiClient when the token refreshes; always use the latest one.
    const latest = useRef(api)
    latest.current = api
    const [value] = useState<Xiaoha>(() => {
        const port = new Proxy({} as VoicePort, {
            get: (_, key) => (...args: unknown[]) => {
                const client = latest.current as unknown as Record<PropertyKey, (...a: unknown[]) => unknown> | null
                if (!client) throw Error('signed out')
                return client[key](...args)
            }
        })
        let known: Promise<boolean> | undefined
        const room = new CompanionSession(port, { kind: 'overview' })
        return {
            room,
            proactive: new Proactive(new ProactiveStore(), { say: room.announce }),
            call: { engine: 'brain', brain: roomBrain(port.voiceRoomFetch) },
            roomOpen: () => known ??= port.voiceRoomFetch('/api/voice/room', { cache: 'no-store' })
                .then(async res => res.ok && (await res.json() as { brain?: boolean }).brain === true)
                .catch(() => { known = undefined; return false })
        }
    })
    useEffect(() => {
        const { room } = value
        const end = () => room.reset()
        // 手机切到后台或锁屏：暂停待命，回到页面自动恢复。电脑切标签页不暂停（在别的标签页里也能叫小哈）。
        const phone = () => Boolean(window.matchMedia?.('(pointer: coarse)').matches)
        const visibility = () => {
            if (!phone()) return
            if (document.hidden) room.pauseCall()
            else void room.resumeCall()
        }
        window.addEventListener('pagehide', end)
        document.addEventListener('visibilitychange', visibility)
        return () => {
            window.removeEventListener('pagehide', end)
            document.removeEventListener('visibilitychange', visibility)
            room.reset()
        }
    }, [value])
    const ready = useMemo(() => api ? value : null, [api, value])
    return <Context.Provider value={ready}>{children}</Context.Provider>
}

export const useXiaoha = () => useContext(Context)

/**
 * 运行记录存在本机 Hub：登录后连上（补传待传队列、读一次），退出后只留本机队列。
 * App 在每个页面都调用，包括不挂 XiaohaProvider 的全屏 /companion。
 */
export function useJournalSync(api: ApiClient | null) {
    // The app swaps its ApiClient when the token refreshes; always use the latest one.
    const latest = useRef(api)
    latest.current = api
    const signedIn = Boolean(api)
    useEffect(() => {
        if (!signedIn) { journal.connect(null); return }
        const client = () => { if (!latest.current) throw Error('signed out'); return latest.current }
        journal.connect({
            list: (from, to) => client().getCompanionJournal<Entry>(from, to),
            save: entries => client().saveCompanionJournal(entries),
            clear: () => client().clearCompanionJournal()
        })
        return () => journal.connect(null)
    }, [signedIn])
}
