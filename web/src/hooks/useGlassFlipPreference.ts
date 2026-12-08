import { useCallback, useEffect, useState } from 'react'

/** 液态玻璃翻页 in 一问一页: off unless the reader turns it on in Settings. */
export const GLASS_FLIP_STORAGE_KEY = 'matemind:glassFlip:v1'
/** Same-tab change notice (the storage event only reaches other tabs). */
const GLASS_FLIP_EVENT = 'matemind:glassFlip'

export function readGlassFlipPreference(): boolean {
    if (typeof window === 'undefined') return false
    try {
        return window.localStorage.getItem(GLASS_FLIP_STORAGE_KEY) === 'on'
    } catch {
        return false
    }
}

function writeGlassFlipPreference(enabled: boolean): void {
    if (typeof window === 'undefined') return
    try {
        window.localStorage.setItem(GLASS_FLIP_STORAGE_KEY, enabled ? 'on' : 'off')
    } catch {
        // Ignore storage errors
    }
    try {
        window.dispatchEvent(new Event(GLASS_FLIP_EVENT))
    } catch {
        // Ignore
    }
}

export function useGlassFlipPreference(): { glassFlip: boolean; setGlassFlip: (enabled: boolean) => void } {
    const [glassFlip, setState] = useState<boolean>(readGlassFlipPreference)

    const setGlassFlip = useCallback((enabled: boolean) => {
        setState(enabled)
        writeGlassFlipPreference(enabled)
    }, [])

    useEffect(() => {
        if (typeof window === 'undefined') return
        const sync = () => setState(readGlassFlipPreference())
        const onStorage = (event: StorageEvent) => { if (event.key === GLASS_FLIP_STORAGE_KEY) sync() }
        window.addEventListener('storage', onStorage)
        window.addEventListener(GLASS_FLIP_EVENT, sync)
        return () => {
            window.removeEventListener('storage', onStorage)
            window.removeEventListener(GLASS_FLIP_EVENT, sync)
        }
    }, [])

    return { glassFlip, setGlassFlip }
}
