/** A complete spoken integer expression only. Never evaluate JS, extract
 * numbers from work records, or reuse a model's guess as the previous value. */
export type Calculation = { formula: string; text: string; value?: number }

function integer(raw: string): number | undefined {
    const sign = /^[-负]/.test(raw) ? -1 : 1
    const s = raw.replace(/^[-负]/, '').replace(/两/g, '二').replace(/〇/g, '零')
    if (/^\d{1,7}$/.test(s)) return sign * Number(s)
    const digit = (c: string) => '零一二三四五六七八九'.indexOf(c)
    if (/^[零一二三四五六七八九]{1,7}$/.test(s)) return sign * Number([...s].map(digit).join(''))
    // Units must descend. Reject ambiguous shorthand such as 二百五.
    if (!s || !/^[一二三四五六七八九十百千零]+$/.test(s)) return
    let result = 0
    let last = 10_000
    let pending: number | undefined
    let gap = false
    for (const c of s) {
        const d = digit(c)
        if (d === 0 && pending === undefined && result && !gap) { gap = true; continue }
        if (d > 0 && pending === undefined) { pending = d; continue }
        const unit = c === '千' ? 1000 : c === '百' ? 100 : c === '十' ? 10 : 0
        if (!unit || unit >= last || (result && (unit * 10 < last) !== gap)) return
        if (pending === undefined && (result || unit !== 10)) return
        result += (pending ?? 1) * unit
        last = unit
        pending = undefined
        gap = false
    }
    if (pending === undefined ? gap : (last > 10) !== gap) return
    return sign * (result + (pending ?? 0))
}

export function calculate(input: string, previous?: Calculation): Calculation | undefined {
    const q = input.trim().replace(/\s+/g, '')
        .replace(/^(?:小哈[，,]?)?(?:请)?(?:帮我)?(?:算一下|计算|算算|算一算)?[，,]?/, '')
        .replace(/[。？！?!]+$/, '')
        .replace(/[，,？?。]?(?:只|直|直接)(?:说|给|告诉我)(?:最后的?|最终的?)?(?:答案|结果)$/, '')
        .replace(/(?:等于多少|等于几|是多少|是几|等于|=)[？?]?$/, '')
    const parts = /^([负-]?[\d零〇一二两三四五六七八九十百千]+|(?:把|用)?刚才的?(?:答案|结果)|再)(加上?|减去?|乘以?|除以|[+×*÷/-])([负-]?[\d零〇一二两三四五六七八九十百千]+)$/.exec(q)
    if (!parts) return
    const [, lhs, op, rhs] = parts
    const a = /刚才|再/.test(lhs) ? previous?.value : integer(lhs)
    const b = integer(rhs)
    if (a === undefined || b === undefined) return
    const symbol = /加|\+/.test(op) ? '+' : /减|-/.test(op) ? '−' : /乘|×|\*/.test(op) ? '×' : '÷'
    const formula = a + ' ' + symbol + ' ' + (b < 0 ? '(' + b + ')' : b)
    if (symbol === '÷' && !b) return { formula, text: '除数不能为零。' }
    const result = symbol === '+' ? a + b : symbol === '−' ? a - b : symbol === '×' ? a * b : a / b
    if (!Number.isFinite(result) || Math.abs(result) > Number.MAX_SAFE_INTEGER) return
    const rounded = Number(result.toPrecision(12))
    if (!Number.isInteger(result) && result !== rounded) return { formula, text: '约等于 ' + rounded + '。' }
    return { formula, text: result + '。', value: Number.isSafeInteger(result) ? result : undefined }
}
