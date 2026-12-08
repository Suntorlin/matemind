import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { trimIdent } from '@/utils/trimIdent'
import { logger } from '@/ui/logger'

/**
 * AI 腔：模型写中文时的套路句式。三层用法：
 * 1. AI_TONE_RULES：常驻系统提示，约 400 字，每次请求都带。
 * 2. AI_TONE_GUIDE：完整指南，写到 MATEMIND_HOME 下，写长文前才读。
 * 3. checkAiTone：report_create / report_update 发布后扫正文，命中就在工具结果里提示改写。
 *
 * 规则改编自 SpaceZephyr/build-your-harness 的《AI 腔黑名单》（MIT），
 * 删掉了只适合旅行口播的条目和技术写作里常用的词，避免误伤。
 */

const GUIDE_RELATIVE_PATH = join('writing', 'ai-tone-guide.md')

export function buildAiToneRules(guidePath: string): string {
    return trimIdent(`
        <writing-rules>
        写给人看的中文（回复、报告、文案、口播稿、PR 描述）避开 AI 腔：
        - 开头直接给结论或场景，不复述任务，不报幕（"下面我将从三个方面……"）。
        - 不写"不是 A，而是 B""表面 X，本质 Y"这类翻转句，直接说结论。
        - 不凑三连排比、对仗短句。长句短句混着写。
        - 段尾不加升华金句，结尾不把前文要点再排一遍。
        - 同一个口头禅（"说实话""最关键的是"）全文最多两次。
        - 不用夸张词和公文词：颠覆、王炸、降维打击、至关重要、赋能、奠定坚实基础。
        - 不用套话：值得注意的是、综上所述、希望对你有帮助、随着……的发展。
        - 数字只给读者用得上的精度，不搬百科里的小数和典故。
        写文章、口播稿、营销文案或报告正文这类长文前，先读 ${guidePath}。
        </writing-rules>
    `)
}

export const AI_TONE_GUIDE = trimIdent(`
    # AI 腔指南

    写给人看的长文前读一遍。report_create / report_update 发布后，Matemind 会按本文末尾的规则扫正文，命中会在工具结果里列出来。

    规则改编自 SpaceZephyr/build-your-harness 的《AI 腔黑名单》（MIT 许可）。

    ## 八类 AI 腔

    ### 1. 自我指挥式开场
    第一句把收到的指令念给读者听。
    - ❌ 本文将从技术、成本、体验三个维度，带你逐一盘点。
    - ✅ 三个方案里，B 最便宜，接入也最快。

    ### 2. 三连排比与对仗
    把原因、特点压成三个字数相近的短句，或冒号后接三个比喻。
    - ❌ 界面极简，交互丝滑，生态完善。
    - ✅ 界面干净，用着顺手，插件也多。
    改法：打散成大白话，或者删成两项。

    ### 3. 填表式循环
    列举多个对象时，每段都按"序号加参数、一句介绍、一句固定动作"的格式写，像逐行念表格。
    改法：按读者关心的差异重新组织，相同的部分合并写一次。

    ### 4. 口头禅复读
    为了显得口语化，挑一个短句当固定槽位反复套。
    - ❌ 两分钟的稿子里用了四次"最核心的是"。
    改法：同一个说法最多两次，其余换成具体内容或直接删掉。

    ### 5. 翻转句和破折号
    每隔两段来一次"不是 A 而是 B"假装深刻；每段都靠破折号接半句解释制造停顿。
    - ❌ 问题不在模型，而在提示词。
    - ✅ 问题出在提示词：同一个模型换了提示词就过了。
    改法：直接说结论，再给证据。

    ### 6. 段尾升华
    每段结尾拧出一句道理；文章结尾把前文的细节排队点名。
    - ❌ 这才是工程化的真正价值。
    改法：事实讲完就停。

    ### 7. 用力过猛
    要求"有人味"后走到另一个极端：武侠腔动词、脑补读者反应、强行拔高意义。
    - ❌ 看完直接倒吸一口凉气。这是降维打击。
    改法：写实际发生了什么、数字是多少。

    ### 8. 伪精确与断句
    为了凑短句砍掉助词，读着拗口；搬无关的小数和名人典故。
    - ❌ 延迟 1.2734 秒。
    - ✅ 延迟 1.3 秒左右。

    ## 自查
    1. 第一句是不是结论或具体场景？
    2. 删掉每段最后一句，意思少了没有？没少就删。
    3. 有没有哪个词组出现三次以上？
    4. 读一遍，像不像你会对同事说的话？

    ## 自动扫描的规则
    字面词（命中即提示）：${'{LITERALS}'}

    复读词（同一篇出现三次以上提示）：${'{REPEATS}'}

    句式（正则）：
    ${'{PATTERNS}'}

    代码块、行内代码和带 ❌ 或"反例"的行不扫。
`)

