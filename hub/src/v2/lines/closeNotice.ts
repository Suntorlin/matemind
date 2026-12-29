/**
 * The user closed a thing that a line had opened: the line hears it, whether anything ran in it or not. A line that
 * is not told, or not told by whom, opens the same thing again.
 * Several closed one after the other are one notice: it waits SETTLE_MS, and takes in what comes until it is sent.
 */
export const SETTLE_MS = 8_000

export interface Closed { lineId: string; title: string; /** Open lines below it that went with it. */ below: number; /** A message of the one who opened it was being worked on. */ ran: boolean }

const HEAD = '用户关了这'
const TAIL = '停手，不要重开。还差什么，用一句话告诉用户，由他定。'
const REF = /《[^《》]*》（line\/([^，）]+)[^）]*）/g

export const titleOf = (title: string | null | undefined): string => (title ?? '').replace(/[《》]/g, '').replace(/\s+/g, ' ').trim().slice(0, 60) || '没有标题'
const refOf = (c: Closed): string => `《${titleOf(c.title)}》（line/${c.lineId}${c.below ? `，连同它下面 ${c.below} 条` : ''}${c.ran ? '，当时正在做，可能做了一半' : ''}）`

/** marks: [uncertain:x] for messages the sender numbered (noticeText in scheduler.ts). They stay in front. */
const write = (refs: string[], marks: string): string =>
    `${marks ? `${marks} ` : ''}${refs.length === 1 ? `${HEAD}条：${refs[0]}。${TAIL}` : `${HEAD} ${refs.length} 条：\n${refs.map((r) => `- ${r}`).join('\n')}\n${TAIL}`}`

const marksIn = (text: string): string => (text.match(/\[uncertain:[^\]]+\]/g) ?? []).join(' ')
/** Kept in the queue with the label in front ([Matemind] …). */
export const isCloseNotice = (q: { kind: string; text: string }): boolean => q.kind === 'notice' && q.text.includes(HEAD) && q.text.endsWith(TAIL)

/** The notice with one more in it. before: the text that still waits, without its label. */
export function withClosed(before: string | null, closed: Closed, marks = ''): string {
    const refs = before ? [...before.matchAll(REF)].filter((m) => m[1] !== closed.lineId).map((m) => m[0]) : []
    return write([...refs, refOf(closed)], [before ? marksIn(before) : '', marks].filter(Boolean).join(' '))
}

/** The user brought it back before anybody was told. Null: nothing is left to say. */
export function withoutClosed(before: string, lineId: string): string | null {
    const refs = [...before.matchAll(REF)].filter((m) => m[1] !== lineId).map((m) => m[0])
    return refs.length ? write(refs, marksIn(before)) : null
}
