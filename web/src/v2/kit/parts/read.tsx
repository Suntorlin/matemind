import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { openReportImage } from '@/components/AssistantChat/ReportImageViewer'
import { useFrameHeight } from '@/components/AssistantChat/ReportFrame'
import { useQueryClient } from '@tanstack/react-query'
import { useSource, v2Keys } from '../../api/hooks'
import { IconButton } from '../Controls'
import { IconClip, IconFile } from '../Icons'
import { P, useGo } from '../links'
import { Menu, toast } from '../Overlays'
import { why } from '../words'

/** The report the text belongs to. Its files are read with the user's login, so a private report shows its pictures too. */
export const ReportFrom = createContext<{ id: string; shareUrl?: string | null } | null>(null)

/** 「asset://<id>」, or a share link an agent pasted in its place. */
export function assetIdOf(src: string): string | null {
    const id = /^asset:\/\/([^\s?#/]+)/.exec(src)?.[1] ?? /\/share\/r\/[^/]+\/assets\/([^/?#]+)/.exec(src)?.[1]
    if (!id) return null
    try { return decodeURIComponent(id) } catch { return id }
}

type File = { url: string; type: string }
/** What a file is called on the disk of the user: the words of the picture, never its number. */
export function fileName(words: string, type: string): string {
    const base = words.replace(/[\\/:*?"<>|\s]+/g, ' ').trim().slice(0, 60) || '图'
    const end = { 'image/jpeg': 'jpg', 'image/svg+xml': 'svg' }[type] ?? /^image\/([a-z0-9]+)$/.exec(type)?.[1]
    return /\.\w{2,5}$/.test(base) || !end ? base : `${base}.${end}`
}

/** Loads one file of the report when it comes near the screen. The address lives as long as the picture is on the page. */
function useAsset(id: string | null, near: boolean) {
    const from = useContext(ReportFrom), source = useSource(), report = from?.id
    const [file, setFile] = useState<File | null>(null), [error, setError] = useState<{ text: string; gone: boolean; cleaned?: boolean } | null>(null), [tries, setTries] = useState(0)
    useEffect(() => {
        if (!id || !near) return
        if (!report) { setError({ text: '不知道它属于哪份报告', gone: true }); return }
        let url = '', dead = false
        setError(null)
        source.reportAsset(report, id).then((b) => { if (dead) return; url = URL.createObjectURL(b); setFile({ url, type: b.type }) }, (e: unknown) => { if (!dead) setError({ text: why(e), gone: (e as { code?: string }).code === 'not_found', cleaned: (e as { code?: string }).code === 'cleaned' }) })
        return () => { dead = true; if (url) URL.revokeObjectURL(url) }
    }, [id, near, report, source, tries])
    return { file, error, retry: () => setTries((n) => n + 1) }
}

/** A picture, a video, a sound or a file where the report puts it. The text of the picture is its caption. */
export function AssetMedia(props: { src: string; alt: string }) {
    const id = assetIdOf(props.src), box = useRef<HTMLSpanElement>(null)
    const [near, setNear] = useState(false), [broken, setBroken] = useState(false)
    useEffect(() => {
        if (typeof IntersectionObserver === 'undefined' || !box.current) { setNear(true); return }
        const o = new IntersectionObserver((e) => { if (e.some((x) => x.isIntersecting)) { setNear(true); o.disconnect() } }, { rootMargin: '800px' })
        o.observe(box.current)
        return () => o.disconnect()
    }, [])
    const { file, error, retry } = useAsset(id, near)
    const url = id ? file?.url : props.src
    const type = id ? file?.type ?? '' : /\.(mp4|webm|mov)(\?|$)/i.test(props.src) ? 'video/' : /\.(mp3|wav|m4a|ogg)(\?|$)/i.test(props.src) ? 'audio/' : 'image/'
    const fail = error?.text ?? (broken || !props.src ? '地址打不开' : null)
    // The file name is no caption.
    const caption = /^[\w.-]+\.\w{2,5}$/.test(props.alt) ? '' : props.alt
    return (
        <span className="m-asset" ref={box} data-src={props.src} data-alt={props.alt}>
            {error?.cleaned ? <span className="m-note">已清理：{props.alt || '没有说明'}</span> : fail ? <span className="m-note">图没取到：{props.alt || '没有说明'}。{fail}。{id && !error?.gone ? <> <button type="button" className="m-link" onClick={() => { setBroken(false); retry() }}>重试</button></> : null}</span>
                : !url ? <span className="m-asset__wait" role="status" aria-label="正在取图" />
                    : type.startsWith('image/') ? <button type="button" className="m-asset__open" aria-label={`放大看：${caption || '图'}`} onClick={() => openReportImage({ items: [{ src: url, caption, download: url, name: fileName(props.alt, type) }], index: 0 })}><img src={url} alt={props.alt} loading="lazy" decoding="async" onError={() => setBroken(true)} /></button>
                        : type.startsWith('video/') ? <video src={url} controls playsInline preload="metadata" aria-label={props.alt} />
                            : type.startsWith('audio/') ? <audio src={url} controls preload="metadata" aria-label={props.alt} />
                                : <a href={url} download={props.alt || '附件'}>下载 {props.alt || '附件'}</a>}
            {!fail && url && caption && /^(image|video|audio)\//.test(type) ? <span className="m-note">{caption}</span> : null}
        </span>
    )
}

/** 「…/share/r/<token>」: a report, and not one of its files. */
const reportAt = (href: string) => /\/share\/r\/([\w-]{16,})\/?(?:[?#].*)?$/.exec(href)?.[1] ?? null
/** Opens a link to a report: here when this app has it, else where the link leads. */
export function useReportLink() {
    const source = useSource(), qc = useQueryClient(), go = useGo()
    return useCallback((href: string) => {
        const token = reportAt(href), away = () => window.open(new URL(href, location.href).href, '_blank', 'noopener')
        if (!token) { away(); return }
        void qc.fetchQuery({ queryKey: v2Keys.report(token), queryFn: () => source.report(token), staleTime: 60_000 }).then(() => go(P.report(token)), (e: unknown) => { if ((e as { code?: string }).code === 'not_found') away(); else toast(`没打开：${why(e)}`) })
    }, [source, qc, go])
}

/** A link in a text. A file of the report downloads with the user's login, a report this app has opens here; everything else opens in a new tab. */
export function AssetLink(props: { href?: string; children: ReactNode }) {
    const id = assetIdOf(props.href ?? ''), from = useContext(ReportFrom), source = useSource(), openReport = useReportLink()
    const [state, setState] = useState('')
    if (!id && reportAt(props.href ?? '')) return <a href={props.href} target="_blank" rel="noopener noreferrer" onClick={(e) => { if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return; e.preventDefault(); openReport(props.href!) }}>{props.children}</a>
    if (!id || !from) return <a href={props.href || undefined} target="_blank" rel="noopener noreferrer">{props.children}</a>
    const save = async () => {
        setState('，在取')
        try {
            const url = URL.createObjectURL(await source.reportAsset(from.id, id)), a = document.createElement('a')
            a.href = url; a.download = document.getElementById(`f-${id}`)?.textContent?.trim() || '附件'; a.click()
            setTimeout(() => URL.revokeObjectURL(url), 60_000); setState('')
        } catch (e) { setState(`，没取到：${why(e)}`) }
    }
    return <><button type="button" className="m-asset__file" onClick={() => void save()}><span id={`f-${id}`}>{props.children}</span></button><span className="m-note" role="status">{state}</span></>
}

let drawn = 0
/** A mermaid diagram. While it draws, and when it cannot be drawn, the source shows as code. */
export function Diagram(props: { code: string }) {
    const [svg, setSvg] = useState('')
    useEffect(() => {
        let dead = false
        const id = `m-diagram-${++drawn}`
        setSvg('')
        void import('mermaid').then(async ({ default: m }) => {
            const dark = document.documentElement.getAttribute('data-theme') === 'dark' || (!document.documentElement.getAttribute('data-theme') && matchMedia('(prefers-color-scheme: dark)').matches)
            m.initialize({ startOnLoad: false, securityLevel: 'strict', suppressErrorRendering: true, theme: dark ? 'dark' : 'neutral' })
            const r = await m.render(id, props.code)
            if (!dead) setSvg(r.svg)
        }).catch(() => undefined)
        return () => { dead = true }
    }, [props.code])
    return svg ? <div className="m-diagram" data-src={props.code} role="img" aria-label="流程图" dangerouslySetInnerHTML={{ __html: svg }} /> : <pre tabIndex={0}><code>{props.code}</code></pre>
}

// In a closed frame localStorage throws, and many pages keep their language or theme in it: give them one in memory.
const FRAME_HEAD = `<script>(function(){for(var k of ['localStorage','sessionStorage']){try{window[k]}catch(e){(function(){var m={};Object.defineProperty(window,k,{value:{getItem:function(x){return x in m?m[x]:null},setItem:function(x,v){m[x]=String(v)},removeItem:function(x){delete m[x]},clear:function(){m={}}}})})()}}})()</script>`
const FRAME_END = `<script>(function(){var last=0;function p(){var b=document.body,h=b?Math.ceil(Math.max(b.getBoundingClientRect().bottom+scrollY,b.scrollHeight)):0;if(h>0&&Math.abs(h-last)>1){last=h;parent.postMessage({type:'matemind-report-height',h:Math.min(h,200000)},'*')}}new ResizeObserver(p).observe(document.body);addEventListener('load',p);p()})()</script>`

/**
 * Links in the page. The frame has no address of its own, so 「#s1」 means the app's address and would load the app into the
 * frame. It is as tall as its page, so the app scrolls: the page only says where the section is. Anything else opens a
 * new tab, and a report the app may have here is asked for first. Pictures above the section that load on the way move it:
 * for some seconds the page says again where it is.
 */
const FRAME_LINKS = `<script>(function(){var el=null,end=0,run=0;function goto(again){parent.postMessage({type:'matemind-report-goto',y:el?el.getBoundingClientRect().top+scrollY:0,again:!!again},'*')}document.addEventListener('click',function(e){var a=e.target&&e.target.closest?e.target.closest('a[href],area[href]'):null;if(!a||e.defaultPrevented)return;var h=(a.getAttribute('href')||'').trim();if(/^(javascript|data|blob):/i.test(h))return;if(!h||h[0]==='#'){e.preventDefault();var n=h.slice(1);try{n=decodeURIComponent(n)}catch(x){}var t=n?document.getElementById(n)||document.getElementsByName(n)[0]:null;if(!t&&n&&n!=='top')return;for(var d=t;d;d=d.parentElement)if(d.tagName==='DETAILS')d.open=true;el=t;end=Date.now()+5000;goto();clearInterval(run);run=setInterval(function(){if(!el||Date.now()>end)clearInterval(run);else goto(true)},250);if(t){if(!t.hasAttribute('tabindex'))t.setAttribute('tabindex','-1');t.style.outline='none';t.focus({preventScroll:true})}return}if(/^(mailto|tel):/i.test(h))return;if(/\\/share\\/r\\/[\\w-]{16,}\\/?(?:[?#].*)?$/.test(h)&&!e.metaKey&&!e.ctrlKey&&!e.shiftKey){e.preventDefault();parent.postMessage({type:'matemind-report-link',href:h},'*');return}a.setAttribute('target','_blank');a.setAttribute('rel','noopener noreferrer')})})()</script>`

/** The part of the page that scrolls around an element. */
const scrollerOf = (el: HTMLElement) => { let e = el.parentElement; while (e && !/auto|scroll/.test(getComputedStyle(e).overflowY)) e = e.parentElement; return e }

/** A report that is a whole web page. The page comes with the user's login and runs closed off: it cannot reach the app or its login. */
export function PageFrame(props: { html: string; title: string }) {
    const frame = useRef<HTMLIFrameElement>(null), height = useFrameHeight(frame), openReport = useReportLink()
    useEffect(() => {
        // Once the user scrolls, the section is not chased any more.
        let mine = false, began = 0, was = 0
        const hand = () => { mine = false }
        const on = (e: MessageEvent) => {
            if (!frame.current || e.source !== frame.current.contentWindow) return
            const d = e.data as { type?: string; y?: unknown; href?: unknown; again?: boolean } | null
            if (d?.type === 'matemind-report-link' && typeof d.href === 'string') { openReport(d.href); return }
            if (d?.type !== 'matemind-report-goto' || typeof d.y !== 'number' || (d.again && !mine)) return
            const box = scrollerOf(frame.current), still = matchMedia('(prefers-reduced-motion: reduce)').matches
            if (!d.again) { mine = true; began = Date.now(); was = d.y }
            // Under the bar of the page, which stays on top of the text.
            const bar = box?.querySelector('.m-work__head')?.getBoundingClientRect().height ?? 0
            const by = box ? frame.current.getBoundingClientRect().top + d.y - box.getBoundingClientRect().top - bar - 8 : 0
            // The first move glides for a moment; it is put right only when the section itself went elsewhere, or after it.
            if (d.again && (Math.abs(by) < 4 || (d.y === was && Date.now() - began < 900))) return
            was = d.y
            box?.scrollBy({ top: by, behavior: d.again || still ? 'auto' : 'smooth' })
        }
        const moves = ['wheel', 'touchmove', 'keydown'] as const
        window.addEventListener('message', on); moves.forEach((m) => window.addEventListener(m, hand, { passive: true }))
        return () => { window.removeEventListener('message', on); moves.forEach((m) => window.removeEventListener(m, hand)) }
    }, [openReport])
    const doc = useMemo(() => {
        const h = props.html, head = /<head[^>]*>/i.exec(h), end = h.toLowerCase().lastIndexOf('</body>'), foot = FRAME_LINKS + FRAME_END
        const tail = end < 0 ? h + foot : h.slice(0, end) + foot + h.slice(end)
        return head ? tail.slice(0, head.index + head[0].length) + FRAME_HEAD + tail.slice(head.index + head[0].length) : FRAME_HEAD + tail
    }, [props.html])
    return <iframe ref={frame} className="m-frame__page" title={props.title} srcDoc={doc} sandbox="allow-scripts allow-popups allow-popups-to-escape-sandbox allow-forms allow-downloads" style={{ height }} />
}

/** A place in a list of questions. It comes to the top of its column when `here` turns true or `turn` changes; not when the page opens. */
export function Slot(props: { here: boolean; turn: number; /** The question the user came for: a line beside it, so nobody takes the dark option for a choice already made. */ mark?: boolean; children: ReactNode }) {
    const box = useRef<HTMLDivElement>(null)
    useEffect(() => { if (props.here && props.turn) box.current?.scrollIntoView?.({ block: 'start', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' }) }, [props.here, props.turn])
    return <div ref={box} className="m-slot" data-at={props.mark || undefined}>{props.children}</div>
}

/** A question that is answered: one line, 「question → answer」. onOpen: a click opens it again. end: a control of its own. */
export function Settled(props: { question: string; answer: string; onOpen?: () => void; end?: ReactNode }) {
    const { question, answer } = props, body = <><span className="m-settled__q">{question}</span><span className="m-settled__a"><span aria-hidden="true">→ </span>{answer}</span></>
    const line = props.onOpen ? <button type="button" className="m-settled" title={`${question} → ${answer}`} aria-label={`改：${question}你选了${answer}`} onClick={props.onOpen}>{body}</button> : null
    return line ? props.end ? <div className="m-settled--row">{line}{props.end}</div> : line
        : <div className="m-settled" title={`${question} → ${answer}`} role="group" aria-label={`${question}你定了：${answer}`}>{body}{props.end}</div>
}

export type Jump = { label: string; onJump: () => void }
/** 依据: the places in the text about this question. One goes there at once, several open a list. */
export function Refs(props: { list: Jump[] }) {
    const { list } = props, [open, setOpen] = useState(false), box = useRef<HTMLSpanElement>(null)
    const label = list.length === 1 ? `看依据：${list[0]!.label}` : `看依据，${list.length} 处`
    return (
        <span ref={box}>
            <IconButton label={label} onClick={() => (list.length === 1 ? list[0]!.onJump() : setOpen(!open))}><IconFile /></IconButton>
            {open ? <Menu trigger={box} label="依据" onClose={() => setOpen(false)}>{list.map((r) => <button key={r.label} type="button" role="menuitem" className="m-menu__item" onClick={() => { setOpen(false); r.onJump() }}><span className="m-menu__b">{r.label}</span></button>)}</Menu> : null}
        </span>
    )
}

/** Who, the title and when, in one run of text: two lines at most on a phone, where a tap shows the rest. */
export function Headline(props: { title: string; lead?: ReactNode; note?: string }) {
    const [all, setAll] = useState(false)
    return <h1 className={`m-title m-headline${all ? ' m-headline--all' : ''}`} title={props.title} aria-label={props.title} aria-description={props.note || undefined} onClick={() => setAll(true)}>{props.lead}{props.title}{props.note ? <span className="m-note"> {props.note}</span> : null}</h1>
}

/** Long words cut after some lines, with 全文 only when something is cut. */
export function Clamp(props: { lines: 1 | 3 | 5; quote?: boolean; children: ReactNode }) {
    const box = useRef<HTMLParagraphElement>(null), [cut, setCut] = useState(false), [all, setAll] = useState(false)
    useLayoutEffect(() => {
        const el = box.current
        if (!el || all) return
        const look = () => setCut(el.scrollHeight > el.clientHeight + 1)
        look()
        if (typeof ResizeObserver === 'undefined') return
        const o = new ResizeObserver(look)
        o.observe(el)
        return () => o.disconnect()
    }, [all, props.children])
    return (
        <div className={`m-cut${props.quote ? ' m-quote' : ''}`}>
            <p ref={box} className={all ? undefined : `m-cut--${props.lines}`}>{props.children}</p>
            {cut || all ? <button type="button" className="m-link" aria-expanded={all} onClick={() => setAll(!all)}>{all ? '收起' : '全文'}</button> : null}
        </div>
    )
}

/** The words as they came, for the one who wants to know. Folded: they are not for everyone. */
export const Raw = (props: { label: string; children: ReactNode }) => <details className="m-raw"><summary>{props.label}</summary><p>{props.children}</p></details>

/** The files that went with a message: each by its name. One that the app can still get opens: a picture over the page, the rest as a file. */
export function SentFiles(props: { files: { name: string; size: string; url?: string }[] }) {
    const source = useSource(), [busy, setBusy] = useState('')
    const open = async (f: { name: string; url?: string }) => {
        setBusy(f.name)
        try {
            const b = await source.attachment(f.url!), url = URL.createObjectURL(b)
            if (b.type.startsWith('image/')) openReportImage({ items: [{ src: url, caption: f.name, download: url, name: f.name }], index: 0 })
            // What a browser shows as a page would run as this app: those are only saved.
            else if (/^(application\/pdf|text\/plain|video\/|audio\/)/.test(b.type)) window.open(url, '_blank', 'noopener')
            else { const a = document.createElement('a'); a.href = url; a.download = f.name; a.click() }
            setTimeout(() => URL.revokeObjectURL(url), 600_000)
        } catch (e) { toast(`「${f.name}」没打开：${why(e)}`) } finally { setBusy('') }
    }
    return <ul className="m-sentfiles" aria-label="带的附件">{props.files.map((f, i) => <li key={i}>{f.url ? <button type="button" className="m-sentfile" title={f.name} disabled={busy === f.name} onClick={() => void open(f)}><IconClip /><span>{f.name}</span><span className="m-note">{f.size}</span></button> : <span className="m-sentfile" title={f.name}><IconClip /><span>{f.name}</span><span className="m-note">{f.size}</span></span>}</li>)}</ul>
}
