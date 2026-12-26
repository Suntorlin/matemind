import { useEffect, useState, type ReactNode } from 'react'
import { useRouter } from '@tanstack/react-router'
import { useMatters } from '../api/matters'
import { useWaits } from '../api/outbox'
import { Xiaoha } from './Avatar'
import { IconBack, IconInbox, IconItems, IconMe, IconStaff } from './Icons'
import { A, P, useGo } from './links'
import { draftWaits } from './Composer'
import { Toaster, toast } from './Overlays'
import { Tips } from './Tips'
import { openAskXiaoha } from './askXiaoha'

export type NavKey = 'home' | 'items' | 'staff' | 'me'
const NAV: { key: NavKey; label: string; to: string; Icon: typeof IconInbox }[] = [
    { key: 'home', label: '收件箱', to: P.home, Icon: IconInbox },
    { key: 'items', label: '事项', to: P.items, Icon: IconItems },
    { key: 'staff', label: '员工', to: P.staff, Icon: IconStaff },
    { key: 'me', label: '我', to: P.me, Icon: IconMe },
]

/** How many things the user must decide: a report with its questions is one. The only number on the navigation. */
export function useDecideCount(): number {
    return useMatters().data?.length ?? 0
}

function NavLinks(props: { current: NavKey | null; icons?: boolean }) {
    const n = useDecideCount()
    return NAV.map(({ key, label, to, Icon }) => (
        <A key={key} to={to} className="m-nav" current={props.current === key} label={key === 'home' && n ? `收件箱，${n} 件要你定` : undefined}>
            {props.icons ? <Icon /> : null}{label}
            {key === 'home' && n ? <span className="m-count" aria-hidden="true">{n}</span> : null}
        </A>
    ))
}

export function TopNav(props: { current: NavKey | null }) {
    return (
        <nav className="m-top" aria-label="主导航">
            <span className="m-brand">Matemind</span>
            <NavLinks current={props.current} />
            <button type="button" className="m-pill m-top__ask" onClick={openAskXiaoha}><Xiaoha size={24} />问小哈 <kbd className="m-kbd">⌘K</kbd></button>
        </nav>
    )
}

/** 问小哈 on the phone, where the top bar is hidden: an icon at the end of the title line. Head and BarHead keep its place free. */
function AskEntry() {
    return <button type="button" className="m-askentry" aria-label="问小哈" title="问小哈" onClick={openAskXiaoha}><Xiaoha size={28} /></button>
}

export function useOnline(): boolean {
    const [on, setOn] = useState(() => (typeof navigator === 'undefined' ? true : navigator.onLine))
    useEffect(() => {
        const f = () => setOn(navigator.onLine)
        window.addEventListener('online', f); window.addEventListener('offline', f)
        return () => { window.removeEventListener('online', f); window.removeEventListener('offline', f) }
    }, [])
    return on
}

/**
 * Back: the page before this one. A page opened from outside has none, so 收件箱, the home page, takes its place. It never adds
 * a page to the history: then two pages would send the user to and fro. Every 返回 uses this. to: for a page that is gone now, where its things are.
 *
 * The number of the page is kept with the page, also when the browser brings a tab back without the pages before it. Going back
 * then does nothing at all, however often it is pressed (seen on a phone). Still here after a moment: the home page.
 */
const STILL_HERE_MS = 350
export function useBack(to: string = P.home) {
    const router = useRouter(), go = useGo()
    return () => {
        const { history } = router, state = () => history.location.state as { __TSR_index?: number; __TSR_key?: string }, was = state()
        if (!((was.__TSR_index ?? 0) > 0)) return go(to, true)
        history.back()
        setTimeout(() => { if (state().__TSR_key === was.__TSR_key) go(to, true) }, STILL_HERE_MS)
    }
}

/** The name of the place 返回 leads to: the home page when there is none before this one. */
export function useBackName(label: string): string {
    const router = useRouter()
    return ((router.history.location.state as { __TSR_index?: number }).__TSR_index ?? 0) > 0 ? label : '收件箱'
}

export function Back(props: { label: string }) {
    const back = useBack(), name = useBackName(props.label)
    return <button type="button" className="m-back" onClick={back}><IconBack />{name}</button>
}

/**
 * Every v2 page. Desktop: top nav with 问小哈. Phone: tab bar below and 问小哈 at the end of the title line, on the 4 first-level pages only.
 * fixed: the page lays out its own scroll (a Work layout). detail: a page one level down.
 */
export function Page(props: { nav: NavKey; title: string; detail?: boolean; fixed?: boolean; children: ReactNode }) {
    const online = useOnline(), waits = useWaits().length
    useEffect(() => { document.title = props.title === 'Matemind' ? props.title : `${props.title} · Matemind` }, [props.title])
    const go = useGo(), home = props.nav === 'home' && !props.detail
    // What waits for the network goes out from its box. On another page the user is told, and one tap gets there.
    useEffect(() => {
        if (home) return
        const back = () => { if (draftWaits()) toast('连上了。你先存着的那件还没发', { label: '去发', run: () => go(P.home) }) }
        window.addEventListener('online', back)
        return () => window.removeEventListener('online', back)
    }, [home, go])
    return (
        <div className="m-app" data-v2-page>
            <div>
                <TopNav current={props.nav} />
                {online ? null : <div className="m-bar" role="status">{waits ? `没有网络。存着 ${waits} 条，连上就发。` : '没有网络。发的话和定的事先存着，连上就发，别的先做不了。'}</div>}
            </div>
            <main className={`m-main${props.fixed ? ' m-main--fixed' : ''}`}>{props.detail ? null : <AskEntry />}{props.children}</main>
            {props.detail ? null : <nav className="m-tabs" aria-label="主导航"><NavLinks current={props.nav} icons /></nav>}
            <Toaster />
            <Tips />
        </div>
    )
}
