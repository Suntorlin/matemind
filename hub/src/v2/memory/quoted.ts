/**
 * The employee the user talks with writes down what he wants from now on: it has the whole dialogue, a judge has one sentence
 * and keeps far fewer of them. Its note counts as his word when it ends with what he said and the program finds that among his messages.
 * Who works so stands in start-memory.json, ownNotes. For everybody else nothing changes.
 */
import type { Database } from 'bun:sqlite'
import { BACKGROUND_MARK } from '@matemind/protocol/v2'
import { withoutCard } from './answer'

const QUOTE = /\s*[（(]\s*原话\s*[:：]\s*([「“"][\s\S]+[」”"])\s*[）)]\s*。?\s*$/
/** Under his name, but an agent wrote a part of it: the question he answered, what is passed on for him. */
const NOT_ONLY_HIS = /^《[\s\S]*?》(?:我定了|批注)|^\[(?:用户|小哈|Matemind)|^Matemind |代转）/
const DAYS = 30, LEAST = 4
const bare = (text: string) => text.normalize('NFKC').toLowerCase().replace(/[\s\p{P}\p{S}]+/gu, '')

/** For the rules of a session. One sentence, and no more. */
export const HOW_TO_NOTE = '用户纠正你的做法时，想一想以后同类的活要不要也这样；要，就用 memory_write 记下，scope 填「员工」「项目」或「所有人」，末尾照抄他的原话，写成（原话：「…」）。'

/** For whom it holds: this employee, this project, everybody. */
const REACH = { 员工: 'employee', 项目: 'project', 所有人: 'all' } as const
export type Reach = (typeof REACH)[keyof typeof REACH]
/** 「项目：Loafy」 names the project. */
export const reachOf = (scope: string | undefined): { reach: Reach; name: string | null } | null => {
    const [word = '', ...name] = (scope ?? '').replace(/[「」"]/g, '').split(/[:：]/).map((one) => one.trim()), reach = REACH[word as keyof typeof REACH]
    return reach ? { reach, name: name.join(':') || null } : null
}

export interface Quoted { text: string; refs: string[] }

/** The note as it is kept, when he did write these words to this employee; else null. Two quotes in one note are looked up each for itself. */
export function quotedNote(db: Database, namespace: string, at: { employeeId: string; now: number }, note: string): Quoted | null {
    const quotes = QUOTE.exec(note)?.[1]?.trim().slice(1, -1).split(/[」”"]\s*[、，,；;和+＋]?\s*[「“"]/).map((one) => one.trim()), said = note.replace(QUOTE, '').trim()
    if (!quotes || !said) return null
    const rows = db.query(`SELECT q.id, q.text, q.created_at AS at FROM line_queue q JOIN line_commands c ON c.id = q.command_id JOIN line_specs s ON s.line_id = q.destination_line_id
        WHERE q.namespace = ? AND c.actor_id = 'user' AND q.sender_line_id IS NULL AND q.kind IN ('message','trigger') AND q.status NOT IN ('canceled','returned') AND s.employee_id = ? AND q.created_at > ?
        ORDER BY q.created_at DESC, q.rowid DESC`).all(namespace, at.employeeId, at.now - DAYS * 24 * 3600_000) as { id: string; text: string; at: number }[]
    const his = rows.map((row) => ({ ...row, text: withoutCard(row.text.split(BACKGROUND_MARK)[0]!) })).filter((row) => !NOT_ONLY_HIS.test(row.text.trim())).map((row) => ({ ...row, text: bare(row.text) }))
    const found = quotes.map((quote) => {
        // 「…」 in the middle stands for what was left out.
        const parts = quote.split(/…+|\.{3,}/).map(bare).filter(Boolean)
        return parts.join('').length < LEAST ? undefined : his.find((row) => parts.every((part) => row.text.includes(part)))
    })
    if (found.some((row) => !row)) return null
    const day = new Date(Math.max(...found.map((row) => row!.at))), two = (n: number) => String(n).padStart(2, '0')
    return { text: `${said}（${two(day.getMonth() + 1)}-${two(day.getDate())} 用户原话：${quotes.map((quote) => `「${quote}」`).join('')}）`, refs: [...new Set(found.map((row) => `quote:${row!.id}`))] }
}
