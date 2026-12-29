import type { Ask as AskItem } from '../api/desk'
import type { Decision } from '../api/model'

/** An open ask as the side shows it. */
export const askDecision = (a: AskItem): Decision => ({ id: a.id, question: a.question, options: a.options.map((o) => ({ id: o.id, label: o.label, primary: o.recommended })) })
