#!/usr/bin/env bun
/**
 * 小哈大脑的 Matemind 读写口。只连本机 Hub，用本机 CLI 凭据换一张短期登录。
 *
 *   bun scripts/companion-brain/hub.ts get /api/sessions
 *   bun scripts/companion-brain/hub.ts get /api/sessions/<id>/messages?limit=20
 *   bun scripts/companion-brain/hub.ts ask <sessionId> "进度怎样了？一句话回答。"
 *   bun scripts/companion-brain/hub.ts reply <sessionId> [afterSeq]
 *
 * 读：任意 GET /api/...。写：只有 ask，给一个在线会话发一句话。其余方法一律拒绝。
 * 输出是 JSON。会话正文很长，reply 只给出指定序号之后的助手文字。
 */
import { homedir } from 'node:os'
import { join } from 'node:path'

const settingsFile = process.env.MATEMIND_BRAIN_SETTINGS ?? join(homedir(), '.matemind', 'settings.json')
const port = Number(process.env.MATEMIND_BRAIN_HUB_PORT ?? 3006)

async function login(): Promise<string> {
    const settings = await Bun.file(settingsFile).json() as { cliApiToken?: string }
    if (!settings.cliApiToken) throw Error('No CLI credential on this machine')
    const response = await fetch(`http://127.0.0.1:${port}/api/auth`, {
        method: 'POST', headers: { 'content-type': 'application/json' }, redirect: 'error',
        body: JSON.stringify({ accessToken: settings.cliApiToken }), signal: AbortSignal.timeout(5000)
    })
    if (!response.ok) throw Error('Hub login failed: ' + response.status)
    return (await response.json() as { token: string }).token
}

async function call(path: string, init: RequestInit = {}) {
    if (!path.startsWith('/api/') || path.includes('..')) throw Error('Only /api/ paths')
    const response = await fetch(`http://127.0.0.1:${port}${path}`, {
        ...init, redirect: 'error', signal: AbortSignal.timeout(15000),
        headers: { ...init.headers as object, authorization: 'Bearer ' + await login(), 'content-type': 'application/json' }
    })
    const text = await response.text()
    if (!response.ok) throw Error(`${response.status} ${text.slice(0, 300)}`)
    return text ? JSON.parse(text) : {}
}

type Row = { seq: number; content?: { role?: string; content?: { type?: string; text?: string; data?: { type?: string; message?: { content?: { type?: string; text?: string }[] } } } } }

/** 只取助手说的话，跳过工具调用和工具结果。 */
export function assistantTexts(rows: Row[], after: number) {
    const out: { seq: number; text: string }[] = []
    let ready = false
    for (const row of [...rows].sort((a, b) => a.seq - b.seq)) {
        if (row.seq <= after) continue
        const body = row.content?.content
        if (body?.type === 'event' && (body.data as { type?: string } | undefined)?.type === 'ready') ready = true
        if (row.content?.role !== 'agent' || body?.type !== 'output' || body.data?.type !== 'assistant') continue
        for (const block of body.data.message?.content ?? []) {
            if (block.type === 'text' && block.text?.trim()) out.push({ seq: row.seq, text: block.text })
        }
    }
    return { texts: out, ready }
}

if (import.meta.main) {
    const [verb, target, extra] = process.argv.slice(2)
    try {
        if (verb === 'get' && target) {
            console.log(JSON.stringify(await call(target), null, 1))
        } else if (verb === 'ask' && target && extra) {
            if (!/^[A-Za-z0-9_-]{1,128}$/.test(target)) throw Error('Bad session id')
            const before = await call(`/api/sessions/${target}/messages?limit=1`) as { messages: Row[] }
            await call(`/api/sessions/${target}/messages`, { method: 'POST', body: JSON.stringify({ text: extra.slice(0, 4000) }) })
            console.log(JSON.stringify({ ok: true, afterSeq: before.messages.at(-1)?.seq ?? 0, next: `reply ${target} <afterSeq>` }))
        } else if (verb === 'reply' && target) {
            if (!/^[A-Za-z0-9_-]{1,128}$/.test(target)) throw Error('Bad session id')
            const page = await call(`/api/sessions/${target}/messages?limit=100`) as { messages: Row[] }
            console.log(JSON.stringify(assistantTexts(page.messages, Number(extra) || 0), null, 1))
        } else {
            console.error('Usage: get <path> | ask <sessionId> <text> | reply <sessionId> [afterSeq]')
            process.exit(2)
        }
    } catch (error) {
        console.error(error instanceof Error ? error.message : String(error))
        process.exit(1)
    }
}
