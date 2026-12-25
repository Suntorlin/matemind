import { Database } from 'bun:sqlite'

import type { EmbeddingPort, JudgeQuestion } from '@matemind/protocol/v2'

import { ScriptedJudge } from './judge'
import { MemoryInboxCollector, SentenceSplitter } from './ports'
import { MemoryService } from './service'
import { similarity } from './adapters/similarity'
import { applyV2Migrations } from '../db/migrate'
import { MIGRATIONS } from '../db/schema'

/** Deterministic embedding: character bigrams hashed into 128 dims. Same words → close vectors. */
export class BigramEmbedder implements EmbeddingPort {
    readonly model = 'test-bigram'
    calls = 0
    async embed(texts: string[]): Promise<Float32Array[]> {
        this.calls += 1
        return texts.map((text) => {
            const vector = new Float32Array(128)
            const clean = text.toLowerCase().replace(/[\s\p{P}\p{S}]+/gu, '')
            for (let i = 0; i < clean.length - 1; i++) {
                let hash = 0
                for (const ch of clean.slice(i, i + 2)) hash = (hash * 31 + ch.codePointAt(0)!) >>> 0
                vector[hash % 128]! += 1
            }
            return vector
        })
    }
}

export type JudgeScript = {
    /** keep probability; default 0.9 */
    keep?: (candidate: string) => number
    secret?: (candidate: string) => number
    lasting?: (candidate: string) => number
    /** facet key → value → probability */
    facet?: (facet: string, candidate: string, options: string[]) => Record<string, number> | null
    scope?: (candidate: string, options: string[]) => Record<string, number> | null
    /** Same when text similarity ≥ 0.6 by default. */
    same?: (candidate: string, existing: string) => number
    contra?: (candidate: string, existing: string) => number
}

/** A judge that behaves like Jev on clear cases, scripted by small functions. */
export function scriptedJudge(script: JudgeScript = {}): ScriptedJudge {
    return new ScriptedJudge((question: JudgeQuestion) => {
        const c = question.candidate
        const existing = /«(.*)»/s.exec(question.instructions)?.[1] ?? ''
        if (question.type === 'yes_no') {
            if (question.id === 'keep') return yes(script.keep?.(c) ?? 0.9)
            if (question.id === 'secret') return yes(script.secret?.(c) ?? (/sk-[a-z0-9]{8,}/i.test(c) ? 0.95 : 0.02))
            if (question.id === 'lasting') return yes(script.lasting?.(c) ?? 0.9)
            if (question.id.startsWith('same:')) return yes(script.same?.(c, existing) ?? (similarity(c, existing) >= 0.6 ? 0.9 : 0.05))
            if (question.id.startsWith('contra:')) return yes(script.contra?.(c, existing) ?? 0.02)
            return yes(0)
        }
        const options = Object.keys(question.options)
        if (question.id === 'scope') return script.scope?.(c, options) ?? { [options[options.length - 1]!]: 0.9 }
        const facet = question.id.slice('facet:'.length)
        const scripted = script.facet?.(facet, c, options)
        if (scripted) return scripted
        if (facet === 'maturity') return { experience: 0.8, fact: 0.1, principle: 0.1 }
        return { 其他: 0.7 }
    })
}

function yes(p: number): Record<string, number> {
    return { yes: p, no: 1 - p }
}

export function migratedDb(): Database {
    const db = new Database(':memory:')
    applyV2Migrations(db, MIGRATIONS)
    return db
}

export function makeService(options: { script?: JudgeScript; embed?: boolean; now?: () => number } = {}) {
    const db = migratedDb()
    const inbox = new MemoryInboxCollector()
    const judge = scriptedJudge(options.script)
    const embedder = options.embed === false ? null : new BigramEmbedder()
    const service = new MemoryService({ db, namespace: 'default', now: options.now ?? (() => Date.now()), judge, embedder, extractor: new SentenceSplitter(), inbox })
    return { db, inbox, judge, embedder, service }
}

export const OWNER = { user: 'owner' } as const
