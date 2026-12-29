import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'

import { residentOrder } from './inject'
import { listLayers } from './registry'
import type { MemoryService } from './service'

const MATURITY_TITLE: Array<[string, string]> = [['principle', '原则'], ['experience', '经验'], ['fact', '事实']]

/**
 * An employee's MEMORY.md, generated one way from the database. The file says where to change it.
 * Body: the resident block of @employee:<id> by maturity, then the domains this employee works in.
 */
export function renderEmployeeMemory(service: MemoryService, employee: { id: string; name: string }, now = Date.now()): string {
    const { store } = service, settings = service.settings()
    const layers = listLayers(store.db)
    const employeeLayer = layers.find((layer) => layer.key === 'employee')
    const atEmployee = store.listMatching({ line: null, statuses: ['active'] })
        .filter((entry) => entry.coordinates.employee === employee.id)
    const own = atEmployee.filter((entry) => Object.keys(entry.coordinates).every((key) => key === 'employee' || layers.find((layer) => layer.key === key)?.parent === null))
    const resident = own.filter((entry) => entry.tier === 'resident' || entry.pinned).sort(residentOrder)
    const onDemand = own.length - resident.length

    const lines = [
        `# ${employee.name} 的长期记忆`,
        `<!-- 由 Matemind 从记忆库生成（${new Date(now).toISOString().slice(0, 16).replace('T', ' ')}）。不要在这里改：去网页「我 › 记忆」改，改完自动重写。 -->`,
        '',
        `常驻 ${resident.length}/${employeeLayer?.injectLimit ?? 20} 条，按需 ${onDemand} 条。`
    ]
    for (const [maturity, title] of MATURITY_TITLE) {
        const group = resident.filter((entry) => entry.maturity === maturity)
        if (group.length === 0) continue
        lines.push('', `## ${title}`)
        for (const entry of group) lines.push(`- ${entry.pinned ? '📌 ' : ''}${service.readable(entry, settings)} <!-- m:${entry.id} -->`)
    }
    const domains = new Map<string, number>()
    for (const entry of atEmployee) {
        const domain = entry.coordinates.domain
        if (domain) domains.set(domain, (domains.get(domain) ?? 0) + 1)
    }
    if (domains.size) {
        lines.push('', '## 负责的领域')
        for (const [domain, count] of [...domains.entries()].sort((a, b) => b[1] - a[1])) lines.push(`- ${domain}（${count} 条）`)
    }
    const conflicts = service.store.openConflicts().filter((conflict) => atEmployee.some((entry) => entry.id === conflict.fromId || entry.id === conflict.toRef))
    if (conflicts.length) lines.push('', `> 有 ${conflicts.length} 组冲突等你定，在收件箱里。`)
    return `${lines.join('\n')}\n`
}

/** Write only when the content (ignoring the timestamp line) changed. Atomic: temp file then rename. */
export async function writeEmployeeMemory(service: MemoryService, employee: { id: string; name: string }, dir: string): Promise<{ path: string; changed: boolean }> {
    const path = join(dir, 'MEMORY.md')
    const next = renderEmployeeMemory(service, employee)
    const strip = (text: string) => text.replace(/<!-- 由 Matemind 从记忆库生成（[^）]*）/, '')
    const current = await readFile(path, 'utf8').catch(() => null)
    if (current !== null && strip(current) === strip(next)) return { path, changed: false }
    await mkdir(dirname(path), { recursive: true })
    const temp = `${path}.tmp-${process.pid}`
    await writeFile(temp, next, 'utf8')
    await rename(temp, path)
    return { path, changed: true }
}
