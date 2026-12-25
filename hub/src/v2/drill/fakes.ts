/**
 * Deterministic stand-ins for paid model APIs. Drills never call a paid API.
 * - embeddings: character bigrams hashed into 128 dims (same words → close vectors).
 * - judge: fixed answers. yes_no → yes 0.9 / no 0.1; choice → the first option gets 1.
 */
import type { EmbeddingPort, JudgeAnswer, JudgePort, JudgeQuestion } from '@matemind/protocol/v2'

export const DRILL_EMBED_DIMS = 128

export const drillEmbeddings: EmbeddingPort = {
    async embed(texts: string[]): Promise<Float32Array[]> {
        return texts.map((t) => {
            const v = new Float32Array(DRILL_EMBED_DIMS)
            const s = t.toLowerCase()
            for (let i = 0; i < s.length - 1; i++) {
                let h = 2166136261
                for (const c of s.slice(i, i + 2)) h = Math.imul(h ^ c.charCodeAt(0), 16777619)
                v[(h >>> 0) % DRILL_EMBED_DIMS]! += 1
            }
            let n = 0
            for (const x of v) n += x * x
            n = Math.sqrt(n) || 1
            for (let i = 0; i < v.length; i++) v[i] = v[i]! / n
            return v
        })
    },
}

export const drillJudge: JudgePort = {
    async ask(questions: JudgeQuestion[]): Promise<JudgeAnswer[]> {
        return questions.map((q) => {
            if (q.type === 'yes_no') return { id: q.id, probabilities: { yes: 0.9, no: 0.1 } }
            const keys = Object.keys(q.options)
            return { id: q.id, probabilities: Object.fromEntries(keys.map((k, i) => [k, i === 0 ? 1 : 0])) }
        })
    },
}
