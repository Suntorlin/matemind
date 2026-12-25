import { useEffect, useId, useMemo, useState, useSyncExternalStore, type CSSProperties, type ReactNode } from 'react'
import { useTranslation } from '@/lib/use-translation'
import { CloseIcon } from '@/components/mobile/icons'
import { backside, CLOCK, FILM, hhmm, type Alert, type PinKind } from './backside'
import type { Journal } from './journal'
import type { Mood } from './wellbeing'

/**
 * 小哈的背面（设计稿 v4）：状态灯、坐姿时钟、心情表情条、今天的事，四块，不加标题和说明。
 * 固定深色，系统浅色主题下也一样。打开时播一次约 4 秒的开场动效，之后只留状态灯呼吸和最新表情眨眼。
 * 数据 → 画面的映射在 backside.ts（纯函数）；这里只画。几何参数照抄设计稿 index.html。
 */

const BG = '#070C0D', INK = '#E6F0EE', I2 = '#8A9C99', I3 = '#46534F', T2 = '#6E7D7A'
const CY = '#62E6D3', AM = '#F4B03E', OFF = 'rgba(230,240,238,.07)', PAST = 'rgba(230,240,238,.16)'
const INTRO_MS = 4200

const css = `
.xb { color:${INK}; font-family:-apple-system,"SF Pro Display","PingFang SC",system-ui,sans-serif; -webkit-font-smoothing:antialiased; color-scheme:dark; }
.xb svg { display:block; overflow:visible; }
.xb-light i { width:10px; height:10px; border-radius:50%; }
.xb-breathe { animation:xb-breathe 2.4s ease-in-out infinite; }
@keyframes xb-breathe { 0%,100% { opacity:.35; transform:scale(.85) } 50% { opacity:1; transform:scale(1.15) } }
.xb .pop, .xb .drop, .xb .fade { opacity:var(--o,1); }
.xb .pop { transform-box:fill-box; transform-origin:center; }
.xb-intro .pop { opacity:0; animation:xb-pop .5s cubic-bezier(.2,1.4,.4,1) forwards; animation-delay:var(--d); }
@keyframes xb-pop { from { opacity:0; transform:scale(.2) } to { opacity:var(--o,1); transform:scale(1) } }
.xb-intro .drop { opacity:0; transform-box:fill-box; animation:xb-drop .45s cubic-bezier(.2,1.3,.4,1) forwards; animation-delay:var(--d); }
@keyframes xb-drop { from { opacity:0; transform:translateY(-14px) } to { opacity:1; transform:none } }
.xb-intro .fade { opacity:0; animation:xb-fade .5s forwards; animation-delay:var(--d); }
@keyframes xb-fade { from { opacity:0 } to { opacity:var(--o,1) } }
.xb .scan { display:none; }
.xb-intro .scan { display:inline; opacity:0; animation:xb-scan 1.6s .9s cubic-bezier(.4,0,.2,1) forwards; }
@keyframes xb-scan { 0% { opacity:.9; transform:translateX(0) } 90% { opacity:.9 } 100% { opacity:0; transform:translateX(342px) } }
.xb .blink { transform-box:fill-box; transform-origin:center; animation:xb-blink 3.2s 2.6s infinite; }
@keyframes xb-blink { 0%,92%,100% { transform:scaleY(1) } 95% { transform:scaleY(.15) } }
.xb-log { display:grid; gap:16px; }
.xb-ev { display:grid; grid-template-columns:22px 40px 1fr; gap:10px; align-items:center; font-size:14px; line-height:1.4; }
.xb-ev .t { color:${T2}; font-size:12px; font-variant-numeric:tabular-nums; }
.xb-ev svg { width:18px; height:18px; }
.xb-clear { display:flex; align-items:center; height:44px; margin-top:32px; font-size:14px; color:${T2}; }
.xb-tip { position:absolute; right:0; top:44px; z-index:2; max-width:280px; padding:8px 12px; border-radius:12px; font-size:13px; line-height:1.4;
  background:#0F1719; box-shadow:inset 0 0 0 1px rgba(230,240,238,.09); }
@media (prefers-reduced-motion: reduce) {
  .xb *, .xb-intro * { animation:none !important; }
  .xb-intro .pop, .xb-intro .drop, .xb-intro .fade { opacity:var(--o,1) !important; }
  .xb-intro .scan { display:none; }
}
`

