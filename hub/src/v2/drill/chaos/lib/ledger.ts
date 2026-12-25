/**
 * Three independent append-only ledgers (plan §1). They never read the hub database.
 *  - send:   written by the drill client. Which logical message went to which recipient, what it expects back.
 *  - exec:   written by the fake runner after the write hits disk. received / start / side_effect / end / refused.
 *  - result: written by the drill client. What the sender actually got back: result, late result, notice.
 * Key = (msg, recipient). Each line is one JSON object, fsynced.
 */
import { appendFileSync, existsSync, fsyncSync, openSync, closeSync, readFileSync } from 'node:fs'

export type Expect = 'exec' | 'result'

export interface SendEntry {
    t: number
    msg: string
    recipient: string // line id of the recipient
    sender: string // line id of the sender, or 'user'
    kind: 'message' | 'ask' | 'tell' | 'brief'
    expect: Expect
}

export type ExecEv = 'received' | 'start' | 'side_effect' | 'end' | 'refused' | 'overlap'
export interface ExecEntry {
    t: number
    ev: ExecEv
    msg: string
    recipient: string
    sessionId: string
    roundId: string
    attemptId: string
}

export type ResultKind = 'result' | 'late_result' | 'notice_timeout' | 'notice_uncertain' | 'notice_failed'
export interface ResultEntry {
    t: number
    msg: string
    recipient: string // the line that the original message went to
    sender: string
    kind: ResultKind
    via: string // session id that saw it
}

export function appendJsonl(path: string, obj: unknown): void {
    appendFileSync(path, JSON.stringify(obj) + '\n')
    const fd = openSync(path, 'r')
    try {
        fsyncSync(fd)
    } finally {
        closeSync(fd)
    }
}

export function readJsonl<T>(path: string): T[] {
    if (!existsSync(path)) return []
    return readFileSync(path, 'utf8')
        .split('\n')
        .filter((l) => l.trim().length > 0)
        .map((l) => JSON.parse(l) as T)
}

export class Ledgers {
    constructor(public readonly dir: string) {}
    get sendPath() {
        return `${this.dir}/send.jsonl`
    }
    get execPath() {
        return `${this.dir}/exec.jsonl`
    }
    get resultPath() {
        return `${this.dir}/result.jsonl`
    }
    send(e: SendEntry) {
        appendJsonl(this.sendPath, e)
    }
    result(e: ResultEntry) {
        appendJsonl(this.resultPath, e)
    }
    readSend() {
        return readJsonl<SendEntry>(this.sendPath)
    }
    readExec() {
        return readJsonl<ExecEntry>(this.execPath)
    }
    readResult() {
        return readJsonl<ResultEntry>(this.resultPath)
    }
}
