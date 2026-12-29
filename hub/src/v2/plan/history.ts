/**
 * What the user gave whom before, by their own choice. For each employee the few messages most like the new one go to the
 * judge next to the duty: a duty never says every word people use for the work.
 *
 * Two sources: parts the user placed by hand (store.given), and `route-history.jsonl` in the home of the instance, one
 * {"words","employeeId","at"} per line; an instance may bring it along. No file = only the first source.
 */
import { readFileSync, statSync } from 'node:fs'
import { SECRET_PATTERN } from '../memory/pipeline'

export interface Given { words: string; employeeId: string; at: number }
export const HISTORY_FILE = 'route-history.jsonl'

/** Tokens: known prefixes, JWTs, a long mixed run of letters and digits, and any word_with_underscores ending in a long run (lin_api_…). */
const TOKEN = /(?:sk|pk|rk|ghp|gho|ghs|ghu|github_pat|xox[bapr]|whsec|AKIA|glpat|shpat|npm|hf)[-_][A-Za-z0-9_-]{8,}|eyJ[A-Za-z0-9_-]{10,}|(?<![A-Za-z0-9/_=.-])(?=[A-Za-z0-9]*\d)(?=[A-Za-z0-9]*[A-Za-z])[A-Za-z0-9]{28,}(?![A-Za-z0-9/_-])|[A-Za-z][A-Za-z0-9]*_[A-Za-z0-9_-]*(?=[A-Za-z0-9_-]*\d)[A-Za-z0-9_-]{16,}/
const BEARER = /\bbearer\s+\S{4,}|\bauthorization\s*[:：=]/i
const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}/
/** A mainland mobile number, or an international one with its +. */
const PHONE = /(?<!\d)1[3-9]\d{9}(?!\d)|\+\d[\d -]{7,}\d/
/** 「密码 hunter2」「账号 sam」, with or without 是 / 为 / a colon. */
const LOGIN = /(?:密码|口令|password|passwd|pwd|账号|帐号|用户名|username|login)\s*(?:是|为|[:：=])?\s*[A-Za-z0-9!#$%^&*._@+-]{3,}/i
/** These words leave the machine (the judge runs at OpenRouter): one of these and the whole message stays here. */
const SECRETS = [SECRET_PATTERN, TOKEN, BEARER, EMAIL, PHONE, LOGIN]
export const hasSecret = (text: string): boolean => SECRETS.some((pattern) => pattern.test(text))
/** A password with its name before it. The name of an account alone is no secret between employees. */
const PASSWORD = /(?:密码|口令|密钥|秘钥|令牌|password|passwd|pwd|secret|api[ _-]?key|access[ _-]?key|token)\s*(?:是|为|[:：=])?\s*[A-Za-z0-9!#$%^&*._@+/=-]{6,}/i
const PRIVATE_KEY = /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/
/** Where a key, a token or a password stands in the text. For words that stay on this machine and go to another employee. */
export const secretSpans = (text: string): [number, number][] => [PRIVATE_KEY, SECRET_PATTERN, TOKEN, BEARER, PASSWORD].flatMap((p) => [...text.matchAll(new RegExp(p.source, `${p.flags}g`))].map((m): [number, number] => [m.index, m.index + m[0].length]))
/** Of a link only its host goes: 「https://shop.example.com/admin/orders?f=new」 → 「https://shop.example.com/…」. */
export const hostsOnly = (text: string): string => text.replace(/\b(https?:\/\/[A-Za-z0-9.:@_-]+)[^\s\u3000-\u9fff\uff00-\uffef]*/gi, (link: string, host: string) => (link.length > host.length ? `${host}/…` : host))

/** A message as history, or null: not said by the user, too short to say anything, or with a secret in it. Links keep their host only. */
export function usableHistory(raw: string): string | null {
    const text = raw.trim()
    if (/^[[<{#/]/.test(text) || /上下文快满|上一轮因为账号|用户在报告|》批注|^这次运行/.test(text)) return null
    const words = hostsOnly(text.replace(/@\/\S+/g, '')).replace(/\s+/g, ' ').trim()
    return words.length >= 8 && words.length <= 600 && !hasSecret(words) ? words : null
}

/** Words that may leave the machine: links with their host only; null with a secret in them. */
export function safeWords(text: string): string | null {
    const words = hostsOnly(text)
    return hasSecret(words) ? null : words
}

/** 「账号 sam」, an address, a number: who it is does not matter to a judge that only has to say what a question is about. */
const NAMES = [/((?:账号|帐号|账户|用户名|username|login)\s*(?:是|为|[:：=])?\s*)[A-Za-z0-9!#$%^&*._@+-]{3,}/gi, new RegExp(EMAIL.source, 'g'), new RegExp(PHONE.source, 'g')]
/** The same as safeWords, but names of accounts, addresses and numbers are taken out of the text. Null when more than that is in it: a token, a password. */
export function maskedWords(text: string): string | null {
    return safeWords(NAMES.reduce((t, name) => t.replace(name, (_all, before) => `${typeof before === 'string' ? before : ''}〔略〕`), hostsOnly(text)))
}

/** The user's earlier requests that are fit for the judge, in the words that may leave the machine. */
export function forJudge(given: readonly Given[]): Given[] {
    return given.flatMap((g) => { const words = usableHistory(g.words); return words ? [{ ...g, words }] : [] })
}

let cached: { file: string; mtime: number; rows: Given[] } | null = null
export function readHistory(file: string): Given[] {
    try {
        const mtime = statSync(file).mtimeMs
        if (cached?.file === file && cached.mtime === mtime) return cached.rows
        const rows = readFileSync(file, 'utf8').split('\n').flatMap((line): Given[] => {
            try {
                const r = JSON.parse(line) as Partial<Given>
                return typeof r.words === 'string' && r.words && typeof r.employeeId === 'string' ? [{ words: r.words, employeeId: r.employeeId, at: Number(r.at) || 0 }] : []
            } catch { return [] } // an empty or broken line costs that line only
        })
        cached = { file, mtime, rows }
        return rows
    } catch { return [] }
}

/** Words of a message: pairs of Chinese characters, Latin words, and of a link only its host. */
function terms(text: string): Set<string> {
    const t = text.replace(/https?:\/\/([^\s/?#]+)\S*/g, ' $1 ').toLowerCase()
    const out = new Set<string>(t.match(/[a-z][a-z0-9.]+/g) ?? [])
    for (const run of t.match(/[㐀-鿿]+/g) ?? []) for (let i = 0; i < run.length - 1; i++) out.add(run.slice(i, i + 2))
    return out
}

/** Per employee the messages most like this one, best first. Rare words weigh more; short messages are not at a disadvantage. */
export class History {
    private readonly rows: { given: Given; terms: Set<string>; norm: number }[]
    private readonly idf = new Map<string, number>()
    constructor(given: readonly Given[]) {
        // Filtered here as well: whatever a caller hands in, only what may leave the machine reaches the judge.
        const all = given.flatMap((g) => { const words = safeWords(g.words); return words ? [{ given: { ...g, words }, terms: terms(words), norm: 1 }] : [] })
        const df = new Map<string, number>()
        for (const r of all) for (const t of r.terms) df.set(t, (df.get(t) ?? 0) + 1)
        for (const [t, n] of df) this.idf.set(t, Math.log(1 + all.length / n))
        for (const r of all) r.norm = Math.sqrt([...r.terms].reduce((s, t) => s + this.idf.get(t)! ** 2, 0)) || 1
        this.rows = all
    }
    like(text: string, each: number): Map<string, string[]> {
        const said = terms(text)
        const ranked = this.rows.map((r) => ({ r, score: [...said].reduce((s, t) => s + (r.terms.has(t) ? this.idf.get(t)! ** 2 : 0), 0) / r.norm }))
            .filter((x) => x.score > 0).sort((a, b) => b.score - a.score || b.r.given.at - a.r.given.at)
        const out = new Map<string, string[]>()
        for (const { r } of ranked) {
            const list = out.get(r.given.employeeId) ?? []
            const words = r.given.words.replace(/\s+/g, ' ').trim().slice(0, 90)
            if (list.length < each && !list.includes(words)) out.set(r.given.employeeId, [...list, words])
        }
        return out
    }
}
