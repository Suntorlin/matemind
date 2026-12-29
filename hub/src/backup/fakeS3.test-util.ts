/** An S3 storage in memory for the tests: signed requests (checked), list, multipart, and the ways a real one fails. */
import { createHash, createHmac, randomUUID } from 'node:crypto'

const hex = (key: string | Buffer, text: string) => createHmac('sha256', key).update(text).digest()
const enc = (s: string) => encodeURIComponent(s).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`)
const xml = (status: number, body: string) => new Response(`<?xml version="1.0" encoding="UTF-8"?>${body}`, { status, headers: { 'content-type': 'application/xml' } })
const fail = (status: number, code: string) => xml(status, `<Error><Code>${code}</Code><Message>${code}</Message></Error>`)

export class FakeS3 {
    readonly objects = new Map<string, Uint8Array>()
    /** Every request that came, as "PUT files/ab/…". */
    readonly log: string[] = []
    /** The next requests that match are refused with this answer. 0: the answer stops in the middle. */
    readonly faults: { match: RegExp; status: number; code?: string; times: number }[] = []
    readOnly = false
    /** Milliseconds before each answer. */
    delay = 0
    private readonly parts = new Map<string, Map<number, Uint8Array>>()
    private server: ReturnType<typeof Bun.serve>
    readonly port: number

    constructor(readonly accessKeyId = 'AKTESTTESTTEST1234', readonly secretAccessKey = 'secret/for+tests', readonly bucket = 'my-backup', port = 0) {
        this.server = this.listen(port)
        this.port = this.server.port!
    }

    get endpoint(): string { return `http://127.0.0.1:${this.port}` }
    count(match: RegExp): number { return this.log.filter((l) => match.test(l)).length }
    keys(prefix = ''): string[] { return [...this.objects.keys()].filter((k) => k.startsWith(prefix)).sort() }
    offline(): void { this.server.stop(true) }
    online(): void { this.server = this.listen(this.port) }
    stop(): void { this.server.stop(true) }

    private listen(port: number) {
        return Bun.serve({ port, hostname: '127.0.0.1', maxRequestBodySize: 1 << 30, fetch: (req) => this.answer(req) })
    }

    private signedRight(req: Request, url: URL): string | null {
        const m = /^AWS4-HMAC-SHA256 Credential=([^/]+)\/(\d{8})\/([^/]+)\/s3\/aws4_request, ?SignedHeaders=([^,]+), ?Signature=([0-9a-f]+)$/.exec(req.headers.get('authorization') ?? '')
        if (!m) return 'AccessDenied'
        const [, id, date, region, signed, signature] = m as unknown as string[]
        if (id !== this.accessKeyId) return 'InvalidAccessKeyId'
        const query = [...url.searchParams].map(([k, v]) => `${enc(k)}=${enc(v)}`).sort().join('&')
        const headers = signed!.split(';').map((h) => `${h}:${(req.headers.get(h) ?? '').trim()}\n`).join('')
        const canonical = [req.method, url.pathname, query, headers, signed, req.headers.get('x-amz-content-sha256')].join('\n')
        const scope = `${date}/${region}/s3/aws4_request`
        const text = ['AWS4-HMAC-SHA256', req.headers.get('x-amz-date'), scope, createHash('sha256').update(canonical).digest('hex')].join('\n')
        const key = hex(hex(hex(hex(`AWS4${this.secretAccessKey}`, date!), region!), 's3'), 'aws4_request')
        return hex(key, text).toString('hex') === signature ? null : 'SignatureDoesNotMatch'
    }

    private async answer(req: Request): Promise<Response> {
        const url = new URL(req.url), path = decodeURIComponent(url.pathname).slice(1), slash = path.indexOf('/')
        const bucket = slash < 0 ? path : path.slice(0, slash), key = slash < 0 ? '' : path.slice(slash + 1), q = url.searchParams
        const line = `${req.method} ${key || `?${q.get('prefix') ?? ''}`}`
        this.log.push(line)
        if (this.delay) await Bun.sleep(this.delay)
        const fault = this.faults.find((f) => f.times > 0 && f.match.test(line))
        if (fault) {
            fault.times -= 1
            await req.arrayBuffer().catch(() => undefined)
            const body = fault.status === 0 ? this.objects.get(key) : undefined
            if (body) {
                let sent = false
                return new Response(new ReadableStream({ async pull(c) { if (sent) { await Bun.sleep(20); c.close() } else { sent = true; c.enqueue(body.slice(0, body.length >> 1)) } } }), { headers: { 'content-length': String(body.length) } })
            }
            return fail(fault.status, fault.code ?? 'InternalError')
        }
        const bad = this.signedRight(req, url)
        if (bad) return fail(403, bad)
        if (bucket !== this.bucket) return fail(404, 'NoSuchBucket')
        if (this.readOnly && req.method !== 'GET' && req.method !== 'HEAD') return fail(403, 'AccessDenied')
        if (req.method === 'GET' && !key) return this.list(q)
        if (req.method === 'POST' && q.has('uploads')) {
            const id = randomUUID()
            this.parts.set(id, new Map())
            return xml(200, `<InitiateMultipartUploadResult><Bucket>${bucket}</Bucket><Key>${key}</Key><UploadId>${id}</UploadId></InitiateMultipartUploadResult>`)
        }
        if (req.method === 'PUT') {
            const body = new Uint8Array(await req.arrayBuffer()), id = q.get('uploadId'), etag = `"${createHash('md5').update(body).digest('hex')}"`
            if (id) this.parts.get(id)!.set(Number(q.get('partNumber')), body); else this.objects.set(key, body)
            return new Response(null, { status: 200, headers: { etag } })
        }
        if (req.method === 'POST' && q.has('uploadId')) {
            const parts = this.parts.get(q.get('uploadId')!)!
            this.objects.set(key, new Uint8Array(Buffer.concat([...parts].sort((a, b) => a[0] - b[0]).map((p) => p[1]))))
            return xml(200, `<CompleteMultipartUploadResult><Key>${key}</Key><ETag>"x"</ETag></CompleteMultipartUploadResult>`)
        }
        if (req.method === 'DELETE') { this.objects.delete(key); return new Response(null, { status: 204 }) }
        const found = this.objects.get(key)
        if (!found) return req.method === 'HEAD' ? new Response(null, { status: 404 }) : fail(404, 'NoSuchKey')
        return new Response(req.method === 'HEAD' ? null : (found as Uint8Array<ArrayBuffer>), { headers: { 'content-length': String(found.length), etag: '"x"' } })
    }

    private list(q: URLSearchParams): Response {
        const max = Math.min(Number(q.get('max-keys') ?? 1000), 1000), after = q.get('continuation-token') ?? ''
        const all = this.keys(q.get('prefix') ?? '').filter((k) => k > after), page = all.slice(0, max), more = all.length > max
        return xml(200, `<ListBucketResult><Name>${this.bucket}</Name><Prefix>${q.get('prefix') ?? ''}</Prefix><KeyCount>${page.length}</KeyCount><MaxKeys>${max}</MaxKeys><IsTruncated>${more}</IsTruncated>${more ? `<NextContinuationToken>${page.at(-1)}</NextContinuationToken>` : ''}${page.map((k) => `<Contents><Key>${k}</Key><LastModified>2026-01-01T00:00:00.000Z</LastModified><ETag>"x"</ETag><Size>${this.objects.get(k)!.length}</Size><StorageClass>STANDARD</StorageClass></Contents>`).join('')}</ListBucketResult>`)
    }
}
