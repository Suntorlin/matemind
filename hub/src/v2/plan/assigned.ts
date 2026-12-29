/**
 * Does the user give this whole thing to somebody, in plain words? 「给店面设计师做」「换成 Matemind」「交给 Matemind 去处理下这个菜单吧」.
 * Rules only, and narrow on purpose: a miss costs one question, a false hit takes the thing away from who has it. So it is no when they ask
 * (「为什么没让店面设计师做」), guess (「应该是店面设计师做吧」), set a condition, quote, compare, or give away one piece of it (「让店面设计师看一下」).
 */
import { mentions, refusedEmployees, type PlanEmployee } from './route'

const MAX = 120
const QUOTED = /「[^」]*」|『[^』]*』|《[^》]*》|“[^”]*”|"[^"\n]*"|^\s*>.*$/gm
const ASKS = /[？?]|[吗呢](?=[\s，,。！!]|$)|为什么|为啥|怎么|是不是|要不要|能不能|可不可以|有没有|好不好|行不行|还是说/
const DEPENDS = /如果|要是|假如|万一|的话|除非|以后|下次|之前|上次|刚才|已经|可能|也许|好像|应该|考虑|先|等.{0,12}(?:再|后)|(?:像|参考|比如|例如|说|写着|提到|回复)/
/** The one who has it goes on with a part of it. */
const SHARES = /你(?:继续|接着|来|只|负责|自己)/
const LEAD = '(?:那|就|还是|直接|请|麻烦|你|帮我|都|整件|(?:把)?(?:这[个件](?:事情?|活)?|它))*'
const DO = '(?:来|去)?(?:做|弄|处理|负责|接手?|接管|跟进?|管)'
const END = '(?:一?下)?(?:就行|就好|就可以)?[吧啊呀哈嘛]*'
const THIS = '(?:来|去)?(?:做|弄|处理|负责|接手?|跟进?|管|改|搞|完善|优化|修)(?:一?下)?(?:这[个件][^，,。]{0,6}?)?'
const SHAPES = [`${LEAD}给\\s*@?§\\s*${DO}`, `${LEAD}(?:交给|转给|换给|派给|换成|改成|改由|换)\\s*@?§\\s*${THIS}`, `${LEAD}(?:让|叫|请|由|该|归)\\s*@?§\\s*${DO}`, `${LEAD}@?§\\s*来(?:做|弄|处理|负责|接手?)`].map((s) => new RegExp(`^${s}${END}$`))
/** Without a word of doing it may be about a name in a text (「标题别写 A，换成 B」), so it must stand alone. */
const BARE = new RegExp(`^${LEAD}(?:交给|转给|换给|派给|换成|改成|换)\\s*@?§\\s*[吧啊呀哈嘛]*$`)
const NOTHING = /^(?:算了|不对|好的?|行|嗯|可以|对)$/
const KEEPS = /(?:不用|别|先不|(?<!要)不要|(?<![要好行])不)换(?!成)|还是你(?:来|做|弄)|你(?:继续|接着)(?:做|弄)/

/** The id of the one employee it is given to; 'stays' = they say it stays where it is; null = neither. */
export function assignedTo(text: string, employees: readonly PlanEmployee[]): string | null {
    const own = text.replace(QUOTED, '〈〉').trim()
    if (!own || own.length > MAX) return null
    const refused = refusedEmployees(own, employees), found = new Set<string>()
    for (const sentence of own.split(/(?<=[。！!？?；;\n])/)) {
        if (ASKS.test(sentence) || DEPENDS.test(sentence) || SHARES.test(sentence)) continue
        const clauses = sentence.split(/[，,。！!；;\n]/).map((c) => c.trim()).filter(Boolean)
        clauses.forEach((clause, i) => {
            for (const { e, name, at } of mentions(clause, employees)) {
                const shape = `${clause.slice(0, at)}§${clause.slice(at + name.length)}`
                if (SHAPES.some((s) => s.test(shape)) && !BARE.test(shape) || (BARE.test(shape) && clauses.length === i + 1 && clauses.slice(0, i).every((c) => NOTHING.test(c)))) found.add(e.id)
            }
        })
    }
    if (found.size === 0) return KEEPS.test(own) ? 'stays' : null
    const [id] = found
    return found.size === 1 && !refused.has(id!) && employees.find((e) => e.id === id)?.position !== 'overseer' ? id! : null
}