type Anim = 'pop' | 'drop' | 'fade'
const anim = (d: number, o?: number): CSSProperties => ({ ['--d' as string]: d.toFixed(3) + 's', ...(o !== undefined && { ['--o' as string]: String(o) }) })

/* 5×7 dot numerals; the design draws 0, 1, 3 and h, the rest follow the same grid. */
const DIGITS: Record<string, string[]> = {
    0: ['01110', '10001', '10011', '10101', '11001', '10001', '01110'],
    1: ['00100', '01100', '00100', '00100', '00100', '00100', '01110'],
    2: ['01110', '10001', '00001', '00010', '00100', '01000', '11111'],
    3: ['11110', '00001', '00001', '01110', '00001', '00001', '11110'],
    4: ['00010', '00110', '01010', '10010', '11111', '00010', '00010'],
    5: ['11111', '10000', '11110', '00001', '00001', '10001', '01110'],
    6: ['00110', '01000', '10000', '11110', '10001', '10001', '01110'],
    7: ['11111', '00001', '00010', '00100', '01000', '01000', '01000'],
    8: ['01110', '10001', '10001', '01110', '10001', '10001', '01110'],
    9: ['01110', '10001', '10001', '01111', '00001', '00010', '01100'],
    h: ['10000', '10000', '10110', '11001', '10001', '10001', '10001']
}

/* 小哈's pixel faces, 7 × 5. */
const FACE: Record<Mood, string[]> = {
    calm: ['.......', '.#...#.', '.......', '..###..', '.......'],
    happy: ['.#...#.', '#.#.#.#', '.......', '#.....#', '.#####.'],
    tense: ['#.....#', '.#...#.', '.......', '.#.#.#.', '#.#.#.#'],
    tired: ['.......', '.......', '##...##', '.......', '..###..'],
    away: ['.......', '.......', '.......', '.......', '.......']
}

/* Event pins: speech bubble = asked the brain, bell = reminder, exclamation = not answered. */
const ICON: Record<PinKind, string[]> = {
    ask: ['.#######.', '#.......#', '#.#.#.#.#', '#.......#', '.######..', '.#.......'],
    rem: ['...#...', '..###..', '.#####.', '.#####.', '#######', '.......', '...#...'],
    fail: ['.#####.', '#..#..#', '#..#..#', '#.....#', '#..#..#', '.#####.']
}
const ICON_COLOR: Record<PinKind, string> = { ask: CY, rem: I2, fail: AM }

function Icon({ kind, x, y, pp, className, style }: { kind: PinKind; x: number; y: number; pp: number; className?: string; style?: CSSProperties }) {
    return (
        <g className={className} style={style}>
            {ICON[kind].flatMap((row, ry) => [...row].map((v, rx) => v === '#'
                ? <circle key={rx + '.' + ry} cx={x + rx * pp} cy={y + ry * pp} r={pp * 0.42} fill={ICON_COLOR[kind]} /> : null))}
        </g>
    )
}

function Glow({ id, sd }: { id: string; sd: number }) {
    return (
        <defs>
            <filter id={id} x="-50%" y="-50%" width="200%" height="200%">
                <feGaussianBlur stdDeviation={sd} result="b" />
                <feMerge><feMergeNode in="b" /><feMergeNode in="SourceGraphic" /></feMerge>
            </filter>
        </defs>
    )
}

