/**
 * The pages are written in Chinese. For English the build puts every Chinese word of them through a lookup, so the source
 * stays as people read and test it, and a new sentence needs one line in src/i18n/en.ts and nothing else.
 *
 *   '还没有报告'            → __t('还没有报告')
 *   `还能写 ${n} 字`        → __t('还能写 {0} 字', n)
 *   <p>还没有报告</p>       → <p>{__t('还没有报告')}</p>
 *
 * Not touched: regular expressions (they read words of the user and of the hub), object keys, types, and the words a string
 * method looks for (includes, startsWith …). Left alone: a line that ends with 「i18n: raw」, the lines after 「i18n: raw below」
 * up to an empty line or the end of the function, and a file with 「i18n: raw file」.
 */
import ts from 'typescript'
import MagicString from 'magic-string'

/** The pages and what they use. Not the voice pages, the login and the gallery: those have both languages in lib/locales. */
export const isPage = (file: string) => /\.tsx?$/.test(file) && !/\.test\.tsx?$|\/(?:testing|test|companion|locales|i18n)\/|LanguageSwitcher|lib\/(?:languages|employee-fold|session-title)\.ts/.test(file)

export const CJK = /[　-〿一-鿿＀-￯]/
/** Words these look for are in data, not on the page. */
const LOOKS_FOR = /^(startsWith|endsWith|includes|indexOf|lastIndexOf|match|localeCompare|has|get|test)$/

/** What is translated in one file: the key as it stands in the dictionary, and where. */
export type Found = { key: string; line: number }

/** JSX text as React sees it: lines trimmed, blank lines gone. */
function jsxWords(raw: string): { lead: string; text: string; trail: string } {
    const lines = raw.split('\n'), out = lines.map((l, i) => (i === 0 ? l : l.trimStart())).map((l, i) => (i === lines.length - 1 ? l : l.trimEnd())).filter((l, i) => l || (lines.length === 1 && i === 0))
    const all = out.join(' '), text = all.trim()
    return { lead: all.slice(0, all.length - all.trimStart().length), text, trail: all.slice(all.trimEnd().length) }
}

const q = (s: string) => JSON.stringify(s)

export function transform(code: string, file: string): { code: string; map: unknown; found: Found[] } | null {
    if (!CJK.test(code) || /^\/\/ i18n: raw file/m.test(code)) return null
    const tsx = file.endsWith('x'), src = ts.createSourceFile(file, code, ts.ScriptTarget.Latest, true, tsx ? ts.ScriptKind.TSX : ts.ScriptKind.TS)
    const out = new MagicString(code), found: Found[] = [], lines = code.split('\n')
    const lineOf = (n: ts.Node) => src.getLineAndCharacterOfPosition(n.getStart(src)).line
    let below = false
    const kept = lines.map((l) => { if (/i18n: raw below/.test(l)) below = true; else if (!l.trim() || l.startsWith('}')) below = false; return below || /i18n: raw/.test(l) })
    const raw = (n: ts.Node) => !!kept[lineOf(n)]
    const note = (n: ts.Node, key: string) => found.push({ key, line: lineOf(n) + 1 })
    const skip = (n: ts.Node): boolean => {
        const p = n.parent
        if (ts.isLiteralTypeNode(p) || ts.isImportDeclaration(p) || ts.isExportDeclaration(p) || ts.isEnumMember(p) || ts.isTaggedTemplateExpression(p)) return true
        if ((ts.isPropertyAssignment(p) || ts.isPropertySignature(p) || ts.isMethodDeclaration(p)) && p.name === n) return true
        if (ts.isElementAccessExpression(p) && p.argumentExpression === n) return true
        if ((ts.isNewExpression(p) || ts.isCallExpression(p)) && /^(?:RegExp|inTwo)$/.test(p.expression.getText(src))) return true
        if (ts.isCallExpression(p) && ts.isPropertyAccessExpression(p.expression)) {
            const name = p.expression.name.text
            if (LOOKS_FOR.test(name)) return true
            if (/^replace(All)?$/.test(name) && p.arguments[0] === n) return true
        }
        return raw(n)
    }
    const visit = (n: ts.Node): void => {
        if (ts.isStringLiteralLike(n)) {
            if (CJK.test(n.text) && !skip(n)) {
                note(n, n.text)
                const call = `__t(${q(n.text)})`
                out.overwrite(n.getStart(src), n.end, ts.isJsxAttribute(n.parent) ? `{${call}}` : call)
            }
            return
        }
        if (ts.isJsxText(n)) {
            const { lead, text, trail } = jsxWords(code.slice(n.pos, n.end))
            if (CJK.test(text)) {
                note(n, text)
                out.overwrite(n.pos, n.end, `${lead ? `{${q(lead)}}` : ''}{__t(${q(text)})}${trail ? `{${q(trail)}}` : ''}`)
            }
            return
        }
        if (ts.isTemplateExpression(n) && !skip(n)) {
            const parts = [n.head.text, ...n.templateSpans.map((s) => s.literal.text)]
            if (parts.some((p) => CJK.test(p))) {
                const key = parts.map((p, i) => (i ? `{${i - 1}}` : '') + p).join('')
                note(n, key)
                // The values stay where they are, so what is Chinese inside them goes the same way.
                out.overwrite(n.head.getStart(src), n.head.end, `__t(${q(key)}, (`)
                n.templateSpans.forEach((s, i) => {
                    out.overwrite(s.literal.getStart(src), s.literal.end, i === n.templateSpans.length - 1 ? '))' : '), (')
                    visit(s.expression)
                })
                return
            }
        }
        ts.forEachChild(n, visit)
    }
    visit(src)
    if (!found.length) return null
    const first = src.statements.find((s) => !(ts.isExpressionStatement(s) && ts.isStringLiteral(s.expression)))
    out.appendLeft(first ? first.getFullStart() : 0, `import { t as __t } from '@/i18n/runtime';\n`)
    return { code: out.toString(), map: out.generateMap({ hires: true, source: file, includeContent: true }), found }
}
