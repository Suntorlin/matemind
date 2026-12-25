import { clsx, type ClassValue } from 'clsx'
import { extendTailwindMerge } from 'tailwind-merge'

// Teach tailwind-merge the named type scale, otherwise `text-footnote` reads as a colour and drops `text-[var(--…)]`.
const twMerge = extendTailwindMerge({
    extend: {
        theme: {
            radius: ['chip', 'control', 'tile', 'card', 'container', 'sheet']
        },
        classGroups: {
            'font-size': [{ text: ['micro', 'caption', 'footnote', 'body', 'headline', 'appbar', 'title', 'display'] }]
        }
    }
})

export function cn(...inputs: ClassValue[]): string {
    return twMerge(clsx(inputs))
}

/**
 * Decode base64 string to UTF-8 text
 */
export function decodeBase64(value: string): { text: string; ok: boolean } {
    try {
        const binaryString = atob(value)
        const bytes = Uint8Array.from(binaryString, (char) => char.charCodeAt(0))
        const text = new TextDecoder('utf-8').decode(bytes)
        return { text, ok: true }
    } catch {
        return { text: '', ok: false }
    }
}

/**
 * Encode UTF-8 text to base64 string
 */
export function encodeBase64(value: string): string {
    const bytes = new TextEncoder().encode(value)
    const binaryString = Array.from(bytes, (byte) => String.fromCharCode(byte)).join('')
    return btoa(binaryString)
}

