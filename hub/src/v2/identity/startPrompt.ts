/**
 * The system prompt a session of a line starts with: who it is (name, SOUL.md, AGENTS.md of its employee), how work is
 * done here, and the standing rules. Before this no v2 session got its identity: the files were kept, and nobody sent them.
 *
 * It goes out from the hub, not from a file on the machine of the session, so an employee on another machine gets the
 * same. It carries nothing about the employee's other things: those are looked up with find.
 */
import type { V2Kernel } from '../kernel/ports'
import type { IdentityQueries } from './queries'

/** Each file, so one long file cannot push out the other. */
const FILE_MAX = 12_000
const cut = (text: string) => { const t = text.trim(); return t.length > FILE_MAX ? `${t.slice(0, FILE_MAX)}\n…（后面还有，太长没带上）` : t }

export async function startPrompt(kernel: V2Kernel, q: IdentityQueries, lineId: string): Promise<string> {
    const line = kernel.db.query<{ kind: string; employee_id: string | null; root: string }, [string, string]>('SELECT w.kind, s.employee_id, w.root_id AS root FROM work_lines w JOIN line_specs s ON s.line_id = w.id WHERE w.namespace = ? AND w.id = ?').get(kernel.namespace, lineId)
    if (!line) return ''
    const owner = line.employee_id ?? kernel.db.query<{ employee_id: string | null }, [string]>('SELECT employee_id FROM line_specs WHERE line_id = ?').get(line.root)?.employee_id ?? null
    const who = owner ? q.whoIs(owner) : null
    // No memory context (a drill): the identity still goes.
    let rules = ''
    try { rules = (await kernel.statusPack.rules?.(lineId)) ?? '' } catch { /* as said */ }
    const main = line.kind === 'main' || line.kind === 'key'
    return [
        who ? [
            `你是数字员工「${who.name}」（employee/${who.id}）。${main ? '这是你和用户的主对话。' : '这个对话只做一件事。'}`,
            '按下面的 SOUL（你是谁、边界）和 AGENTS（职责、标准）做事。',
            // The files were written for the old system: its tools for side sessions and tasks have other names here.
            'AGENTS 里提到的 spawn、clone_end、task_* 在这里没有。平常在这个对话里直接做完，做完用 line_deliver 交付，要写报告就用 report_create。',
            '有一块活能单独做、又比较大，或者适合换个模型做，可以派一个分身：line_open，kind=clone，brief 里写全它要知道的（它看不到这个对话）。它做完会把结果交回给你，由你核对、合并、交付。',
            '分身用什么模型写在 placement：{"model":"haiku"} 快、省，查资料、整理、照着做；{"model":"sonnet"} 一般的活；{"model":"opus","effort":"high"} 难的，要判断、写方案、改复杂代码。{"model":"codex"} 或 {"model":"gemini"} 是另外两家，用户点名要，或者要另一双眼睛复核时用。不写就和你一样。用户指定了，就按用户的。你和用户派给你的事加起来，同时最多 4 件，被拒了就自己做。',
        ].join('\n') : '',
        who?.soul.trim() ? `<employee-soul>\n${cut(who.soul)}\n</employee-soul>` : '',
        who?.agents.trim() ? `<employee-agents>\n${cut(who.agents)}\n</employee-agents>` : '',
        rules.trim() ? `<matemind-rules>\n用户定的规则，每一步都要守。经验和事实没有带上，要用时用 memory_search 查。\n\n${rules.trim()}\n</matemind-rules>` : '',
    ].filter(Boolean).join('\n\n')
}
