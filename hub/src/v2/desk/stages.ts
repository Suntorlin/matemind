/**
 * 候选 → 生效 → 停用, and what the last nightly pass changed. The window is the one of the morning report
 * (memory/nightly.ts): 24 hours before the pass started until it finished. Rows of the migration are not
 * changes of that night; neither are the summary rows of the steps (memory_id NULL). Moves between resident and on demand have no place in the contract and are left out.
 */
import type { MemoryStages } from '@matemind/protocol/v2'
import type { V2Kernel } from '../kernel/ports'

type Kind = MemoryStages['nightly'][number]['kind']
type Row = { id: string; memory_id: string | null; action: string; detail: string | null; undo: number; text: string | null; status: string | null; latest: string | null; created_at: number }

const DAY_MS = 24 * 3600_000
export const MAX_CHANGES = 100

/** memory_changes.action → the kind on the page. */
const KINDS: Record<string, Kind> = {
    create: 'new', nightly_merge: 'merged', merge_promote: 'promoted', promote_used: 'promoted', promote_principle: 'promoted',
    supersede: 'replaced', edit: 'replaced', nightly_expire: 'expired', not_adopted: 'expired',
}

export function memoryStages(kernel: V2Kernel): MemoryStages {
    const { db, namespace } = kernel
    const by = Object.fromEntries((db.query('SELECT status, COUNT(*) AS n FROM memory_entries WHERE namespace = ? GROUP BY status').all(namespace) as { status: string; n: number }[]).map((r) => [r.status, r.n]))
    return { candidate: by.candidate ?? 0, active: by.active ?? 0, stopped: (by.superseded ?? 0) + (by.archived ?? 0), nightly: lastNight(kernel) }
}

function lastNight(kernel: V2Kernel): MemoryStages['nightly'] {
    const { db, namespace } = kernel
    const job = db.query("SELECT started_at, finished_at FROM memory_jobs WHERE job = 'nightly' ORDER BY started_at DESC LIMIT 1").get() as { started_at: number; finished_at: number | null } | null
    if (!job) return []
    // `latest` = the change that 撤销 of this memory would take back (memoryUndo works per memory, newest first).
    const rows = db
        .query(`SELECT c.id, c.memory_id, c.action, c.detail, c.undo IS NOT NULL AS undo, m.text, m.status, c.created_at,
                (SELECT x.id FROM memory_changes x WHERE x.namespace = c.namespace AND x.memory_id = c.memory_id AND x.undo IS NOT NULL AND x.undone_at IS NULL AND x.action <> 'undo' ORDER BY x.rowid DESC LIMIT 1) AS latest
            FROM memory_changes c LEFT JOIN memory_entries m ON m.id = c.memory_id
            WHERE c.namespace = ? AND c.memory_id IS NOT NULL AND c.created_at >= ? AND c.created_at <= ? AND c.undone_at IS NULL AND c.actor <> 'system:migrate'
              AND c.action IN (${Object.keys(KINDS).map((k) => `'${k}'`).join(',')})
            ORDER BY c.created_at DESC, c.rowid DESC LIMIT 500`)
        .all(namespace, job.started_at - DAY_MS, job.finished_at ?? kernel.clock.now()) as Row[]
    // A new version is written as create + supersede; the page shows it once, as replaced.
    const replaced = new Set(rows.filter((r) => KINDS[r.action] === 'replaced').map((r) => r.memory_id))
    return rows
        .filter((r) => !(r.action === 'create' && replaced.has(r.memory_id)))
        .slice(0, MAX_CHANGES)
        .map((r) => {
            const detail = (r.detail ? JSON.parse(r.detail) : {}) as Record<string, string | undefined>
            return { id: r.id, memoryId: r.memory_id, kind: KINDS[r.action]!, text: r.text ?? detail.text ?? '', note: noteOf(r.action, detail), at: r.created_at, undoable: r.undo === 1 && r.latest === r.id }
        })
}

function noteOf(action: string, detail: Record<string, string | undefined>): string {
    const other = (text: string | undefined) => (text ? `「${text.length > 60 ? `${text.slice(0, 59)}…` : text}」` : '另一条')
    switch (action) {
        case 'create': return detail.status === 'candidate' ? '先当候选，多次用到再生效' : detail.origin === 'user_said' || detail.origin === 'user_edit' ? '你说的，直接生效' : '直接生效'
        case 'nightly_merge': return `合并了${other(detail.text)}`
        case 'merge_promote': return detail.said ? `你答了${other(detail.said)}，转为生效` : '又提到了，转为生效'
        case 'not_adopted': return `你答了${other(detail.said)}，和它相反，没采用`
        case 'promote_used': return '干活时用上了，转为生效'
        case 'promote_principle': return '升为原则'
        case 'supersede': return `替换了${other(detail.text)}`
        case 'edit': return `原来是${other(detail.from)}`
        case 'nightly_expire': return detail.reason === 'fact_valid_to' ? '过了有效期' : '30 天没再提到'
        default: return ''
    }
}
