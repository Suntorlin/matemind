/**
 * What a question of ask_user lacks for somebody who sees only its card: a line of background, or the picture it is about. A hint beside the card, which stands already: nobody is held up by it, and a wrong hint costs the employee one line to read.
 *
 * Only ask_user. The result of report_create is written by the CLI (reportLayoutHints in cli/src/mcp/matemindMcpTools.ts), so a hint there comes with
 * the next start of the runner. How short a question of a report is says nothing: most short ones are clear.
 */
import type { V2Kernel } from '../kernel/ports'
import { headOf } from './asks'
import { parseOption } from './decide'
import { isHouse, sentencesOf } from './plain'
import { tableExists } from './util'

/** What one has to see to judge it. Not 截图: 「先给你看截图」 is a promise. */
const LOOKS = /画面|配色|色调|封面|首图|海报|配图|主图|底图|插画|排版|版式|布局|图标|字体|界面|质感|画风|样式/
const JUDGES = /用哪|选哪|哪(?:一)?[张版个套款种]|可以吗|行吗|行不行|好不好|怎么样|对不对|对吗|定稿|满意|喜欢|照这|按这|要不要加/
const PICTURE = /!\[[^\]]*\]\(|https?:\/\/|asset:\/\//

type Input = { question: string; options: { label: string }[] }
/** 「#12」 or 「主会话」 in the question, or in the two sentences that stand on the card (plain.ts). */
const unread = (question: string, rest: string) => isHouse(question) || sentencesOf(rest).slice(0, 2).some(isHouse)
/** seen: the user can open a report of the same item that has pictures. */
export function lacksOf(input: Input, seen: boolean): ('picture' | 'background' | 'plain')[] {
    const { question, rest } = headOf(input.question), labels = input.options.map((o) => o.label), all = [input.question, ...labels].join('\n')
    // The remark behind an option (「代价：…」) is background too.
    const remarks = labels.some((l) => parseOption(l).why || /[(（][^)）]{4,}/.test(l))
    return [
        ...(!seen && LOOKS.test(question.replace(/[(（][^)）]*[)）]/g, '')) && JUDGES.test(question) && !PICTURE.test(all) ? ['picture' as const] : []),
        ...(!rest && !remarks && question.length <= 30 ? ['background' as const] : []),
        ...(unread(question, rest) ? ['plain' as const] : []),
    ]
}

/** A report of these lines that shows something. One without text is a web page of its own. */
export function hasPictures(kernel: V2Kernel, lineIds: string[]): boolean {
    if (!tableExists(kernel, 'reports')) return false
    const l = JSON.stringify(lineIds)
    return kernel.db.query(`SELECT 1 FROM reports WHERE (id IN (SELECT report_id FROM deliveries WHERE line_id IN (SELECT value FROM json_each(?1))) OR session_id IN (SELECT session_id FROM line_bindings WHERE line_id IN (SELECT value FROM json_each(?1))))
        AND (markdown LIKE '%![%' OR markdown = '') LIMIT 1`).get(l) !== null
}

const SAYS = { picture: '没有图：题里要他看样子，但题面没有图，这件事里也没有带图的报告', background: '没有背景：他只看到这一句，不知道在说哪件事、为什么现在要定', plain: '题目或背景的前两句有编号或内部说法（例如 #12、主会话、preview）。卡上先只显示两句，其余收在「详细」里：这几句换成他的话，写清要定的是什么、选了会怎样；编号和安排放到后面。选了等于还同意什么，单独写一句「同意后…」' } as const
/** For the employee, under the answer of ask_user. Empty: nothing is missing. */
export function lackNote(kernel: V2Kernel, input: Input, lineIds: string[]): string {
    const lacks = lacksOf(input, false), left = lacks.includes('picture') && hasPictures(kernel, lineIds) ? lacks.filter((x) => x !== 'picture') : lacks
    if (!left.length) return ''
    return `「${headOf(input.question).question.slice(0, 60)}」这题他可能看不懂。${left.map((x) => SAYS[x]).join('；')}。改好再问一次（背景写进 context，图放进报告再给链接），再问时系统会告诉你怎么把旧的并进新题。确实不用补，就不管这条。`
}