/** Sitting clock: 96 dots for 08:00–20:00, 08:00 at 12 o'clock; seated time lit, the longest sitting amber with a glow. */
function Clock({ model, glow, label }: { model: ReturnType<typeof backside>['clock']; glow: string; label: string }) {
    const cx = 171, cy = 150, R = 132
    const angle = (i: number) => (-90 + 360 * i / CLOCK.dots) * Math.PI / 180
    const lit = model.dots.filter(d => d === 'sit' || d === 'longest').length
    const stepDelay = Math.min(0.018, 1.2 / Math.max(1, lit))
    let k = 0
    const dots = model.dots.map((d, i) => {
        const a = angle(i), x = cx + R * Math.cos(a), y = cy + R * Math.sin(a)
        if (d === 'sit' || d === 'longest') {
            const long = d === 'longest'
            return <circle key={i} className="pop" style={anim(0.15 + k++ * stepDelay, long ? 1 : 0.75)} cx={x} cy={y} r={3.2}
                fill={long ? AM : CY} filter={long ? `url(#${glow})` : undefined} />
        }
        return <circle key={i} cx={x} cy={y} r={2} fill={d === 'past' ? PAST : OFF} />
    })
    // Dot numerals in the middle; the unit h in dim grey.
    const p = 6.6, r = 2.5
    const chars = [...model.label]
    const total = chars.length * 5 * p + (chars.length - 1) * p
    let x0 = cx - total / 2, n = 0
    const numerals: ReactNode[] = []
    chars.forEach((c, ci) => {
        const unit = c === 'h'
        DIGITS[c].forEach((row, ry) => [...row].forEach((v, rx) => {
            const on = v === '1'
            numerals.push(<circle key={`${ci}.${rx}.${ry}`} cx={x0 + rx * p + p / 2} cy={cy - 22 + ry * p} r={unit ? r * 0.8 : r}
                fill={on ? (unit ? I2 : CY) : OFF} filter={on && !unit ? `url(#${glow})` : undefined}
                className={on ? 'pop' : undefined} style={on ? anim(1.5 + n++ * 0.008) : undefined} />)
        }))
        x0 += 6 * p
    })
    const now = model.now !== undefined ? angle(model.now * CLOCK.dots) : undefined
    return (
        <svg viewBox="0 0 342 300" className="w-full" role="img" aria-label={label}>
            <Glow id={glow} sd={2.6} />
            {dots}
            {now !== undefined ? (
                <g className="fade" style={anim(1.3)}>
                    <line x1={cx + (R - 14) * Math.cos(now)} y1={cy + (R - 14) * Math.sin(now)} x2={cx + (R + 12) * Math.cos(now)} y2={cy + (R + 12) * Math.sin(now)}
                        stroke={INK} strokeWidth={1.5} strokeLinecap="round" />
                </g>
            ) : null}
            {Array.from({ length: 12 }, (_, h) => {
                const a = (-90 + 30 * h) * Math.PI / 180
                return <circle key={'h' + h} cx={cx + (R - 18) * Math.cos(a)} cy={cy + (R - 18) * Math.sin(a)} r={h % 3 ? 0.8 : 1.4} fill={I3} />
            })}
            {numerals}
        </svg>
    )
}

