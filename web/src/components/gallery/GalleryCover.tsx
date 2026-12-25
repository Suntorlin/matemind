import { useMemo, useState, type ReactNode } from 'react'
import { FitText } from '@/components/ui/FitText'
import { cn } from '@/lib/utils'
import { hashSeed, seededRandom } from './galleryModel'

/**
 * Covers are risograph prints: two inks on paper, overprinted (multiply) so they make a third colour where they
 * cross, with a little grain, rough edges and a slightly missed registration. The pairs below are ones a riso
 * shop would print together.
 */
const INK_PAIRS: ReadonlyArray<readonly [string, string]> = [
    ['--riso-pink', '--riso-blue'],
    ['--riso-yellow', '--riso-teal'],
    ['--riso-orange', '--riso-federal'],
    ['--riso-pink', '--riso-yellow'],
    ['--riso-blue', '--riso-orange'],
    ['--riso-mint', '--riso-red'],
    ['--riso-sunflower', '--riso-purple'],
    ['--riso-green', '--riso-pink'],
    ['--riso-yellow', '--riso-blue'],
    ['--riso-red', '--riso-teal']
]

/** Inks dark enough to print a screenshot in: a light ink would wash it out. */
const DARK_INKS = ['--riso-blue', '--riso-federal', '--riso-teal', '--riso-purple', '--riso-green', '--riso-pink'] as const

const GRAIN = 'url(#gallery-riso-grain)'
const HALFTONE = 'url(#gallery-riso-halftone)'

/** The shared print effects. Rendered once per page; every cover refers to them by id. */
export function GalleryInkDefs() {
    return (
        <svg width="0" height="0" className="absolute" aria-hidden="true" focusable="false">
            <defs>
                <filter id="gallery-riso-grain" x="-4%" y="-4%" width="108%" height="108%">
                    <feTurbulence type="fractalNoise" baseFrequency="1.3" numOctaves="2" seed="7" result="noise" />
                    <feDisplacementMap in="SourceGraphic" in2="noise" scale="0.9" xChannelSelector="R" yChannelSelector="G" result="rough" />
                    {/* Ink misses the paper where the noise is high: small white specks, like a real drum. */}
                    <feColorMatrix in="noise" type="matrix" values="0 0 0 0 0  0 0 0 0 0  0 0 0 0 0  -4.5 0 0 0 3.9" result="speckle" />
                    <feComposite in="rough" in2="speckle" operator="in" />
                </filter>
                <pattern id="gallery-riso-dots" width="2.4" height="2.4" patternUnits="userSpaceOnUse" patternTransform="rotate(22)">
                    <circle cx="1.2" cy="1.2" r="0.72" fill="white" />
                </pattern>
                <mask id="gallery-riso-halftone" maskUnits="userSpaceOnUse" x="-100" y="-100" width="400" height="400">
                    <rect x="-100" y="-100" width="400" height="400" fill="url(#gallery-riso-dots)" />
                </mask>
            </defs>
        </svg>
    )
}

type Canvas = { W: number; H: number }
type Inks = { a: string; b: string; k: string }
type Composition = (rnd: () => number, canvas: Canvas, inks: Inks) => { a: ReactNode; b: ReactNode; k?: ReactNode }

/** A smooth closed shape through points around a centre: Matisse's cut paper. */
function blob(rnd: () => number, cx: number, cy: number, rx: number, ry: number, points = 7, wobble = 0.32): string {
    const pts = Array.from({ length: points }, (_, i) => {
        const angle = (i / points) * Math.PI * 2 + rnd() * 0.4
        const r = 1 - wobble / 2 + rnd() * wobble
        return [cx + Math.cos(angle) * rx * r, cy + Math.sin(angle) * ry * r] as const
    })
    const at = (i: number) => pts[(i + points) % points] as readonly [number, number]
    let d = `M ${at(0)[0].toFixed(2)} ${at(0)[1].toFixed(2)}`
    for (let i = 0; i < points; i += 1) {
        const [x0, y0] = at(i - 1)
        const [x1, y1] = at(i)
        const [x2, y2] = at(i + 1)
        const [x3, y3] = at(i + 2)
        const c1 = [x1 + (x2 - x0) / 6, y1 + (y2 - y0) / 6]
        const c2 = [x2 - (x3 - x1) / 6, y2 - (y3 - y1) / 6]
        d += ` C ${c1[0]!.toFixed(2)} ${c1[1]!.toFixed(2)} ${c2[0]!.toFixed(2)} ${c2[1]!.toFixed(2)} ${x2.toFixed(2)} ${y2.toFixed(2)}`
    }
    return `${d} Z`
}

