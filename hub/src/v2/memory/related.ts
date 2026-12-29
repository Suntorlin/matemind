/**
 * The few notes that may matter for the thing at hand. By words, with words that mean the same: no
 * model and no paid call. That finds more than the plain search and more than a small local embedding model,
 * but about half of what it brings may not fit. So they come as a hint to check, at most three, and only beside the rules: no word of the user depends on this.
 */
import type { StoredEntry } from './store'

export const RELATED = { most: 3, enough: 4, own: 3, readFrom: 500 } as const

/** Said one way, written down another. Half the weight of the word itself. */
const SAME: readonly (readonly string[])[] = [
    ['卡', '慢', '性能', '负载', '加载', '延迟', '内存', 'cpu'], ['支付', '付款', '收款', 'stripe'], ['流量', '访客', 'plausible', 'amplitude'], ['手册', '工作台'],
    ['归档', '关闭', '重启', '事项'], ['顶部', '状态栏', 'pwa'], ['达人', '创作者', '访谈'],
    ['分配', '分派', '分发', '换人'], ['硬盘', '磁盘', '缓存'], ['供应商', '上架'], ['竞品', '跟进', '方向'], ['抖音', 'tiktok', '小红书'], ['草稿', '登录'],
    ['链接', '分享', '恢复'], ['点击', '按钮', '卡住'], ['附件', '上传'], ['时差', '时区', '小时'], ['定时', '每小时', '重复'],
    ['youtube', '频道'], ['网站', '部署', '上线']
]
/** Words that any thing can have. */
const COMMON = /^(?:这个|那个|这里|那里|可以|我们|你们|他们|现在|感觉|觉得|一下|看下|看看|有点|没有|不是|还是|什么|怎么|为什么|是否|特别|最近|之前|之后|今天|需要|支持|问题|情况|时候|所有|自己|能不能|https?|www|com|the|and|for|you|your|this|that|with|用户|员工|报告|页面|工作|内容|功能|处理|直接|一直|就是|其实|这种)$/i
const cutter = new Intl.Segmenter('zh', { granularity: 'word' })

export const wordsOf = (text: string): string[] => [...new Set([...cutter.segment(text.toLowerCase())].filter((part) => part.isWordLike).map((part) => part.segment)
    .filter((word) => (/[a-z]/.test(word) ? word.length >= 3 : word.length >= 2) && !COMMON.test(word) && !/^\d+$/.test(word)))]

/** What the thing is about, without addresses and ids. Of an address of ours the name is kept. */
export const aboutOf = (title: string | null, brief: string | null): string => `${title ?? ''} ${(brief ?? '').replace(/【新版说明】[^\n]*/g, ' ').split(/【背景】|\nAttachments:/)[0]!}`
    .replace(/https?:\/\/([^\s/]+)\S*/g, ' $1 ').replace(/([a-z0-9-]+)\.(?:com|cn|ai|dev|net)\b/gi, '$1').replace(/[A-Za-z0-9_-]{25,}/g, ' ').replace(/\s+/g, ' ').trim().slice(0, RELATED.readFrom)

export function relatedTo(about: string, pool: readonly StoredEntry[], employee: string | undefined): StoredEntry[] {
    const said = wordsOf(about), texts = pool.map((entry) => entry.text.toLowerCase())
    if (!said.length) return []
    const rare = (word: string) => { const n = texts.filter((text) => text.includes(word)).length; return n ? Math.log(1 + pool.length / n) : 0 }
    const same = [...new Set(SAME.filter((group) => group.some((word) => said.some((one) => one.includes(word) || word.includes(one)))).flat())].filter((word) => !said.includes(word))
    const weights = [...said.map((word) => [word, rare(word)] as const), ...same.map((word) => [word, rare(word) / 2] as const)].filter(([, weight]) => weight > 0)
    return pool.map((entry, i) => ({ entry, score: weights.reduce((sum, [word, weight]) => sum + (texts[i]!.includes(word) ? weight : 0), 0) / Math.sqrt(1 + entry.text.length / 200) * (employee && entry.coordinates.employee === employee ? RELATED.own : 1) }))
        .filter(({ score }) => score >= RELATED.enough).sort((a, b) => b.score - a.score || a.entry.id.localeCompare(b.entry.id)).slice(0, RELATED.most).map(({ entry }) => entry)
}
