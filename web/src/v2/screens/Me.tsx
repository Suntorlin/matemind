import { inTwo } from '@/i18n/runtime'
import type { ReactNode } from 'react'
import { useGallery } from '@/hooks/queries/useGallery'
import { countPhases } from '@/components/gallery/galleryModel'
import { WORKBENCH_LINKS } from '@/lib/workbench-links'
import { useHandover, useHome, useMe, useMemoryStages, useOverview, useRuntime, useSchedules } from '../api/hooks'
import { isSystemIssue } from '../api/model'
import { Avatar, BarHead, Body, Doors, Fail, IconAsk, IconBench, IconChart, IconDone, IconGallery, IconGear, IconLeft, IconMemory, IconNight, IconNote, IconOut, IconPause, IconRepeat, IconRun, IconStuck, P, Page, Row, Section, useOptionalApi, type StatOf } from '../kit'
import { totals } from './Overview'
import { scheduleStats } from './Schedules'

/** 我: who, how it stands, and every place below it with its counts, in one look. A count that was not read is left out. */
export function MePage() {
    const me = useMe(), board = useOverview(), t = board.data && totals(board.data)
    return (
        <Page nav="me" title="我">
            <Body>
                <BarHead lead={<Avatar id={null} />} title={me.data?.name ?? '我'} stats={t ? [
                    { icon: IconAsk, n: t.asks, label: '要你定', tone: 'wait' }, { icon: IconRun, n: t.running, label: '在做' }, { icon: IconPause, n: t.held, label: inTwo('暂停', 'Paused') }, { icon: IconNote, n: t.noted, label: '先记下' }, { icon: IconStuck, n: t.stuck, label: '卡住', tone: 'wait' },
                ] : undefined} />
                {me.isError && !me.data ? <Fail what="名字和数没取到" error={me.error} onRetry={() => { void me.refetch(); void board.refetch() }} /> : null}
                <Places delivered={t?.delivered ?? 0} />
                {WORKBENCH_LINKS.length ? <Section title="我的工作台"><Doors label="我的工作台">{WORKBENCH_LINKS.map((w) => <Row key={w.key} lead={<IconBench />} title={w.name} note={w.about} end={w.url.startsWith('/') ? undefined : <IconOut width={16} height={16} />} to={w.url} />)}</Doors></Section> : null}
            </Body>
        </Page>
    )
}

function Places(props: { delivered: number }) {
    const night = useHandover().data, memory = useMemoryStages().data, plans = useSchedules().data, run = useRuntime().data, home = useHome().data
    const wall = useGallery(useOptionalApi()), shown = countPhases(wall.items, Date.now()).onShow, signIn = (run?.accounts ?? []).filter((a) => a.state === 'auth_failed').length
    // One number that is what the place holds needs no second picture next to the place's own.
    const places: [icon: ReactNode, title: string, to: string, counts: StatOf[] | string][] = [
        [<IconChart />, '任务总览', P.overview, [{ icon: IconDone, n: props.delivered, label: '近 7 天交付' }]],
        [<IconMemory />, '记忆', P.memory, memory ? memory.active.toLocaleString() : ''],
        [<IconNight />, '交班', P.handover, night ? [{ icon: IconDone, n: night.done, label: '昨晚做完' }] : []],
        [<IconRepeat />, '定时', P.schedules, plans ? scheduleStats(plans.schedules) : []],
        [<IconRun />, '运行情况', P.runtime, [{ icon: IconStuck, n: signIn, label: '账号要重新登录', tone: 'wait' }, { icon: IconLeft, n: (home?.inbox ?? []).filter(isSystemIssue).length, label: '遗留问题' }]],
        [<IconGallery />, '展厅', P.gallery, String(shown || '')],
        [<IconGear />, '设置', P.settings, ''],
    ]
    return <Doors label="我的">{places.map(([icon, title, to, n]) => <Row key={title} lead={icon} title={title} to={to} {...(typeof n === 'string' ? { end: n } : { stats: n })} />)}</Doors>
}
