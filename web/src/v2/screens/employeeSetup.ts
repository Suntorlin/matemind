import { AGENT_LABEL, agentOfModel, CLAUDE_MODELS, familyOf, modelName, type AgentName, type ModelFamily } from '@matemind/protocol/v2'
import { useModelList } from '../api/hooks'
import { spaced, type Choice } from '../kit'

/** What an employee starts with, the same choices for a new one and in its settings. '' = the default. */
export const EFFORTS: Choice[] = [['', '默认'], ['low', '低'], ['medium', '中'], ['high', '高'], ['xhigh', '很高'], ['max', '最高']].map(([value, label]) => ({ value, label }))

const GOOD: Partial<Record<ModelFamily, string>> = { opus: '难的事', sonnet: '一般的事', haiku: '快、省，查资料和整理' }
/**
 * The models by their real names, from the hub: Claude, and Codex and Gemini when a machine has them. The hub also knows the ones
 * that are not in the list yet. 默认 says what it is now. as: what 默认 means here, e.g. 跟员工走. tab: whose it is.
 */
export function useModels(as?: string): Choice[] {
    const { data } = useModelList(), items = data?.items ?? CLAUDE_MODELS, first = new Set<string>()
    const now = data?.default ? `现在是 ${modelName(data.default)}` : '', whose = (id: string) => AGENT_LABEL[agentOfModel(id) ?? 'claude']
    const many = new Set(items.map((m) => whose(m.id))).size > 1
    const rows = items.map((m): Choice => {
        const f = familyOf(m.id), good = f && !m.old && !first.has(f) ? GOOD[f] : undefined, tab = whose(m.id)
        if (f) first.add(f)
        return { value: m.id, label: modelName(m.id), end: good, tab, ...(m.old ? { group: OLDER } : many ? { group: tab } : {}) }
    })
    return [{ value: '', label: '默认', end: [as, now].filter(Boolean).join('，') || undefined, tab: AGENT_LABEL.claude }, ...rows.filter((r) => r.group !== OLDER), ...rows.filter((r) => r.group === OLDER)]
}
export const OLDER = '更早的版本'
/** 「Mac mini 上能用」 by whose they are: not every machine has Codex or Gemini. */
export function useWhere(): Record<string, string> {
    const at = useModelList().data?.machines ?? {}
    return Object.fromEntries(Object.entries(at).map(([a, names]) => [AGENT_LABEL[a as AgentName] ?? a, spaced(`在${names.join('、')}上能用`)]))
}
