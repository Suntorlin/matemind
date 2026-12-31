import type { Ask as AskItem } from '../api/desk'
import type { Action, Decision } from '../api/model'

/** The options as every card shows them. */
export const optionsOf = (a: AskItem): Action[] => a.options.map((o) => ({ id: o.id, label: o.label, primary: o.recommended, ...(o.note ? { note: o.note, name: o.name } : {}) }))
/** What a question is about. A card of the memory, and an older hub, have only `why`. */
export const aboutOf = (a: AskItem): string | undefined => (a.background ?? a.why) || undefined

/** An open ask as the side shows it. */
export const askDecision = (a: AskItem): Decision => ({ id: a.id, question: a.question, options: optionsOf(a), background: a.background, detail: a.detail, pictures: a.pictures, reportId: a.reportId })
