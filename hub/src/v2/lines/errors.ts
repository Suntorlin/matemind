import type { Refusal, RefusalCode } from '@matemind/protocol/v2'

/** A refused scheduler call. Tools turn it into the uniform Refusal shape. */
export class LineRefusal extends Error {
    constructor(
        readonly code: RefusalCode,
        message: string,
        readonly next?: string,
    ) {
        super(message)
        this.name = 'LineRefusal'
    }

    toRefusal(): Refusal {
        return { ok: false, code: this.code, message: this.message, ...(this.next ? { next: this.next } : {}) }
    }
}

export function refuse(code: RefusalCode, message: string, next?: string): never {
    throw new LineRefusal(code, message, next)
}

/** The conversation of the line cannot be taken up right now. Nothing was started; the start is tried again. */
export class ResumeLater extends Error {
    constructor(why: string) {
        super(`暂时接不上原来的对话：${why}`)
        this.name = 'ResumeLater'
    }
}

/** Errors that say nothing about whether the runner built the session (timeout, broken link). */
export function spawnOutcomeUnknown(error: unknown): boolean {
    if (error instanceof ResumeLater) return false
    return /timed out|timeout|disconnect|socket (?:hang up|closed)|ECONNRESET|EPIPE|connection (?:closed|lost|reset)/i.test(String(error))
}
