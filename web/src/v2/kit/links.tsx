import { useNavigate } from '@tanstack/react-router'
import { useCallback, type ReactNode, type MouseEvent } from 'react'
import type { LinkTarget } from '../api/model'
import { IconOut } from './Icons'

/** The router reads a search value as JSON when it can: a file named 2026 must stay text. */
const asSearch = (v: string) => { try { JSON.parse(v); return JSON.stringify(v) } catch { return v } }

/** Every v2 page path in one place. */
export const P = {
    home: '/',
    /** 过一遍, full screen. With an ask id it opens on that one. */
    review: (ask?: string) => `/review${ask ? `?a=${encodeURIComponent(ask)}` : ''}`,
    handover: '/handover',
    items: '/items',
    /** One item: its reports and its dialogue. With a report id it opens on that report. */
    item: (id: string, report?: string) => `/items/${encodeURIComponent(id)}${report ? `?r=${encodeURIComponent(report)}` : ''}`,
    staff: '/staff',
    /** One employee. view: which of its three views opens (规矩 = rules, 设置 = set). None = 事情. */
    person: (id: string, view?: 'rules' | 'set') => `/staff/${encodeURIComponent(id)}${view ? `?t=${view}` : ''}`,
    /** A report on a page of its own. With an ask id it opens at that question. */
    report: (id: string, ask?: string) => `/r/${encodeURIComponent(id)}${ask ? `?q=${encodeURIComponent(ask)}` : ''}`,
    me: '/me',
    /** 任务总览: how the whole team stands. */
    overview: '/me/overview',
    gallery: '/me/gallery',
    schedules: '/me/schedules',
    /** With one of them open. */
    schedule: (id: string) => `/me/schedules?s=${encodeURIComponent(id)}`,
    memory: '/me/memory',
    memoryEntry: (id: string) => `/me/memory?m=${encodeURIComponent(id)}`,
    runtime: '/me/runtime',
    /** 终端和文件 of one session. t: which part. f: one file, staged: its changes that are in the next commit. */
    tools: (session: string, t?: 'terminal' | 'files' | 'changes' | 'preview', f?: string, staged?: boolean) => {
        const q = [t && `t=${t}`, f !== undefined && `f=${encodeURIComponent(asSearch(f))}`, staged && 's=staged'].filter(Boolean).join('&')
        return `/tools/${encodeURIComponent(session)}${q ? `?${q}` : ''}`
    },
    settings: '/me/settings',
    /** One group of the settings. */
    settingsOf: (group?: string) => `/me/settings${group ? `?g=${encodeURIComponent(group)}` : ''}`,
} as const

export function hrefOf(to: LinkTarget): string {
    switch (to.kind) {
        case 'item': return P.item(to.id, to.report)
        case 'conversation': return P.item(to.id)
        case 'report': return P.report(to.id)
        case 'employee': return P.person(to.id)
        case 'schedule': return P.schedule(to.id)
        case 'url': return to.url
    }
}

/** Navigate to a path string. External links open a new tab. replace: this page is left out of the history. */
export function useGo() {
    const navigate = useNavigate()
    return useCallback((to: string | LinkTarget, replace?: boolean) => {
        const href = typeof to === 'string' ? to : hrefOf(to)
        if (/^https?:/.test(href)) {
            window.open(href, '_blank', 'noopener')
            return
        }
        void navigate({ to: href, replace })
    }, [navigate])
}

/** A page of the app in a new tab, as one icon. Only on a computer: a phone has no tabs beside each other. */
export function NewTab(props: { to: string; label: string }) {
    return <span className="m-desk-only"><a className="m-iconbtn m-newtab" href={props.to} target="_blank" rel="noopener" aria-label={props.label} title={props.label}><IconOut /></a></span>
}

/** A plain anchor that routes inside the app. Keeps middle click and cmd+click. */
export function A(props: { to: string | LinkTarget; className?: string; children: ReactNode; label?: string; current?: boolean | 'page' | 'true'; onClick?: () => void; /** It takes the place of this page in the history. */ replace?: boolean }) {
    const go = useGo()
    const href = typeof props.to === 'string' ? props.to : hrefOf(props.to)
    const external = /^https?:/.test(href)
    const onClick = (e: MouseEvent<HTMLAnchorElement>) => {
        props.onClick?.()
        if (external || e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return
        e.preventDefault()
        go(href, props.replace)
    }
    const current = props.current === true ? 'page' : props.current || undefined
    return (
        <a href={href} className={props.className} onClick={onClick} aria-label={props.label} aria-current={current} target={external ? '_blank' : undefined} rel={external ? 'noopener' : undefined}>
            {props.children}
        </a>
    )
}