/** Mood film: one pixel face per 20 minutes, event pins above, hour dots and the mood share bar below. */
function Film({ model, share, glow, label }: { model: ReturnType<typeof backside>['film']; share: ReturnType<typeof backside>['share']; glow: string; label: string }) {
    const pw = 342 / FILM.slots, p = 3.6, y0 = 56
    const tot = share.reduce((s, m) => s + m.minutes, 0)
    let sx = 0
    return (
        <svg viewBox="0 0 342 150" className="w-full" role="img" aria-label={label}>
            <Glow id={glow} sd={1.6} />
            {model.pins.map((pin, i) => {
                const x = pin.x * 342
                return (
                    <g key={pin.t + pin.kind}>
                        <Icon kind={pin.kind} x={x - 9} y={4} pp={2.2} className="drop" style={anim(2.2 + i * 0.12)} />
                        <line className="fade" style={anim(2.3 + i * 0.12)} x1={x} x2={x} y1={20} y2={40} stroke={ICON_COLOR[pin.kind]} strokeWidth={1} />
                    </g>
                )
            })}
            {model.moods.map((md, s) => {
                const warn = md === 'tense' || md === 'tired', away = md === 'away'
                const col = away ? OFF : warn ? AM : CY
                const x0 = s * pw + (pw - 6 * p) / 2
                const blink = s === model.nowSlot ? 'blink' : undefined
                return (
                    <g key={s} className="pop" style={anim(1.0 + s * 0.07, md === 'calm' ? 0.6 : 1)} data-mood={md}>
                        <rect x={s * pw + 1.5} y={y0 - 7} width={pw - 3} height={5 * p + 14} rx={5}
                            fill={away ? 'transparent' : 'rgba(98,230,211,.04)'}
                            stroke={away ? 'rgba(230,240,238,.06)' : warn ? 'rgba(244,176,62,.35)' : 'rgba(98,230,211,.16)'} />
                        {FACE[md].flatMap((row, ry) => [...row].map((v, rx) => (
                            <circle key={rx + '.' + ry} className={blink} cx={x0 + rx * p} cy={y0 + ry * p} r={v === '#' ? 1.6 : 0.6}
                                fill={v === '#' ? col : 'rgba(98,230,211,.08)'} filter={v === '#' && warn ? `url(#${glow})` : undefined} />
                        )))}
                    </g>
                )
            })}
            <rect className="scan" x={0} y={46} width={2} height={5 * p + 18} fill={CY} filter={`url(#${glow})`} />
            {model.hours.map(h => <circle key={h} cx={h * 342} cy={116} r={1.4} fill={I3} />)}
            {share.map((m, i) => {
                const w = Math.max(1, (m.minutes / tot) * 342 - 3)
                const warn = m.mood === 'tense' || m.mood === 'tired'
                const bar = <rect key={m.mood} className="fade" style={anim(2.0 + i * 0.1, m.mood === 'calm' ? 0.45 : 1)}
                    x={sx} y={132} width={w} height={6} rx={3} fill={warn ? AM : CY} />
                sx += w + 3
                return bar
            })}
        </svg>
    )
}

