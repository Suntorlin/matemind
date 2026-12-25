import type { Store, StoredEmployee } from '../store'

/**
 * Texts that come in as user messages but are not from the user: Matemind notices and task prompts ("[Matemind ...",
 * "[MATEMIND_TASK_...]"), a quoted session ("[会话 ..."), CLI command output ("<local-command-stdout>"), slash commands, the
 * run prompt of a scheduled run, and the compaction prompt.
 */
const NOT_FROM_USER = ['[Matemind', '[会话 ', '<', '/', '这次运行以数字员工「', '上下文快满了。']

export function fromUser(text: string): boolean {
    const trimmed = text.trim()
    return trimmed.length > 0 && !NOT_FROM_USER.some((prefix) => trimmed.startsWith(prefix))
}

/** The employee's main sessions, now and before: its sessions that are not clones, task sessions or scheduled runs. */
export function mainSessionIds(store: Store, namespace: string, employee: StoredEmployee): string[] {
    const ids = new Set(store.sessions.idsForEmployee(namespace, employee.id))
    if (employee.mainSessionId) ids.add(employee.mainSessionId)
    return [...ids].filter((id) => {
        if (id === employee.mainSessionId) return true
        if (store.employees.session(id, namespace)) return false
        const tags = (store.sessions.getSessionByNamespace(id, namespace)?.metadata as { tags?: string[] } | null)?.tags ?? []
        return !tags.includes('scheduled')
    })
}
