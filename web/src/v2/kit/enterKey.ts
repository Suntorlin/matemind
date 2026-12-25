import { useEffect } from 'react'
import { readEnterBehavior } from '@/hooks/useEnterBehavior'

/**
 * 设置 › 回车键. The boxes send on Enter and break the line on Shift+Enter. When the user wants it the other way round,
 * the keys are turned here, before a box sees them, so every box works the same and none needs to know.
 */
export function useEnterKey() {
    useEffect(() => {
        const on = (e: KeyboardEvent) => {
            const box = e.target instanceof HTMLTextAreaElement ? e.target : null
            if (e.key !== 'Enter' || e.isComposing || !box?.closest('.m-dock, .m-prompt, .m-notes__card, .m-sayown') || readEnterBehavior() !== 'newline') return
            e.stopPropagation()
            if (e.shiftKey || e.metaKey || e.ctrlKey) { e.preventDefault(); box.form?.requestSubmit() }
        }
        window.addEventListener('keydown', on, true)
        return () => window.removeEventListener('keydown', on, true)
    }, [])
}
