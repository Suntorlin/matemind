import { langAlias } from '@/lib/langAlias'

export const MAX_COPYABLE_FILE_BYTES = 1_000_000
const IMAGE_MIME: Record<string, string> = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', bmp: 'image/bmp', avif: 'image/avif', ico: 'image/x-icon' }

export const fileNameOf = (path: string) => path.replace(/\\/g, '/').split('/').filter(Boolean).pop() ?? path
export const folderOf = (path: string) => path.replace(/\\/g, '/').split('/').slice(0, -1).join('/')

function extensionOf(path: string): string | null {
    const name = fileNameOf(path), dot = name.lastIndexOf('.')
    return dot <= 0 || dot === name.length - 1 ? null : name.slice(dot + 1).toLowerCase()
}
export const imageMimeOf = (path: string) => IMAGE_MIME[extensionOf(path) ?? ''] ?? null
export const languageOf = (path: string) => { const e = extensionOf(path); return e ? langAlias[e] ?? e : undefined }
/** The diff viewer has its own names for some languages. */
export const diffLanguageOf = (path: string) => { const l = languageOf(path); return l ? { shellscript: 'bash', make: 'makefile' }[l] ?? l : 'plaintext' }

export function bytesOf(base64: string): Uint8Array<ArrayBuffer> {
    const binary = atob(base64), bytes = new Uint8Array(new ArrayBuffer(binary.length))
    for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i)
    return bytes
}

export function isBinary(content: string): boolean {
    if (content.includes('\0')) return true
    let odd = 0
    for (let i = 0; i < content.length; i += 1) { const c = content.charCodeAt(i); if (c < 32 && c !== 9 && c !== 10 && c !== 13) odd += 1 }
    return content.length > 0 && odd / content.length > 0.1
}

/** Git reads only what is in the folder of the session. */
export function isOutsideFolder(path: string): boolean {
    const p = path.replace(/\\/g, '/')
    return p.startsWith('/') || /^[A-Za-z]:\//.test(p) || p === '..' || p.startsWith('../') || p.includes('/../')
}

/** The machine answers in English and with codes. off: nobody is there to answer. Null: no words for it. */
export function plainReason(message: string): { off: true } | { off?: false; text: string } {
    const says = (text: string) => ({ text })
    if (/RPC (handler|socket)|CLI (is not connected|disconnected)|inactive|session path not available/i.test(message)) return { off: true }
    if (/not a git repository/i.test(message)) return says('这个文件夹没有用 Git，没有改动可看')
    if (/ENOENT|no such file|failed to access/i.test(message)) return says('这个文件已经删掉或者改名了')
    if (/EACCES|EPERM|access denied/i.test(message)) return says('这台机器不让读它')
    if (/YOLO/i.test(message)) return says('它在员工的工作文件夹外面，不能看')
    if (/larger than|too large/i.test(message)) return says('文件太大，这里打不开，可以下载')
    if (/not a regular file/i.test(message)) return says('它不是一个文件')
    if (/timed? ?out/i.test(message)) return says('机器没有回应，再试一次')
    if (/too many terminals/i.test(message)) return says('开着的终端太多了，先关掉别处的')
    if (/token|unauthori[sz]ed|forbidden/i.test(message)) return says('登录过期了，刷新页面再试')
    return says(/[一-鿿]/.test(message) ? message : '机器没说清楚原因')
}