/** A low sun over a striped sea; the sun's glow is a halftone. */
const sunSea: Composition = (rnd, { W, H }, { a, b, k }) => {
    const cx = W * (0.32 + rnd() * 0.36)
    const cy = H * (0.3 + rnd() * 0.08)
    const r = W * (0.22 + rnd() * 0.06)
    const top = H * 0.48
    const rows = 6
    const step = (H * 0.92 - top) / rows
    return {
        a: (
            <>
                <circle cx={cx} cy={cy} r={r * 1.55} fill={a} mask={HALFTONE} />
                <circle cx={cx} cy={cy} r={r} fill={a} />
            </>
        ),
        b: Array.from({ length: rows }, (_, i) => (
            <rect key={i} x={W * 0.04 + (i % 2) * W * 0.06 * rnd()} y={top + i * step} width={W * (0.92 - (i % 2) * 0.12 * rnd())} height={step * (0.42 + rnd() * 0.25)} fill={b} />
        )),
        k: <rect x={W * 0.04} y={top - 0.5} width={W * 0.92} height={0.6} fill={k} />
    }
}

/** Two discs that cross: where they overlap the inks make a third colour. */
const venn: Composition = (rnd, { W, H }, { a, b, k }) => {
    const r = W * (0.27 + rnd() * 0.05)
    const cy = H * (0.4 + rnd() * 0.1)
    const gap = r * (0.7 + rnd() * 0.35)
    const vertical = rnd() > 0.6
    const [ax, ay, bx, by] = vertical
        ? [W / 2, cy - gap / 2, W / 2, cy + gap / 2]
        : [W / 2 - gap / 2, cy, W / 2 + gap / 2, cy + r * 0.2]
    return {
        a: (
            <>
                <circle cx={ax} cy={ay} r={r} fill={a} />
                <rect x={W * 0.06} y={H * 0.82} width={W * 0.88} height={H * 0.1} fill={a} mask={HALFTONE} />
            </>
        ),
        b: <circle cx={bx} cy={by} r={r * (0.85 + rnd() * 0.2)} fill={b} />,
        k: <circle cx={W * (0.12 + rnd() * 0.76)} cy={H * (0.08 + rnd() * 0.08)} r={W * 0.035} fill={k} />
    }
}

/** Cut paper: two large leaves and a few small pieces, scattered like Matisse's late work. */
const cutouts: Composition = (rnd, { W, H }, { a, b, k }) => {
    const big = Array.from({ length: 2 }, (_, i) => blob(rnd, W * (0.3 + i * 0.4 + (rnd() - 0.5) * 0.1), H * (0.32 + i * 0.3), W * 0.24, H * 0.2, 8, 0.55))
    const small = Array.from({ length: 4 }, () => blob(rnd, W * (0.1 + rnd() * 0.8), H * (0.1 + rnd() * 0.8), W * 0.07, W * 0.07, 6, 0.6))
    const leaf = blob(rnd, W * (0.45 + rnd() * 0.15), H * 0.55, W * 0.11, H * 0.36, 9, 0.7)
    return {
        a: big.map((d, i) => <path key={i} d={d} fill={a} />),
        b: (
            <>
                <path d={leaf} fill={b} />
                {small.map((d, i) => <path key={i} d={d} fill={b} />)}
            </>
        ),
        k: small.slice(0, 1).map((d, i) => <path key={i} d={d} fill={k} transform={`translate(${W * 0.12} ${-H * 0.06}) scale(0.6)`} />)
    }
}

