import { useEffect, useRef, useState } from 'react'

type Rec = {
    lang: string
    continuous: boolean
    interimResults: boolean
    start(): void
    stop(): void
    onresult: ((e: { resultIndex: number; results: ArrayLike<ArrayLike<{ transcript: string }> & { isFinal: boolean }> }) => void) | null
    onend: (() => void) | null
    onerror: ((e?: { error?: string }) => void) | null
}

function ctor(): (new () => Rec) | null {
    if (typeof window === 'undefined') return null
    const w = window as unknown as { SpeechRecognition?: new () => Rec; webkitSpeechRecognition?: new () => Rec }
    return w.SpeechRecognition ?? w.webkitSpeechRecognition ?? null
}

const WHY: Record<string, string> = {
    'not-allowed': '浏览器没有给麦克风权限', 'service-not-allowed': '浏览器没有给麦克风权限',
    'audio-capture': '没找到麦克风', network: '语音识别连不上网络',
}

const LANG = 'matemind-voice-lang'
/** 设置 › 听写语言: what the browser listens for. */
export const dictationLang = () => { try { return localStorage.getItem(LANG) || 'zh-CN' } catch { return 'zh-CN' } }
export const setDictationLang = (code: string) => { try { if (code === 'zh-CN') localStorage.removeItem(LANG); else localStorage.setItem(LANG, code) } catch { /* no storage: it stays Chinese */ } }

/**
 * Browser dictation in the language of 设置. Final text goes to onText; `interim` is what it hears right now and may still change.
 * cancel() stops and drops whatever comes later (the user typed or sent). onFail gets a plain reason.
 */
export function useSpeech(onText: (t: string) => void, onFail?: (reason: string) => void) {
    const C = ctor()
    const [listening, setListening] = useState(false), [interim, setInterim] = useState('')
    const rec = useRef<Rec | null>(null), heard = useRef('')
    const cb = useRef({ onText, onFail })
    cb.current = { onText, onFail }
    const hear = (t: string) => { heard.current = t; setInterim(t) }
    const cancel = () => {
        const r = rec.current
        rec.current = null
        hear('')
        setListening(false)
        if (r) { r.onresult = r.onend = r.onerror = null; r.stop() }
    }
    useEffect(() => () => { const r = rec.current; if (r) { r.onresult = r.onend = r.onerror = null; r.stop() } }, [])
    const toggle = () => {
        if (!C) return
        if (listening) return rec.current?.stop()
        const r = new C()
        r.lang = dictationLang()
        r.continuous = true
        r.interimResults = true
        r.onresult = (e) => {
            let done = '', live = ''
            for (let i = 0; i < e.results.length; i++) {
                const t = e.results[i][0].transcript
                if (!e.results[i].isFinal) live += t
                else if (i >= e.resultIndex) done += t
            }
            if (done) cb.current.onText(done)
            hear(live)
        }
        // Some browsers stop without a final result: keep the last words they heard.
        r.onend = () => { if (heard.current) cb.current.onText(heard.current); rec.current = null; hear(''); setListening(false) }
        r.onerror = (e) => { const reason = WHY[e?.error ?? '']; if (reason) cb.current.onFail?.(reason) }
        rec.current = r
        try { r.start(); setListening(true) } catch { rec.current = null; cb.current.onFail?.('这个浏览器现在用不了语音') }
    }
    return { supported: !!C, listening, interim, toggle, cancel }
}
