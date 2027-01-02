import { inEnglish } from '@/i18n/runtime'

/**
 * The pictures in the reports of the demo desk, drawn here so that they show what the report says about them:
 * poster A has ten words, B one person and five words, C four books. Shapes only, no photo and no brand.
 */
const svg = (w: number, h: number, body: string) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${w} ${h}" width="${w}" height="${h}" font-family="'PingFang SC','Noto Sans SC',system-ui,sans-serif">${body}</svg>`
/** Words as big as their line allows: `per` = the size of a letter compared with the space it takes. */
const words = (lines: string[], x: number, y: number, width: number, max: number, fill: string, gap = 1.2) => {
    const long = Math.max(...lines.map((l) => [...l].reduce((n, c) => n + (c.charCodeAt(0) > 255 ? 1 : 0.56), 0)))
    const size = Math.min(max, Math.floor(width / long))
    return lines.map((l, i) => `<text x="${x}" y="${y + size + i * size * gap}" font-size="${size}" font-weight="700" fill="${fill}">${l}</text>`).join('')
}
const book = (x: number, y: number, s: number, cover: string, page = '#fff8ea') => `<g transform="translate(${x} ${y}) scale(${s})"><path d="M0 8C22-4 44-4 60 8V84C44 72 22 72 0 84Z" fill="${page}"/><path d="M120 8C98-4 76-4 60 8V84C76 72 98 72 120 84Z" fill="${page}"/><path d="M-6 14V94C20 82 44 82 60 94C76 82 100 82 126 94V14" fill="none" stroke="${cover}" stroke-width="9" stroke-linejoin="round"/><path d="M60 8V86" stroke="${cover}" stroke-width="3" opacity=".5"/></g>`
const snow = (n: number, w: number, h: number) => Array.from({ length: n }, (_, i) => `<circle cx="${(i * 197 + 41) % w}" cy="${(i * 131 + 67) % h}" r="${3 + (i % 3) * 2}" fill="#fff" opacity="${0.35 + (i % 3) * 0.2}"/>`).join('')

const person = `
<ellipse cx="360" cy="868" rx="270" ry="26" fill="#0c1f31"/>
<path d="M150 850V610C150 500 230 440 360 440S570 500 570 610V850Z" fill="#b5533c"/><path d="M116 850V700C116 664 140 640 172 640S228 664 228 700V850Z" fill="#c9634a"/><path d="M604 850V700C604 664 580 640 548 640S492 664 492 700V850Z" fill="#c9634a"/>
<path d="M236 850C226 720 262 640 360 640S494 720 484 850Z" fill="#f1c76b"/>
<circle cx="360" cy="548" r="74" fill="#f3d3b4"/><path d="M284 548C278 462 320 440 362 440S446 466 436 552C420 520 404 508 372 508S300 520 284 548Z" fill="#3a2a22"/>
<path d="M296 612C330 640 392 640 424 612L436 652C396 682 322 682 284 652Z" fill="#e8e1d2"/>
<path d="M330 566q10 8 20 0M372 566q10 8 20 0" stroke="#3a2a22" stroke-width="5" fill="none" stroke-linecap="round"/>${book(276, 712, 1.4, '#17324d')}`

const phone = (body: string) => svg(720, 960, `<rect width="720" height="960" fill="#dfe8ee"/><rect x="150" y="70" width="420" height="820" rx="56" fill="#fff"/>${body}`)
const row = (y: number, name: string, deg: string) => `<text x="196" y="${y}" font-size="30" fill="#26323b">${name}</text><text x="524" y="${y}" font-size="30" text-anchor="end" fill="#6b7a85">${deg}</text><path d="M196 ${y + 22}H524" stroke="#e3e9ed" stroke-width="2"/>`
const umbrella = (x: number, y: number, s: number) => `<g transform="translate(${x} ${y}) scale(${s})"><path d="M0 60C4 20 36 0 70 0S136 20 140 60C124 48 108 48 94 60C84 48 56 48 46 60C32 48 16 48 0 60Z" fill="#2f6fb0"/><path d="M70 0V112c0 20-28 20-28 2" fill="none" stroke="#26323b" stroke-width="7" stroke-linecap="round"/></g>`

const PICTURES: Record<string, () => string> = {
    'cover-A': () => svg(720, 960, `<rect width="720" height="960" fill="#f4ead6"/><rect x="36" y="36" width="648" height="888" fill="none" stroke="#a3322a" stroke-width="8"/>${words(['冬天到了', '来店里', '读新书'], 84, 110, 552, 168, '#a3322a', 1.3)}<path d="M84 800H636" stroke="#a3322a" stroke-width="6"/>${book(84, 826, 0.6, '#a3322a')}`),
    'cover-B': () => svg(720, 960, `<rect width="720" height="960" fill="#17324d"/><circle cx="360" cy="600" r="330" fill="#f6b95c" opacity=".16"/><circle cx="360" cy="600" r="240" fill="#f6b95c" opacity=".2"/>${snow(26, 720, 420)}${words(inEnglish() ? ['Come in,', 'read a book'] : ['来读一本书'], 72, 92, 576, 150, '#fff3d6')}${person}`),
    'cover-C': () => svg(720, 960, `<rect width="720" height="960" fill="#fff"/>${[['#e4572e', '#ffd9a0'], ['#2a9d8f', '#e9f5db'], ['#7353ba', '#f3d9fa'], ['#f2b705', '#264653']].map(([bg, c], i) => `<g transform="translate(${(i % 2) * 348 + 24} ${Math.floor(i / 2) * 392 + 24})"><rect width="324" height="368" fill="${bg}"/>${book(66, 118, 1.6, c)}</g>`).join('')}${words(['四本新书'], 24, 812, 672, 92, '#1d1d1f')}`),
    sizes: () => svg(960, 540, `<rect width="960" height="540" fill="#17324d"/>${[120, 76, 46, 26].map((s, i) => `<text x="60" y="${[150, 268, 356, 420][i]}" font-size="${s}" font-weight="700" fill="#fff3d6">${'来读一本书'}</text>`).join('')}`),
    'home-now': () => phone(`${words(['云朵天气'], 196, 118, 328, 44, '#26323b')}${row(260, '东京', '6°')}${row(340, '大阪', '8°')}${row(420, '札幌', '-3°')}${row(500, '福冈', '10°')}${row(580, '仙台', '2°')}<rect x="196" y="640" width="328" height="190" rx="24" fill="#eef3f6"/>${umbrella(300, 668, 0.9)}`),
    'home-new': () => phone(`${umbrella(248, 220, 1.6)}${words(['今天要', '带把伞'], 196, 440, 328, 104, '#26323b', 1.25)}<rect x="196" y="770" width="328" height="68" rx="34" fill="#26323b"/><text x="360" y="814" font-size="26" fill="#fff" text-anchor="middle">${'看全部城市'}</text>`),
}

/** The drawing for this asset, or null: then the caller shows its plain tile. */
export const demoPicture = (id: string): string | null => PICTURES[id]?.() ?? null