/** Arches stacked from the bottom edge, inks taking turns, under a small black sun. */
const arches: Composition = (rnd, { W, H }, { a, b, k }) => {
    const cx = W * (0.4 + rnd() * 0.2)
    const base = H * 0.94
    const count = 5
    const r0 = W * 0.46
    const step = r0 / (count + 0.6)
    return {
        a: (
            <>
                <rect x={W * 0.04} y={H * 0.04} width={W * 0.92} height={H * 0.34} fill={a} mask={HALFTONE} />
                {Array.from({ length: count }, (_, i) => i).filter((i) => i % 2 === 0).map((i) => {
                    const r = r0 - i * step
                    return <path key={i} d={`M ${cx - r} ${base} A ${r} ${r} 0 0 1 ${cx + r} ${base} Z`} fill={a} />
                })}
            </>
        ),
        b: Array.from({ length: count }, (_, i) => i).filter((i) => i % 2 === 1).map((i) => {
            const r = r0 - i * step
            return <path key={i} d={`M ${cx - r} ${base} A ${r} ${r} 0 0 1 ${cx + r} ${base} Z`} fill={b} />
        }),
        k: <circle cx={W * (0.2 + rnd() * 0.6)} cy={H * (0.16 + rnd() * 0.08)} r={W * 0.07} fill={k} />
    }
}

/** A rhythm of bars, like a waveform or a skyline, crossed by one band in the other ink. */
const rhythm: Composition = (rnd, { W, H }, { a, b, k }) => {
    const count = 9
    const gap = W * 0.025
    const bw = (W * 0.92 - gap * (count - 1)) / count
    const floor = H * 0.9
    return {
        a: Array.from({ length: count }, (_, i) => {
            const h = H * (0.18 + rnd() * 0.6)
            return <rect key={i} x={W * 0.04 + i * (bw + gap)} y={floor - h} width={bw} height={h} fill={a} />
        }),
        b: (
            <>
                <rect x={W * 0.04} y={H * (0.4 + rnd() * 0.15)} width={W * 0.92} height={H * 0.13} fill={b} />
                <circle cx={W * (0.25 + rnd() * 0.5)} cy={H * 0.18} r={W * 0.13} fill={b} mask={HALFTONE} />
            </>
        ),
        k: <rect x={W * 0.04} y={floor} width={W * 0.92} height={0.7} fill={k} />
    }
}

/** A grid of quarter discs turned every way, two inks alternating. */
const quarters: Composition = (rnd, { W, H }, { a, b }) => {
    const cols = W > H * 1.2 ? 6 : 3
    const size = (W * 0.92) / cols
    const rows = Math.max(1, Math.floor((H * 0.92) / size))
    const top = (H - rows * size) / 2
    const cells: Array<{ node: ReactNode; ink: 'a' | 'b' }> = []
    for (let row = 0; row < rows; row += 1) {
        for (let col = 0; col < cols; col += 1) {
            const x = W * 0.04 + col * size
            const y = top + row * size
            const turn = Math.floor(rnd() * 4) * 90
            const ink = rnd() > 0.5 ? 'a' : 'b'
            const halftone = rnd() > 0.82
            cells.push({
                ink,
                node: (
                    <path
                        key={`${row}-${col}`}
                        d={`M ${x} ${y + size} A ${size} ${size} 0 0 1 ${x + size} ${y} L ${x + size} ${y + size} Z`}
                        transform={`rotate(${turn} ${x + size / 2} ${y + size / 2})`}
                        fill={ink === 'a' ? a : b}
                        mask={halftone ? HALFTONE : undefined}
                    />
                )
            })
        }
    }
    return { a: cells.filter((c) => c.ink === 'a').map((c) => c.node), b: cells.filter((c) => c.ink === 'b').map((c) => c.node) }
}

const COMPOSITIONS: readonly Composition[] = [sunSea, venn, cutouts, arches, rhythm, quarters]