type AiToneRule =
    | { kind: 'literal'; text: string }
    | { kind: 'repeat'; text: string }
    | { kind: 'pattern'; pattern: RegExp; label: string }

const LITERALS = [
    '众所周知', '不言而喻', '毋庸置疑', '不可否认', '显而易见', '不难看出',
    '值得注意的是', '值得一提的是', '综上所述', '总而言之', '归根结底',
    '从某种意义上说', '某种程度上来说', '背后的逻辑是', '底层逻辑是',
    '本文将从', '接下来我将', '带你逐一盘点', '让我们一起', '如上文所述', '需要澄清的是',
    '希望对你有所帮助', '希望对你有帮助', '希望对大家有帮助', '希望能帮到你',
    '在当今数字化时代', '随着科技的发展', '随着AI的发展', '随着技术的进步',
    '颠覆认知', '堪称王炸', '王炸级', '史诗级', '降维打击', '直接封神', '倒吸一口凉气',
    '至关重要', '极其重要', '非常非常', '重头戏来了', '笔者', '共勉', '一起加油'
]

const REPEATS = [
    '最核心的是', '最关键的是', '说实话', '老实讲', '不得不说',
    '说白了', '简单来说', '换句话说', '这意味着', '本质上'
]

const PATTERNS: Array<{ pattern: RegExp; label: string }> = [
    { pattern: /(?:不是|并非)[^，。；！？\n]{1,15}[，,]\s*而是/g, label: '"不是 A，而是 B"翻转句：直接说结论' },
    { pattern: /不在[^，。；！？\n]{1,15}[，,]\s*而在/g, label: '"不在 A，而在 B"翻转句：直接说结论' },
    { pattern: /这并不(?:是|意味着|代表)[^。；\n]{1,25}[。，,]\s*(?:而是|真正)/g, label: '"这并不意味着 A，而是 B"翻转句：直接说结论' },
    { pattern: /表面(?:上|看|上看)[^。；\n]{1,20}(?:本质上|实际上|实则|骨子里)/g, label: '"表面 X，本质 Y"假深刻：直接写实际情况' },
    { pattern: /这才是[^，。；\n]{2,12}的(?:关键|核心|胜负手|真正价值|分水岭)/g, label: '段尾金句：事实讲完就停' },
    { pattern: /[，,]\s*(?:从而|进而)(?:实现|构建|打造|赋能|确保|彰显)/g, label: '"从而实现"尾巴：事实讲完直接句号' },
    { pattern: /为[^，。；\n]{2,15}(?:奠定了坚实基础|注入了新的活力|提供了有力支撑)/g, label: '公文式价值尾巴：删掉' },
    { pattern: /(?:充当|扮演)着[^，。；\n]{1,12}的角色/g, label: '"扮演着……的角色"：直接用"是"' },
    { pattern: /(?:本文|今天|接下来|下面)(?:我|我们)?(?:将|会)?(?:从|围绕)[^。；\n]{2,25}(?:维度|方面|层面|角度)/g, label: '报幕式开场：第一句直接给结论' },
    { pattern: /很多人以为[^。；\n]{2,18}[，,]\s*其实/g, label: '"很多人以为 X，其实 Y"假靶子：直接写对比' },
    { pattern: /\bdelv(?:e|es|ing)\b/gi, label: '"delve"：换成 look at / dig into，或删掉' },
    { pattern: /\bit(?:'|’)?s worth noting that\b/gi, label: '"It\'s worth noting that"：删掉，直接说' },
    { pattern: /\bin today(?:'|’)?s fast-paced\b/gi, label: '"In today\'s fast-paced …"：删掉' }
]

const RULES: AiToneRule[] = [
    ...LITERALS.map((text) => ({ kind: 'literal' as const, text })),
    ...REPEATS.map((text) => ({ kind: 'repeat' as const, text })),
    ...PATTERNS.map(({ pattern, label }) => ({ kind: 'pattern' as const, pattern, label }))
]

export function renderAiToneGuide(): string {
    return AI_TONE_GUIDE
        .replace('{LITERALS}', LITERALS.join('、'))
        .replace('{REPEATS}', REPEATS.join('、'))
        .replace('{PATTERNS}', PATTERNS.map(({ label }) => `- ${label}`).join('\n'))
}

/** Writes the guide under MATEMIND_HOME when it is missing or stale, and returns its path. */
export function ensureAiToneGuideFile(matemindHome: string): string | null {
    const filepath = join(matemindHome, GUIDE_RELATIVE_PATH)
    try {
        const content = `${renderAiToneGuide()}\n`
        if (existsSync(filepath) && readFileSync(filepath, 'utf-8') === content) {
            return filepath
        }
        mkdirSync(dirname(filepath), { recursive: true })
        writeFileSync(filepath, content, 'utf-8')
        return filepath
    } catch (error) {
        logger.debug('[ai-tone] failed to write the guide', error)
        return null
    }
}

export type AiToneHit = {
    label: string
    count: number
    excerpt: string
}

/** Code, and lines that quote a bad example on purpose, are not prose the reader gets. */
function proseOf(text: string): string {
    return text
        .replace(/<(script|style|pre|code)\b[^>]*>[\s\S]*?<\/\1>/gi, ' ')
        .replace(/<[^>]+>/g, ' ')
        .replace(/```[\s\S]*?```/g, ' ')
        .replace(/`[^`\n]*`/g, ' ')
        .split('\n')
        .filter((line) => !line.includes('❌') && !line.includes('反例'))
        .join('\n')
}

function excerptAround(text: string, index: number, length: number): string {
    const start = Math.max(0, index - 12)
    const end = Math.min(text.length, index + length + 12)
    const body = text.slice(start, end).replace(/\s+/g, ' ').trim()
    return `${start > 0 ? '…' : ''}${body}${end < text.length ? '…' : ''}`
}

export function checkAiTone(text: string): AiToneHit[] {
    const prose = proseOf(text)
    if (!prose.trim()) return []
    const hits: AiToneHit[] = []
    for (const rule of RULES) {
        if (rule.kind === 'pattern') {
            const matches = [...prose.matchAll(rule.pattern)]
            if (matches.length > 0) {
                const first = matches[0]!
                hits.push({ label: rule.label, count: matches.length, excerpt: excerptAround(prose, first.index ?? 0, first[0].length) })
            }
            continue
        }
        const count = prose.split(rule.text).length - 1
        const threshold = rule.kind === 'repeat' ? 3 : 1
        if (count >= threshold) {
            const label = rule.kind === 'repeat'
                ? `"${rule.text}"出现 ${count} 次：最多留两次`
                : `"${rule.text}"：删掉或换成具体内容`
            hits.push({ label, count, excerpt: excerptAround(prose, prose.indexOf(rule.text), rule.text.length) })
        }
    }
    return hits
}

const MAX_LISTED_HITS = 10

/** The line appended to a report tool result; empty when the text is clean. */
export function formatAiToneNotice(hits: AiToneHit[], reportId?: string): string {
    if (hits.length === 0) return ''
    const listed = hits.slice(0, MAX_LISTED_HITS).map((hit) => `- ${hit.label}（${hit.excerpt}）`)
    const more = hits.length > MAX_LISTED_HITS ? [`- 另有 ${hits.length - MAX_LISTED_HITS} 处`] : []
    const target = reportId ? `report_update（report_id ${reportId}）` : 'report_update'
    return [
        '',
        `AI 腔检查：正文有 ${hits.length} 处 AI 腔。确实是 AI 腔就改写，再用 ${target} 更新；引用原文或必要的说法可以保留。`,
        ...listed,
        ...more
    ].join('\n')
}
