import { useEffect, useMemo, useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { useSearch } from '@tanstack/react-router'
import { FeaturedWork, GalleryCard, phaseText } from '@/components/gallery/GalleryCard'
import { GalleryInkDefs } from '@/components/gallery/GalleryCover'
import { GalleryWork } from '@/components/gallery/GalleryWork'
import { RecentWall } from '@/components/gallery/RecentWall'
import { GALLERY_PERIODS, countPhases, matchesFilter, periodDays, phaseOf, sortForWall, type GalleryFilter, type GalleryPeriod } from '@/components/gallery/galleryModel'
import { useGallery, useGalleryActions, useKeepHandbook } from '@/hooks/queries/useGallery'
import { useSessions } from '@/hooks/queries/useSessions'
import { useMinuteClock } from '@/hooks/useMinuteClock'
import { queryKeys } from '@/lib/query-keys'
import { getSessionTitle } from '@/lib/session-title'
import { useTranslation } from '@/lib/use-translation'
import type { GalleryItem } from '@/types/api'
import { Back, BarHead, Blank, Body, Button, Empty, Fail, IconBack, IconButton, IconGallery, IconNext, Loading, P, Page, Pick, SearchBox, Section, Segments, Shared, Sheet, TextButton, PosterWall, WorkBar, toast, useGo, useBack, useOptionalApi, useWallLink, why } from '../kit'

type View = GalleryFilter | 'recent'
const VIEWS: [View, string][] = [['onShow', '在展'], ['starred', '收藏'], ['ending', '快到期'], ['expired', '已过期'], ['recent', '不在墙上的']]

/** The two kinds of works. A handbook belongs to one employee and has a wall of its own. */
type Kind = 'works' | 'handbooks'
const KINDS: { value: Kind; label: string }[] = [{ value: 'works', label: '作品' }, { value: 'handbooks', label: '员工手册' }]
const kindOf = (x: GalleryItem): Kind => (x.handbook ? 'handbooks' : 'works')

/** One work opened: the wall with ?r=<reportId>. */
export const galleryWorkPath = (reportId: string) => `${P.gallery}?r=${encodeURIComponent(reportId)}`

function useSettled(value: string): string {
    const [settled, setSettled] = useState(value)
    useEffect(() => { const timer = setTimeout(() => setSettled(value), 250); return () => clearTimeout(timer) }, [value])
    return settled
}

/** 展厅: the wall, its covers and one work's page are the shared gallery components; the frame around them is the kit. */
export function GalleryPage() {
    const api = useOptionalApi(), now = useMinuteClock(), client = useQueryClient(), go = useGo()
    const { r } = useSearch({ strict: false }) as { r?: string }
    const { items: all, isLoading, error } = useGallery(api)
    const open = r ? all.find((x) => x.reportId === r) : undefined
    // A work opened by its link comes back to the wall it hangs on.
    const [picked, setKind] = useState<Kind | null>(null), kind = open ? kindOf(open) : picked ?? 'works'
    useEffect(() => { if (open) setKind(kindOf(open)) }, [open])
    const items = useMemo(() => all.filter((x) => kindOf(x) === kind), [all, kind])
    const [view, setView] = useState<View | null>(null), [text, setText] = useState('')
    const word = text.trim(), settled = useSettled(word)
    const counts = useMemo(() => countPhases(items, now), [items, now])
    // A view with nothing in it is not offered. An empty wall opens on the reports that could go up on it.
    // Handbooks all show, also when their links ran out: opening one starts its time again.
    const books = kind === 'handbooks', views = books ? VIEWS.slice(0, 1) : VIEWS.filter(([v]) => v === 'recent' || counts[v] > 0)
    const at: View = view && views.some(([v]) => v === view) ? view : views[0][0]
    const numbers = useMemo(() => new Map([...items].sort((a, b) => a.addedAt - b.addedAt).map((x, i) => [x.reportId, i + 1])), [items])
    const shown = at === 'recent' ? [] : sortForWall(items).filter((x) => (books || matchesFilter(x, at, now)) && (!word || `${x.title}${x.lead ?? ''}`.toLowerCase().includes(word.toLowerCase())))

    if (r && !open && api && !isLoading && !error) return (
        <Page nav="me" title="展厅" detail>
            <Body><BarHead back={{ to: P.me, label: '我' }} title="展厅" /><Blank title="这件不在展厅里" text="它可能被移出去了。报告还在的话，能直接看。"><Button kind="primary" onClick={() => go(P.gallery, true)}>去展厅</Button><Button onClick={() => go(P.report(r), true)}>看报告</Button></Blank></Body>
        </Page>
    )
    if (open) return <Work item={open} order={shown.some((x) => x.reportId === r) ? shown : sortForWall(items)} number={numbers.get(open.reportId) ?? 0} now={now} />
    return (
        <Page nav="me" title="展厅" detail>
            <Body>
                <GalleryInkDefs />
                <BarHead back={{ to: P.me, label: '我' }} title="展厅" stats={[{ icon: IconGallery, n: books ? items.length : counts.onShow, label: books ? '员工手册' : '在展' }]}>
                    {api && !isLoading && !error ? <><SearchBox value={text} onChange={setText} placeholder="找报告，或贴报告链接" />{views.length > 1 ? <Pick look="pill" label="看哪些" value={at} onPick={(v) => setView(v as View)} options={views.map(([value, label]) => ({ value, label, sub: value === 'recent' ? '还没挂上墙的报告' : `${counts[value]} 份` }))} /> : null}</> : null}
                </BarHead>
                {api && !isLoading && !error ? <div className="m-tabline"><Segments label="哪一类" value={kind} options={KINDS} onPick={(k) => { setKind(k); setView(null) }} /></div> : null}
                {!api ? <Empty title="登录后才能看展厅" /> : isLoading ? <Loading label="正在取展厅" /> : error ? <Fail what="展厅没取到" error={new Error(error)} onRetry={() => void client.invalidateQueries({ queryKey: queryKeys.gallery })} /> : (
                    <>
                        {at === 'recent' ? <Others query={settled} now={now} /> : (
                            <>
                                <Works list={shown} numbers={numbers} now={now} feature={kind === 'works' && at === 'onShow' && !word} />
                                {!shown.length && !settled ? <Empty title={kind === 'handbooks' ? '还没有员工手册' : '这里还没有报告'} /> : null}
                                {settled && kind === 'works' ? <Section title="不在墙上的报告"><Others query={settled} now={now} all /></Section> : null}
                            </>
                        )}
                    </>
                )}
            </Body>
        </Page>
    )
}

/** Reports not on the wall: hang one with one button. */
function Others(props: { query: string; now: number; all?: boolean }) {
    return <Shared><RecentWall api={useOptionalApi()} query={props.query} now={props.now} initialRange={props.all ? 'all' : undefined}
        rangeControl={(value, options, onPick, day) => <Pick look="pill" label="哪段时间" value={value} show={day ?? undefined} options={options} onPick={(v) => onPick(v as typeof options[number]['value'])} />} /></Shared>
}

function useActions() {
    const { put, remove } = useGalleryActions(useOptionalApi())
    const star = (x: GalleryItem) => put.mutate({ reportId: x.reportId, input: { starred: x.starredAt === null } }, { onError: (e) => toast(`收藏没改成：${why(e)}`) })
    const keep = (x: GalleryItem, period: GalleryPeriod) => put.mutate({ reportId: x.reportId, input: { expiresInDays: periodDays(period) } }, { onSuccess: () => toast('有效期改好了'), onError: (e) => toast(`有效期没改成：${why(e)}`) })
    return { star, keep, remove }
}

function Works(props: { list: GalleryItem[]; numbers: Map<string, number>; now: number; feature: boolean }) {
    const { numbers, now } = props, link = useWallLink(), go = useGo(), { star } = useActions()
    const first = props.feature && props.list.length >= 3 ? props.list[0] : null, rest = first ? props.list.slice(1) : props.list
    const card = (x: GalleryItem) => ({ item: x, number: numbers.get(x.reportId) ?? 1, now, ...link, onOpen: () => go(galleryWorkPath(x.reportId)), onToggleStar: () => star(x) })
    return (
        <Shared>
            {first ? <FeaturedWork {...card(first)} /> : null}
            {rest.length ? <PosterWall>{rest.map((x) => <GalleryCard key={x.reportId} {...card(x)} />)}</PosterWall> : null}
        </Shared>
    )
}

/** One work: its print, facts and the whole report. ← → walk the wall in its order, in the place of this one: 返回 leaves the works at once. */
function Work(props: { item: GalleryItem; order: GalleryItem[]; number: number; now: number }) {
    const { item, order, now } = props, { t } = useTranslation(), go = useGo(), back = useBack(P.gallery), link = useWallLink(), api = useOptionalApi()
    const ready = useKeepHandbook(api, item.reportId, !!item.handbook)
    const { star, keep, remove } = useActions(), { sessions } = useSessions(api)
    const [asking, setAsking] = useState(false)
    const at = order.findIndex((x) => x.reportId === item.reportId), from = sessions.find((s) => s.id === item.sessionId)
    const step = order.length > 1 ? (by: -1 | 1) => go(galleryWorkPath(order[(at + by + order.length) % order.length].reportId), true) : null
    const takeDown = async () => { try { await remove.mutateAsync(item.reportId); setAsking(false); toast('移出展厅了，报告还在'); back() } catch { /* the sheet shows it */ } }
    if (!ready) return <Page nav="me" title={item.title} detail><Body><BarHead back={{ to: P.gallery, label: '展厅' }} title="员工手册" /><Loading label="正在打开手册" /></Body></Page>
    return (
        <Page nav="me" title={item.title} detail fixed>
            <GalleryInkDefs />
            <GalleryWork item={item} number={props.number} total={order.length} now={now} {...link} sessionTitle={from ? getSessionTitle(from) : null}
                onBack={back} onStep={asking ? null : step} onToggleStar={() => star(item)} onSetPeriod={(p) => keep(item, p)} onRemove={takeDown} removing={remove.isPending}
                bar={<WorkBar back={<Back to={P.gallery} label="展厅" />}>{step ? <><IconButton label="上一件" onClick={() => step(-1)}><IconBack /></IconButton><span className="m-note m-num">第 {at + 1} 件，共 {order.length} 件</span><IconButton label="下一件" onClick={() => step(1)}><IconNext /></IconButton></> : null}</WorkBar>}
                periodControl={item.handbook ? <p className="m-note">分享链接{phaseText(item, phaseOf(item, now), now, t)}，你每次点开会重新算 3 天</p> : <Pick label="有效期" value="" show={`有效期：${phaseText(item, phaseOf(item, now), now, t)}`} onPick={(p) => keep(item, p as GalleryPeriod)} options={GALLERY_PERIODS.map((p) => ({ value: p, label: t(`gallery.period.${p}`), sub: periodDays(p) === null ? '直到移出展厅' : '从今天算起' }))} />}
                removeControl={<TextButton onClick={() => setAsking(true)}>移出展厅</TextButton>}
            />
            {asking ? (
                <Sheet title="移出展厅？" onClose={() => setAsking(false)} foot={<><Button kind="ghost" onClick={() => setAsking(false)}>留着</Button><Button kind="primary" busy={remove.isPending} onClick={() => void takeDown()}>移出</Button></>}>
                    <p>报告不会删。它的分享链接回到原来的有效期，过期后打不开。</p>
                    {remove.isError ? <Fail what="没移出去" error={remove.error} onRetry={() => void takeDown()} /> : null}
                </Sheet>
            ) : null}
        </Page>
    )
}
