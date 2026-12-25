/**
 * The Claude models people pick from, by their real names. The one place to add a new one, newest first in its family.
 * No 「latest」: the CLI resolves 'opus' by its own version, so the page said 最新 and it ran 5.5 while 5.6 was there.
 */
export type ModelFamily = 'opus' | 'sonnet' | 'haiku' | 'fable'
export interface ModelInfo { id: string; old?: true }
export const CLAUDE_MODELS: readonly ModelInfo[] = [
    { id: 'claude-opus-5-6' }, { id: 'claude-opus-5-5' }, { id: 'claude-sonnet-5-5' }, { id: 'claude-haiku-5-5' }, { id: 'claude-fable-5-2' },
    { id: 'claude-opus-4-6', old: true }, { id: 'claude-sonnet-4-6', old: true }, { id: 'claude-haiku-4-5-20251001', old: true },
]
/** What work runs on when nobody chose: said to the CLI by its name, not left to the CLI. */
export const DEFAULT_MODEL = 'claude-opus-5-6'

/** Who runs a model. Its name says it, so nothing else has to be picked or stored. */
export const AGENTS = ['claude', 'codex', 'gemini'] as const
export type AgentName = (typeof AGENTS)[number]
export const AGENT_LABEL: Record<AgentName, string> = { claude: 'Claude', codex: 'Codex', gemini: 'Gemini' }
export const agentOfModel = (id: string | null | undefined): AgentName | null => {
    const n = id?.trim().toLowerCase() ?? ''
    return /^gpt-/.test(n) || n === 'codex' ? 'codex' : /^(?:auto-)?gemini\b/.test(n) ? 'gemini' : /^claude-/.test(n) || FAMILIES.includes(n) ? 'claude' : null
}
/** From `codex debug models` 0.177.4 and `agy models` 1.5.17. The first one is what a bare 「Codex」 or 「Gemini」 means. */
export const CODEX_MODELS: readonly ModelInfo[] = [
    { id: 'gpt-6.3-astra' }, { id: 'gpt-6.2-astra' }, { id: 'gpt-6.2-sol' }, { id: 'gpt-6.1-terra' }, { id: 'gpt-6.1-sol' },
    { id: 'gpt-6-astra', old: true }, { id: 'gpt-6-sol', old: true }, { id: 'gpt-6-luna', old: true }, { id: 'gpt-5.6-luna', old: true },
]
/** Gemini has no thinking level of its own: each level is another model id. People pick the model and the level as with the others; geminiId makes the id. */
const GEMINI_LEVELS: Record<string, readonly string[]> = {
    'gemini-4-neon': ['low', 'medium', 'high', 'xhigh'], 'gemini-helium': ['low', 'medium', 'high', 'xhigh'],
    'gemini-4-hydrogen': ['low', 'medium', 'high', 'xhigh'], 'gemini-4-carbon': ['low', 'medium', 'high'],
}
export const GEMINI_MODELS: readonly ModelInfo[] = Object.keys(GEMINI_LEVELS).map((id) => ({ id }))
export const MODELS_OF: Record<AgentName, readonly ModelInfo[]> = { claude: CLAUDE_MODELS, codex: CODEX_MODELS, gemini: GEMINI_MODELS }
export const defaultModelOf = (agent: string): string | undefined => (agent === 'claude' ? DEFAULT_MODEL : MODELS_OF[agent as AgentName]?.[0]!.id)

/** The model as the program is started with it: a Gemini one gets its level; the highest it has when more is asked for. */
export function modelForStart(model: string | undefined, effort?: string | null): string | undefined {
    const levels = model ? GEMINI_LEVELS[model] : undefined
    if (!levels) return model
    return `${model}-${!effort ? 'high' : levels.includes(effort) ? effort : levels.at(-1)}`
}

const FAMILIES: readonly string[] = ['opus', 'sonnet', 'haiku', 'fable']
export const familyOf = (id: string): ModelFamily | null => { const f = /^(?:claude-)?(opus|sonnet|haiku|fable)\b/.exec(id)?.[1]; return (f as ModelFamily | undefined) ?? null }

/**
 * 'opus' → the newest Opus of the list, for names, for picks and for a start: the CLI still makes 5.5 of it.
 * A full id stays as it is: who set 5.5 by its number keeps 5.5.
 */
export function resolveModel(name: string): string
export function resolveModel(name: string | null | undefined): string | undefined
export function resolveModel(name: string | null | undefined): string | undefined {
    const n = name?.trim()
    if (!n || n === 'auto' || n === 'default') return undefined
    if (n === 'codex' || n === 'gemini') return MODELS_OF[n][0]!.id
    return FAMILIES.includes(n) ? CLAUDE_MODELS.find((m) => familyOf(m.id) === n && !m.old)!.id : n
}

const cap = (w: string) => w.charAt(0).toUpperCase() + w.slice(1)
const LEVEL: Record<string, string> = { low: '低', medium: '中', high: '高', xhigh: '很高' }
/** claude-opus-5-6 → Opus 5.6, gpt-6.3-astra → GPT-6.3 Astra, gemini-4-neon → Gemini 4 Neon. Also for one that is not in the list yet. */
export function modelName(name: string): string {
    const id = resolveModel(name) ?? name, m = /^claude-([a-z]+)-(\d+)(?:-(\d{1,2}))?(?:-\d{8})?(\[1m\])?$/.exec(id)
    if (m) return `${cap(m[1]!)} ${m[2]}${m[3] ? `.${m[3]}` : ''}${m[4] ? '（长文本）' : ''}`
    const gpt = /^gpt-(\d+(?:\.\d+)?)((?:-[a-z]+)*)$/.exec(id)
    if (gpt) return [`GPT-${gpt[1]}`, ...gpt[2]!.split('-').filter(Boolean).map(cap)].join(' ')
    const g = /^gemini((?:-(?:\d+(?:\.\d+)?|[a-z]+))+?)(?:-(low|medium|high|xhigh))?$/.exec(id)
    return g ? `${['Gemini', ...g[1]!.split('-').filter(Boolean).map(cap)].join(' ')}${g[2] ? `（${LEVEL[g[2]]}）` : ''}` : id
}

/** The model of the words the CLI writes in the place of an answer when the account cannot run it. Null: some other text. */
export const cannotRun = (text: string): string | null => {
    const t = text.trim()
    return /^There's an issue with the selected model \(([^)\s]+)\)/.exec(t)?.[1] ?? /^(?:Codex|Gemini) failed: .*?['"`]([\w.-]+)['"`] model (?:is not supported|does not exist|is not available)/i.exec(t)?.[1] ?? null
}
