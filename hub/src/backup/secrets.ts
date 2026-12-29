/**
 * Does a text have a key, a token or a password in it? For words that leave the machine in the clear. A hit is told by its
 * kind and its line, never by its value. It would rather hold back a text too many: that one stays in the encrypted backup.
 */
export interface Hit { kind: string; line: number }

const KINDS: [string, RegExp][] = [
    ['私钥', /-----BEGIN [A-Z ]*PRIVATE KEY(?: BLOCK)?-----|\bAGE-SECRET-KEY-1[0-9A-Z]{20,}/g],
    ['云服务的访问密钥', /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b|\bAIza[0-9A-Za-z_-]{35}|\bLTAI[0-9A-Za-z]{12,}/g],
    ['GitHub 或 GitLab 的令牌', /\bgh[pousr]_[A-Za-z0-9]{30,}|\bgithub_pat_[A-Za-z0-9_]{30,}|\bglpat-[A-Za-z0-9_-]{16,}/g],
    ['模型服务的密钥', /\bsk-(?:ant-|proj-|or-|svcacct-)?[A-Za-z0-9_-]{24,}|\bhf_[A-Za-z0-9]{30,}|\br8_[A-Za-z0-9]{30,}/g],
    ['收款服务的密钥', /\b(?:sk|rk)_live_[A-Za-z0-9]{16,}|\bwhsec_[A-Za-z0-9+/=]{20,}|\bshp(?:at|ss|ca)_[a-fA-F0-9]{24,}/g],
    ['聊天机器人的令牌', /\bxox[abeoprs]-[A-Za-z0-9-]{16,}|\b\d{8,10}:AA[A-Za-z0-9_-]{30,}|https:\/\/(?:hooks\.slack\.com\/services|(?:ptb\.|canary\.)?discord(?:app)?\.com\/api\/webhooks|open\.(?:feishu|larksuite)\.(?:cn|com)\/open-apis\/bot\/v2\/hook)\/[\w/-]{16,}/g],
    ['包仓库或工单的令牌', /\bnpm_[A-Za-z0-9]{30,}|\bpypi-[A-Za-z0-9_-]{40,}|\blin_(?:api|oauth)_[A-Za-z0-9]{30,}|\bntn_[A-Za-z0-9]{30,}/g],
    ['登录令牌', /\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}|\b(?:bearer|basic)\s+(?=[A-Za-z0-9._~+/=-]*\d)[A-Za-z0-9._~+/=-]{20,}/gi],
    ['带密码的网址', /\b[a-z][a-z0-9+.-]*:\/\/[^\s/:@"'`<>]{1,80}:[^\s/@"'`<>]{3,}@[\w.-]+/gi],
]
/** `password = …`, `API_KEY: "…"`, 「密码是 …」: the value decides whether it is a real one. */
const NAMED = /(?:\b[\w-]*(?:password|passwd|secret|api[_-]?key|access[_-]?key|private[_-]?key|auth[_-]?token|access[_-]?token|token)["'`]?\s*[:=]\s*|(?:密码|口令|密钥|令牌)\s*(?:是|为|[:：=])\s*)["'`]?([A-Za-z0-9!#$%^&*._~@+/=-]{8,})/gi
/** A place holder, a variable, a word, a path: not a value somebody could use. */
const looksReal = (v: string): boolean =>
    /\d/.test(v) && /[A-Za-z]/.test(v) && new Set(v).size >= 7 && !/^(?:process\.|env\.|\$|https?:|\/|~|\.)|example|placeholder|xxxx|your[_-]|redacted|changeme|\.\.\.|\*{3}|[({]/i.test(v)
    && !/^[a-z]+(?:[A-Z][a-z]+)+\d?$/.test(v) && !/^[\w-]+\.(?:ts|tsx|js|py|json|md|env|sh)\b/.test(v)
/** user:pass@ in a sample address. */
const sampleUrl = (u: string): boolean => /:\/\/[^/]*@(?:localhost|127\.0\.0\.1|[\w.-]*example\.(?:com|org|net))|:\/\/(?:user(?:name)?|用户):(?:pass(?:word|wd)?|密码)@|:(?:\*+|x{3,}|<[^>]*|\$\{?\w+\}?|\.{3})@/i.test(u)

export function secretsIn(text: string): Hit[] {
    const at: [string, number][] = []
    for (const [kind, re] of KINDS) for (const m of text.matchAll(re)) if (kind !== '带密码的网址' || !sampleUrl(m[0])) at.push([kind, m.index])
    for (const m of text.matchAll(NAMED)) if (looksReal(m[1]!)) at.push(['密码或令牌', m.index])
    const seen = new Set<string>()
    return at.sort((a, b) => a[1] - b[1]).flatMap(([kind, i]) => {
        const line = text.slice(0, i).split('\n').length, id = `${kind} ${line}`
        return seen.has(id) ? [] : (seen.add(id), [{ kind, line }])
    })
}
