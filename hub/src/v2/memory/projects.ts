/**
 * Which project is it? What the user said about a project (a memory with a domain and no employee) comes with a thing of that project.
 * The one source is 「## 我管什么」 of the employees (plan/areas.ts), the same that 「谁负责什么」 is made from: a project belongs to who names
 * it there; the words users say for an area point to the project of that area; 「- 也做这些项目：Acme」 is a project one only helps out on.
 */
import type { Person } from '../plan/areas'
import { named } from './reach'

export interface Project { key: string; label: string | null; aliases: string[] }
/** carry: the rules of these come along. rest: this employee works on them too, and is told to look them up. */
export interface AtHand { carry: string[]; rest: string[] }

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase()
const namesOf = (key: string, projects: readonly Project[]) => [key, ...projects.filter((p) => same(p.key, key)).flatMap((p) => [p.label ?? '', ...p.aliases])].filter((name) => name.trim().length >= 2)
export const labelOf = (key: string, projects: readonly Project[]): string => projects.find((p) => same(p.key, key))?.label ?? key
/** Some memories have the name of an employee, letter for letter, where the project should stand (「主管」; the project matemind is not 「Matemind」): for that one alone. */
const isPerson = (key: string, people: readonly Person[]) => people.some((p) => p.name === key)

/** What an employee answers for. Nothing written down yet: what it says it is. */
const answersFor = (p: Person): string => [p.name, ...(p.areas.list.length ? p.areas.list.flatMap((a) => [a.area, a.example, ...a.words]) : [p.duty])].join('、')

/** The projects an employee answers for. One that nobody answers for is the supervisor's. */
export function mainProjects(employee: string, keys: readonly string[], projects: readonly Project[], people: readonly Person[]): string[] {
    const owns = (p: Person, key: string) => same(p.name, key) || (!isPerson(key, people) && named(answersFor(p), namesOf(key, projects)) !== null)
    return keys.filter((key) => {
        const own = people.filter((p) => owns(p, key))
        return (own.length ? own : people.filter((p) => p.position === 'supervisor')).some((p) => p.id === employee)
    })
}

/**
 * The projects a text is about: named, or said in the words users have for an area of who answers for just one project. least: how long
 * such a word must be. At the start of a thing two characters do (「面包」); in a dialogue on something else 「流量」 or 「帖子」 mean nothing.
 */
export function projectsIn(text: string, keys: readonly string[], projects: readonly Project[], people: readonly Person[], least = 2): string[] {
    const low = text.toLowerCase(), open = keys.filter((key) => !isPerson(key, people))
    // 「Loafy」 is an employee and its site. 「主管」 in a text is only somebody.
    const found = new Set(keys.filter((key) => (open.includes(key) || /^[a-z]/i.test(key)) && named(text, namesOf(key, projects)) !== null))
    for (const p of people) {
        const words = p.areas.list.flatMap((a) => a.words).filter((word) => word.length >= least)
        if (p.position === 'supervisor' || !words.some((word) => (/^[a-z0-9 .]+$/i.test(word) ? named(text, [word]) !== null : low.includes(word.toLowerCase())))) continue
        const main = mainProjects(p.id, open, projects, people)
        if (main.length === 1) found.add(main[0]!)
    }
    return [...found]
}

/**
 * What comes with a thing. The projects the thing is about, and what the employee answers for in any case: that is one project for
 * nearly everybody. The supervisor answers for whatever nobody does, so without a sign of the project it has the rules of all.
 */
export function atHand(employee: string, about: string, keys: readonly string[], projects: readonly Project[], people: readonly Person[]): AtHand {
    const me = people.find((p) => p.id === employee), boss = me?.position === 'supervisor'
    const main = mainProjects(employee, keys, projects, people), seen = about ? projectsIn(about, keys, projects, people) : []
    const all = keys.filter((key) => !isPerson(key, people)), own = main.filter((key) => isPerson(key, people))
    const carry = new Set(boss ? [...own, ...(seen.length ? seen : all)] : [...main, ...seen])
    const also = keys.filter((key) => (me?.areas.projects ?? []).some((name) => namesOf(key, projects).some((one) => same(one, name))))
    return { carry: keys.filter((key) => carry.has(key)), rest: (boss ? all : also).filter((key) => !carry.has(key)) }
}

/** A report a text links to: its title, and the project of who wrote it. null: no such report here. */
export type ReportSign = (ref: { token?: string; id?: string }) => string | null

/** How far into a task somebody wrote down is read, beside the words of the user it quotes. */
const TASK_HEAD = 400
/** Matemind as the tool everybody uses, not as what the thing is about: 「发个 Matemind 报告」. */
const AS_A_TOOL = /matemind\s*(?:的|里的?|上的?)?\s*(?:报告|report|mcp|分享|手册|会话|CLI)/gi

/**
 * The words that can tell the project: the title, what the user wrote, and in place of a link its report or its site. A long task that
 * an employee wrote for another names many things in passing: of that only its head and the words of the user it quotes. What the
 * user wrote is read whole with the round that brings it (roundRules), so nothing of theirs is missed here. What Matemind adds to a
 * message counts only when the words themselves tell nothing: it is the rest of a message that may have been about several things.
 */
export function projectText(title: string | null, brief: string | null, sign: ReportSign, tells: (text: string) => boolean): string {
    const plain = (text: string) => text.replace(/【新版说明】[^\n]*/g, ' ')
        .replace(/https?:\/\/[^\s/]+\/share\/r\/([\w-]{16,})\S*/g, (_, token: string) => ` ${sign({ token }) ?? ''} `)
        .replace(/https?:\/\/[^\s/]+\/r\/([\w-]{16,})\S*/g, (_, id: string) => ` ${sign({ id }) ?? ''} `)
        .replace(/https?:\/\/([^\s/]+)\S*/g, ' $1 ').replace(AS_A_TOOL, ' ')
    const at = (brief ?? '').indexOf('【背景】'), own = at < 0 ? brief ?? '' : brief!.slice(0, at)
    const quoted = [...own.slice(TASK_HEAD).matchAll(/(?:用户)[^\n]{0,20}原话[^\n]*\n?(?:(?!\s*(?:#|【|\n))[^\n]*\n?){0,12}/gi)].map((m) => m[0])
    const said = plain([title ?? '', own.slice(0, TASK_HEAD), ...quoted].join('\n'))
    return at < 0 || tells(said) ? said : `${said}\n${plain(brief!.slice(at))}`
}
