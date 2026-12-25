/** bun i18n/list.ts [--missing]: every Chinese sentence of the pages, once, with the first place it stands. */
import { readdirSync, readFileSync } from 'node:fs'
import { dirname, join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { isPage, transform } from './transform'
import { en } from '../src/i18n/en'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', 'src')
const pages = (dir = ROOT): string[] => readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? pages(join(dir, e.name)) : isPage(join(dir, e.name)) ? [join(dir, e.name)] : []))
/** The demo data last, so that a sentence of a page is listed with its page. */
export const isDemo = (f: string) => /mock\.ts$|(?:^|\/)demo\//i.test(f)
export function sentences(files = pages().sort((a, b) => Number(isDemo(a)) - Number(isDemo(b)))): Map<string, string> {
    const all = new Map<string, string>()
    for (const f of files) for (const x of transform(readFileSync(f, 'utf8'), f)?.found ?? []) if (!all.has(x.key)) all.set(x.key, `${relative(ROOT, f)}:${x.line}`)
    return all
}
/** What is on a page and not in the dictionary. The demo data is a page of nobody. */
export const missing = () => [...sentences()].filter(([key, at]) => !(key in en) && !isDemo(at.split(':')[0]!) && key !== '日一二三四五六')
if ((import.meta as { main?: boolean }).main) for (const [key, at] of process.argv.includes('--missing') ? missing() : sentences()) console.log(`${at}\t${JSON.stringify(key)}`)