/**
 * A report's print: drawn from its id, so each report keeps the same picture. The key number is printed over it in
 * black ink. `wide` is the 16:9 featured print. With an image, the image sits in the mat like a photograph.
 */
export function GalleryCover(props: {
    seed: string
    keyStat?: { value: string; label: string } | null
    imageUrl?: string | null
    wide?: boolean
    /** Paper margin around the art; off for tiny thumbnails. */
    mat?: boolean
    /** How large the key number prints: small on wall tiles, large on a work's page. */
    numberSize?: 'sm' | 'lg'
    className?: string
}) {
    // A picture that cannot be read gives way to the drawn print, never to a broken image.
    const [lost, setLost] = useState<string | null>(null)
    const imageUrl = props.imageUrl && props.imageUrl !== lost ? props.imageUrl : null
    const W = props.wide ? 178 : 100
    const H = 100 * (props.wide ? 1 : 1.25)
    const withNumber = Boolean(props.keyStat) && !imageUrl && !props.wide
    const art = useMemo(() => {
        const hash = hashSeed(props.seed)
        const rnd = seededRandom(hash)
        const pair = INK_PAIRS[hash % INK_PAIRS.length] as readonly [string, string]
        const inks: Inks = { a: `var(${pair[0]})`, b: `var(${pair[1]})`, k: 'var(--riso-black)' }
        // Its own hash: the ink pair and the picture do not move together.
        const compose = COMPOSITIONS[hashSeed(`${props.seed}:form`) % COMPOSITIONS.length] as Composition
        // The second drum never lands exactly on the first.
        const shift = { x: (rnd() - 0.5) * 1.4, y: (rnd() - 0.5) * 1.4 }
        // With a key number the picture keeps to the top and the number gets clear paper below it.
        const artH = withNumber ? H * 0.64 : H
        return { layers: compose(rnd, { W, H: artH }, inks), shift, photoInk: `var(${DARK_INKS[hash % DARK_INKS.length]})` }
    }, [props.seed, W, H, withNumber])
    const mat = props.mat ?? true

    return (
        <div className={cn('gallery-grain relative overflow-hidden bg-[var(--gallery-paper)]', mat && 'p-[6%]', props.className)}>
            <div className="relative h-full w-full overflow-hidden">
                {imageUrl ? (
                    // A screenshot is printed in one ink: grey first, then the ink lightens its darks.
                    <>
                        <img src={imageUrl} alt="" onError={() => setLost(imageUrl)} loading="lazy" className="gallery-cover-img h-full w-full object-cover object-top grayscale contrast-150 brightness-90" />
                        <div className="gallery-ink-screen absolute inset-0" style={{ background: art.photoInk }} />
                    </>
                ) : (
                    <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio={withNumber ? 'xMidYMin slice' : 'xMidYMid slice'} className="gallery-cover-art absolute inset-0 h-full w-full" aria-hidden="true">
                        <g className="gallery-ink" filter={GRAIN}>{art.layers.a}</g>
                        <g className="gallery-ink" filter={GRAIN} transform={`translate(${art.shift.x} ${art.shift.y})`}>{art.layers.b}</g>
                        {art.layers.k ? <g className="gallery-ink" filter={GRAIN}>{art.layers.k}</g> : null}
                    </svg>
                )}
                {withNumber && props.keyStat ? (
                    <div className="gallery-ink absolute inset-x-0 bottom-0 px-[6%] pb-[5%] text-left text-[var(--riso-black)]">
                        <div className={cn(
                            'gallery-serif leading-none',
                            props.numberSize === 'lg'
                                ? 'text-title md:text-display'
                                // A long value (an order id, a range) prints smaller so it stays on one line.
                                : props.keyStat.value.length > 7 ? 'text-body' : 'text-headline xl:text-title'
                        )}>{props.keyStat.value}</div>
                        {props.keyStat.label ? (
                            <FitText kind="preview" lines={1} text={props.keyStat.label} className="mt-1 text-caption" />
                        ) : null}
                    </div>
                ) : null}
            </div>
        </div>
    )
}