export function StatusView({ log, live, back, close }: {
    log: Journal
    /** Only inside a running call; the orb's panel has none. */
    live?: { calling: boolean; reconnecting: boolean; watching: boolean; brainRoom: boolean }
    /** In the voice room: the back arrow to the front of 小哈. */
    back?: () => void
    /** In the orb's sheet or popover: a close button in the same place. Without back or close, the panel's own bar has them. */
    close?: () => void
}) {
    const { t } = useTranslation()
    const version = useSyncExternalStore(log.subscribe, log.snapshot)
    const ids = useId().replace(/:/g, '')
    const [intro, setIntro] = useState(() => !globalThis.matchMedia?.('(prefers-reduced-motion: reduce)').matches)
    const [open, setOpen] = useState(false)
    const [minute, setMinute] = useState(() => Math.floor(Date.now() / 60_000))
    // 开着时每分钟从 Hub 读一次，别的设备记的最多晚一分钟出现。
    useEffect(() => log.follow(), [log])
    useEffect(() => {
        const done = setTimeout(() => setIntro(false), INTRO_MS)
        const tick = setInterval(() => setMinute(Math.floor(Date.now() / 60_000)), 15_000)
        return () => { clearTimeout(done); clearInterval(tick) }
    }, [])
    const model = useMemo(() => backside(log.all(), Date.now(), live),
        // eslint-disable-next-line react-hooks/exhaustive-deps
        [version, minute, live?.calling, live?.reconnecting, live?.brainRoom])

    const dur = (m: number) => m < 60 ? t('companion.stats.m', { m: String(m) })
        : m % 60 ? t('companion.stats.hm', { h: String(Math.floor(m / 60)), m: String(m % 60) }) : t('companion.stats.h', { h: String(m / 60) })
    const alertText = (a: Alert) => {
        switch (a.kind) {
            case 'room': return t('companion.stats.alert.room')
            case 'line': return t('companion.stats.alert.line')
            case 'fault': return t('companion.stats.alert.fault', { n: String(a.count), issue: t('companion.' + a.issue) })
            case 'slow': return t('companion.stats.alert.slow', { v: (a.p50 / 1000).toFixed(1) + 's' })
            case 'brain': return a.n === 1
                ? t('companion.stats.alert.brainOne', { t: hhmm(a.t), status: t('companion.stats.status.' + a.status) })
                : t('companion.stats.alert.brainMany', { n: String(a.n), t: hhmm(a.t) })
        }
    }
    const warn = model.alerts.length > 0
    const lightLabel = warn ? t('companion.stats.issues', { n: String(model.alerts.length) }) : t('companion.stats.allGood')

    return (
        <div className={'xb relative' + (intro ? ' xb-intro' : '')}>
            <style>{css}</style>
            <div className="relative flex h-11 items-center justify-between">
                {close ? (
                    <button type="button" onClick={close} aria-label={t('button.close')} data-orb-close
                        className="-ml-3 flex h-11 w-11 items-center justify-center" style={{ color: I2 }}><CloseIcon className="h-4 w-4" /></button>
                ) : back ? (
                    <button type="button" onClick={back} aria-label={t('companion.stats.back')}
                        className="-ml-3 flex h-11 w-11 items-center justify-center text-[15px]" style={{ color: I2 }}>‹</button>
                ) : <span className="h-11 w-11" aria-hidden />}
                <button type="button" className="xb-light -mr-3 grid h-11 w-11 place-items-center" aria-label={lightLabel} aria-expanded={open}
                    data-state={warn ? 'warn' : 'ok'} onClick={() => setOpen(v => !v)}>
                    <i className={warn ? 'xb-breathe' : undefined} style={{ background: warn ? AM : CY, boxShadow: `0 0 12px ${warn ? AM : CY}` }} />
                </button>
                {open ? (
                    <div className="xb-tip" role="status">
                        {warn ? model.alerts.map((a, i) => <p key={i} style={{ color: AM }}>{alertText(a)}</p>) : <p style={{ color: I2 }}>{t('companion.stats.allGood')}</p>}
                    </div>
                ) : null}
            </div>

            <Clock model={model.clock} glow={ids + 'g1'}
                label={t('companion.stats.clockLabel', { v: dur(model.clock.seatedMin), l: dur(model.clock.longestMin) })} />

            <div className="h-9" />
            <Film model={model.film} share={model.share} glow={ids + 'g2'} label={t('companion.stats.film')} />

            <div className="h-9" />
            <div className="xb-log">
                {model.events.map((e, i) => {
                    const text = e.kind === 'rem' ? t('companion.stats.why.' + e.why) : e.q
                    return (
                        <div key={e.t + e.kind} className="xb-ev fade" style={{ ...anim(2.6 + Math.min(i, 8) * 0.1), color: e.kind === 'fail' ? AM : undefined }} data-kind={e.kind}>
                            <svg viewBox="-1 -1 20 16" aria-hidden><Icon kind={e.kind} x={0} y={0} pp={2} /></svg>
                            <span className="t">{hhmm(e.t)}</span>
                            <span className="min-w-0 break-words">{text}</span>
                        </div>
                    )
                })}
            </div>

            {/* The privacy switch for the mood records: same confirm as before. */}
            <button type="button" className="xb-clear fade" style={anim(2.6 + Math.min(model.events.length, 9) * 0.1)} onClick={() => { if (confirm(t('companion.stats.clearConfirm'))) log.clear() }}>
                {t('companion.stats.clear')}
            </button>
        </div>
    )
}

export const BACKSIDE_BG = BG
export const BACKSIDE_ACCENT = CY
