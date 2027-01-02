// i18n: raw file
/**
 * Whom the words name, for the demo: 「插画师，做张海报」, 「Ask Illustrator to make a poster」. The hub has the full rules
 * (hub/src/v2/plan/route.ts namedEmployee); these are the plain cases of them.
 */
const REFUSED = /(?:别|不要|不用)(?:再)?(?:让|叫|找|请|给|交给|派给)?\s*$|\b(?:do\s+not|don['’]?t|never)\s+(?:ask|tell|have|let|get|(?:give|hand|assign)\s+(?:it|this|that)\s+to)\s+$/i
const TOLD = /(?:让|叫|找|请|交给|派给|给|@)\s*$|(?:\b(?:ask|tell)|(?:^|[.!?;,\n]\s*|\b(?:and|then|please|you)\s+)(?:have|let|get)|\b(?:give|hand|assign)\s+(?:it|this|that)\s+to)\s+$/i
const CALLED = /^\s*(?:[，,：:]|你|帮|please\b|(?:can|could|would)\s+you\b)/i
/** 「参考插画师上次那版」 talks about their work. */
const ABOUT_BEFORE = /(?:参考|参照|按照?|照着?|根据|像|学)\s*$/, ABOUT_AFTER = /^\s*(?:上次|之前|昨天|那[版张个份篇]|的|[说做写画]的)/

type Person = { id: string; name: string }
const places = (text: string, people: readonly Person[]) => people.flatMap(({ id, name }) => {
    const latin = /^[\x20-\x7e]+$/.test(name), word = name.replace(/[^\p{L}\p{N}\s]/gu, '\\$&')
    return [...text.matchAll(new RegExp(latin ? `(?<![a-z])${word}(?![a-z]|['’]s)` : word, 'gi'))].map((m) => ({ id, latin, before: text.slice(0, m.index), after: text.slice(m.index + m[0].length) }))
}).sort((a, b) => a.before.length - b.before.length)

/** Who must not get it: 「别让插画师做」, 「Do not ask Illustrator」. */
export const refusedOf = (text: string, people: readonly Person[]): Set<string> => new Set(places(text, people).filter((x) => REFUSED.test(x.before)).map((x) => x.id))

/** The first one that is spoken to or told. */
export function namedOf(text: string, people: readonly Person[]): string | null {
    const no = refusedOf(text, people), all = places(text, people).filter((x) => !no.has(x.id))
    const told = all.find((x) => TOLD.test(x.before) || (/^\s*$/.test(x.before) && CALLED.test(x.after)))
    // A Latin name is often a product too (「Matemind 新首页」), so it has to be spoken to.
    return (told ?? all.find((x) => !x.latin && !ABOUT_BEFORE.test(x.before) && !ABOUT_AFTER.test(x.after)))?.id ?? null
}
