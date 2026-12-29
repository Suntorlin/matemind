/**
 * Bytes on their way, as plain async iterables. No streams of Node and no zlib streams here: with Bun 1.3.9 a chain of them
 * stood still about once in 13 copies of 250 MB, without an error (80 copies this way: never). Reading and writing a
 * file is synchronous, which is fine: only the backup process does it, never the hub.
 */
import { closeSync, openSync, readSync, writeSync } from 'node:fs'
import { zstdCompressSync, zstdDecompressSync } from 'node:zlib'
import { BackupError } from './errors'

export type Bytes = AsyncIterable<Uint8Array>
const BLOCK = 4 * 1024 * 1024

export async function* fileChunks(path: string, size = BLOCK): AsyncGenerator<Uint8Array> {
    const fd = openSync(path, 'r')
    try {
        for (;;) {
            const buf = new Uint8Array(size)
            let n = 0
            while (n < size) { const k = readSync(fd, buf, n, size - n, null); if (!k) break; n += k }
            if (n) yield n === size ? buf : buf.subarray(0, n)
            if (n < size) return
        }
    } finally { closeSync(fd) }
}

/** Into a new file that only the owner reads. */
export async function writeNew(path: string, from: Bytes): Promise<number> {
    const fd = openSync(path, 'wx', 0o600)
    let size = 0
    try {
        for await (const c of from) { for (let at = 0; at < c.length;) at += writeSync(fd, c, at); size += c.length }
    } finally { closeSync(fd) }
    return size
}

/** A web stream as an iterable. Leaving the loop early cancels it. */
export async function* chunksOf(stream: ReadableStream<Uint8Array>): AsyncGenerator<Uint8Array> {
    const reader = stream.getReader()
    try {
        for (;;) { const { done, value } = await reader.read(); if (done) return; yield value }
    } finally { await reader.cancel().catch(() => undefined) }
}

/** An iterable as a web stream, for age. failed: why the source itself broke off, if it did. */
export function webOf(source: Bytes): { stream: ReadableStream<Uint8Array<ArrayBuffer>>; failed: () => unknown } {
    const it = source[Symbol.asyncIterator]()
    let failed: unknown, left = false
    const stream = new ReadableStream<Uint8Array<ArrayBuffer>>({
        async pull(c) {
            try { const { done, value } = await it.next(); if (done) c.close(); else c.enqueue(value as Uint8Array<ArrayBuffer>) } catch (e) { if (!left) failed = e; c.error(e) }
        },
        // The reader gave up: what the source says after that is no cause.
        cancel() { left = true; void it.return?.().catch(() => undefined) },
    }, { highWaterMark: 0 })
    return { stream, failed: () => failed }
}

/** Takes exact numbers of bytes out of chunks of any size. */
class Taker {
    private parts: Uint8Array[] = []
    private have = 0
    private readonly it: AsyncIterator<Uint8Array>
    constructor(from: Bytes) { this.it = from[Symbol.asyncIterator]() }
    /** Fewer only at the end. */
    async take(n: number): Promise<Uint8Array> {
        while (this.have < n) { const { done, value } = await this.it.next(); if (done) break; this.parts.push(value); this.have += value.length }
        const all = this.parts.length === 1 ? this.parts[0]! : new Uint8Array(Buffer.concat(this.parts)), rest = all.subarray(n)
        this.parts = rest.length ? [rest] : []; this.have = rest.length
        return all.subarray(0, n)
    }
    async leave(): Promise<void> { await this.it.return?.() }
}

/*
 * zstd in blocks of 4 MB, each a frame of its own, and before each frame its size in a skippable frame. That is how pzstd
 * writes: `zstd -d` opens it as one file, and here a block can be opened without a decompressing stream.
 */
const MARK = 0x184d2a50
const HEAD = 12

export async function* zstd(from: Bytes): AsyncGenerator<Uint8Array> {
    const t = new Taker(from), tidy = tidyEvery()
    try {
        for (;;) {
            const block = await t.take(BLOCK)
            if (!block.length) return
            const frame = zstdCompressSync(block), head = Buffer.alloc(HEAD)
            head.writeUInt32LE(MARK, 0); head.writeUInt32LE(4, 4); head.writeUInt32LE(frame.length, 8)
            yield new Uint8Array(Buffer.concat([head, frame]))
            tidy(block.length)
            if (block.length < BLOCK) return
        }
    } finally { await t.leave() }
}

export async function* unzstd(from: Bytes): AsyncGenerator<Uint8Array> {
    const t = new Taker(from), tidy = tidyEvery(), bad = () => new BackupError('damaged', '备份的内容坏了')
    try {
        for (;;) {
            const head = Buffer.from(await t.take(HEAD))
            if (!head.length) return
            if (head.length < HEAD || head.readUInt32LE(0) !== MARK || head.readUInt32LE(4) !== 4) throw bad()
            const size = head.readUInt32LE(8), frame = await t.take(size)
            if (frame.length < size) throw bad()
            let block: Uint8Array
            try { block = zstdDecompressSync(frame, { maxOutputLength: BLOCK }) } catch { throw bad() }
            yield block
            tidy(block.length)
        }
    } finally { await t.leave() }
}

/** Counts the bytes that went through memory and cleans up after each 128 MB: without it thousands of files pile up as garbage. */
export function tidyEvery(limit = 128 * 1024 * 1024): (bytes: number) => void {
    let n = 0
    return (bytes) => { n += bytes; if (n >= limit) { n = 0; Bun.gc(true) } }
}
