import { describe, expect, it } from 'vitest'

/** The rules that keep every page the same. A page that needs more asks for it in the kit. */
const files = Object.entries(import.meta.glob('../screens/*.tsx', { query: '?raw', import: 'default', eager: true }) as Record<string, string>)
    .filter(([f]) => !f.includes('.test.')).map(([f, code]) => [f.split('/').pop()!, code] as const)
const RULES: [string, RegExp][] = [
    ['no inline style', /\bstyle=/],
    ['no raw button: use Button, TextButton, IconButton, Pick or Row', /<button\b/],
    ['no raw text field: use Dock, Composer, SearchBox, Field or InlineEdit', /<(input|textarea|select)\b/],
    ['no colors or px in pages', /#[0-9a-fA-F]{6}\b|\b\d+px\b/],
    ['no css import', /import ['"].*\.css/],
    ['UI comes from ../kit, not from its files', /from '\.\.\/kit\//],
    ['no tailwind classes', /className="[^"]*\b(flex|grid|p[xytblr]?-\d|m[xytblr]?-\d|text-(sm|lg|xs)|gap-\d)\b/],
    ['no middle dot as a separator', /[^\s] · [^\s]|' · '/],
    ['no machine words on screen', />[^<{]*(hub|会话|分身|主线|scope|cron)[^<{]*</],
]

describe('page standards', () => {
    for (const [f, raw] of files) {
        const code = raw.replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, '')
        for (const [name, re] of RULES) {
            if (name.startsWith('no machine') && f === 'Runtime.tsx') continue
            it(`${f}: ${name}`, () => { expect(re.exec(code)?.[0]).toBeUndefined() })
        }
        it(`${f}: every page uses Page`, () => { if (/export function \w+Page\b/.test(code)) expect(code).toMatch(/<Page\b/) })
    }
})

describe('one name, one meaning', () => {
    // A class is defined in kit.css or in one part. Another part may only narrow it (.m-mine .m-row), never define it again.
    const css = Object.entries(import.meta.glob('./parts/*.css', { query: '?raw', import: 'default', eager: true }) as Record<string, string>)
    it('no two parts define the same new class', () => {
        expect(css.length > 0 && css.every(([, raw]) => raw.length > 100)).toBe(true) // the files were really read
        const kit = Object.values(import.meta.glob('./kit.css', { query: '?raw', import: 'default', eager: true }) as Record<string, string>)[0]
        const first = new Map<string, string>(), twice: string[] = []
        for (const [f, raw] of css) for (const c of new Set([...raw.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/(?:^|[},{])\s*\.(m-[\w-]+)/gm)].map((m) => m[1]))) {
            if (kit.includes(`.${c}`)) continue
            if (first.has(c)) twice.push(`${c}: ${first.get(c)} and ${f}`); else first.set(c, f)
        }
        expect(twice).toEqual([])
    })
})

describe('字号', () => {
    // jsdom draws nothing, so this reads the rule: a layer that is missing in it stays small while the page grows.
    it('grows every layer that stands on the window: the pages, the full-screen flows, windows, menus and toasts', () => {
        const css = Object.values(import.meta.glob('./parts/settings.css', { query: '?raw', import: 'default', eager: true }) as Record<string, string>)[0]!
        const named = /^([^{}]+)\{ zoom: var\(--app-font-scale, 1\); \}/m.exec(css)![1]!.split(',').map((x) => x.trim())
        expect(named).toEqual(expect.arrayContaining(['.m-top', '.m-main', '.m-tabs', '.m-over', '.m-toast', '.m-sheet', '.m-menu > *']))
    })
})

describe('a phone', () => {
    // Read from the rules, as above. The pictures were looked at in a browser at 390 and 1440.
    const css = Object.values(import.meta.glob(['./parts/home.css', './parts/staff.css'], { query: '?raw', import: 'default', eager: true }) as Record<string, string>).join('\n')
    it('the card of the night stands above the list, beside 问小哈 and not under it', () => {
        expect(css).toMatch(/@media \(max-width: 1100px\) \{ \.m-cols > aside:has\(> \.m-brief\) \{ display: contents; \} \.m-cols > aside > \.m-brief \{ order: -1; \}/)
        expect(css).toMatch(/\.m-askentry \+ \.m-page \.m-cols > aside > \.m-brief \{ margin-inline-end: 40px;/)
    })
    it('under a finger the dots of a desk never cover its counts, also while its menu is open; a narrow desk keeps its words', () => {
        expect(css).toMatch(/@media \(hover: none\) \{ \.m-desk__more:not\(:focus-visible\) \{ pointer-events: none; opacity: 0; \} \}/)
        expect(css).toMatch(/@container \(max-width: 359px\) \{ \.m-staffwall \.m-stat/)
    })
})

describe('the app on the home screen of a phone', () => {
    // It lies under the clock and the battery there. Read from the rules, as above.
    const css = Object.values(import.meta.glob(['./kit.css', './parts/*.css'], { query: '?raw', import: 'default', eager: true }) as Record<string, string>).join('\n').replace(/\/\*[\s\S]*?\*\//g, '')
    const rule = (selector: string) => [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].filter((m) => m[1]!.trim() === selector).map((m) => m[2]!).join(' ')
    it('the page, the full-screen flows, the login and the windows keep the strip at the top free', () => {
        expect(rule('.m-app')).toMatch(/padding-top: var\(--safe-top\)/)
        expect(rule('.m-over')).toMatch(/padding-top: calc\(var\(--safe-top\) \/ var\(--app-font-scale, 1\)\)/)
        expect(rule('.m-app.m-gate')).toMatch(/padding: calc\(24px \+ var\(--safe-top\)\)/)
        expect(rule('.m-scrim--top')).toMatch(/padding: calc\(8px \+ var\(--safe-top\)\)/)
        expect(rule('.m-sheet')).toMatch(/max-height: calc\(\(100dvh - max\(48px, var\(--safe-top\) \+ 16px\)\)/)
    })
    it('nothing is drawn over the strip: the color of the page goes up to the top of the screen, in both looks', () => {
        expect(css.match(/:root[^{},]*::(?:before|after)/g)).toBeNull()
        expect(rule('.m-app')).toMatch(/background: var\(--bg-reading\)/)
    })
    it('a toast at the top stands under the strip, on every page', () => {
        const tops = [...css.matchAll(/\.m-toast \{([^{}]*)\}/g)].flatMap((m) => [...m[1]!.matchAll(/(?:^|[;\s])top: ([^;]+)/g)].map((t) => t[1]!))
        expect(tops.length).toBeGreaterThan(2)
        expect(tops.filter((t) => !t.includes('var(--safe-top) / var(--app-font-scale, 1)'))).toEqual([])
    })
})

describe('spacing', () => {
    // The levels of Spaces: 4 · 8 · 12 · 16 · 24 · 32, and larger steps of 4. A border may overlap its neighbour by 1.
    it('every padding, margin and gap is a multiple of 4', () => {
        const css = Object.entries(import.meta.glob(['./kit.css', './parts/*.css'], { query: '?raw', import: 'default', eager: true }) as Record<string, string>)
        expect(css.length > 1 && css.every(([, raw]) => raw.length > 100)).toBe(true)
        const off = css.flatMap(([f, raw]) => [...raw.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/(?:^|[;{\s])((?:padding|margin|gap|row-gap|column-gap)[a-z-]*:[^;}]+)/g)].map((m) => m[1])
            .filter((d) => [...d.matchAll(/(-?[\d.]+)px/g)].some(([, n]) => Number(n) % 4 !== 0 && Number(n) !== -1)).map((d) => `${f}: ${d}`))
        expect(off).toEqual([])
    })
})

describe('words', () => {
    // User 12-25: 「什么叫做不在了」. A sentence says what is gone, and who changed it when that is known. 「它」 names nothing.
    it('never 「它……不在了」: the thing is named', () => {
        const code = Object.entries(import.meta.glob(['../**/*.ts', '../**/*.tsx', '../../lib/*.ts'], { query: '?raw', import: 'default', eager: true }) as Record<string, string>).filter(([f]) => !f.includes('.test.'))
        expect(code.length).toBeGreaterThan(80)
        const bad = /它[^，。；：、「」'"`\n]{0,8}不在了/, plain = (raw: string) => raw.replace(/\/\*[\s\S]*?\*\/|(^|\s)\/\/.*$/gm, '')
        expect(['它已经不在了', '它不在了', '或者它可能已经不在了'].every((x) => bad.test(x)) && !bad.test('那位员工已经不在了')).toBe(true)
        expect(code.flatMap(([f, raw]) => { const hit = bad.exec(plain(raw))?.[0]; return hit ? [`${f}: ${hit}`] : [] })).toEqual([])
    })
    it('puts a space between Chinese and Latin words, once', async () => {
        const { spaced } = await import('./words')
        expect(spaced('交给Matemind了')).toBe('交给 Matemind 了')
        expect(spaced('交给 Matemind 了。3件')).toBe('交给 Matemind 了。3 件')
    })
    it('corners of 8 and more come from the Spaces tokens, with the corner shape they are made for', () => {
        const css = Object.values(import.meta.glob(['./kit.css', './parts/*.css'], { query: '?raw', import: 'default', eager: true }) as Record<string, string>)
        const rules = css.flatMap((raw) => [...raw.matchAll(/\{([^{}]*border-radius:[^{}]*)\}/g)].map((m) => m[1]!))
        expect(rules.length).toBeGreaterThan(80)
        expect(rules.filter((r) => [...r.matchAll(/border-radius: ([^;}]+)/g)].some(([, v]) => [...v!.matchAll(/(\d+)px/g)].some(([, n]) => Number(n) >= 8)))).toEqual([])
        expect(rules.filter((r) => /border-radius: [^;]*var\(--radius/.test(r) && !r.includes('corner-shape'))).toEqual([])
    })
})
