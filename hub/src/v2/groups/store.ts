/**
 * 父事项: items that belong to one goal. A group is no line: pause, machine and owner stay with its items, and
 * its state is read from them. An item is in one group at most, and groups have one level.
 * Own tables: item_groups, item_group_members.
 */
import type { Database } from 'bun:sqlite'
import type { ItemGroup } from '@matemind/protocol/v2'
import { changesOf } from '../kernel/changes'

export const CLOSED_DAYS = 30
type Row = { id: string; title: string; summary_line_id: string | null; summaries: number; created_at: number; closed_at: number | null }

export class GroupStore {
    /** told: this group changed (event item_grouped). */
    constructor(readonly db: Database, private readonly ns: string, private readonly now: () => number, private readonly told: (id: string) => void) {}

    private view(r: Row): ItemGroup {
        const lineIds = (this.db.query('SELECT line_id AS id FROM item_group_members WHERE group_id = ? ORDER BY position, rowid').all(r.id) as { id: string }[]).map((x) => x.id)
        return { id: r.id, title: r.title, lineIds, summaryLineId: r.summary_line_id, createdAt: r.created_at, closedAt: r.closed_at }
    }

    list(): ItemGroup[] {
        const now = this.now(), rows = this.db.query('SELECT * FROM item_groups WHERE namespace = ? AND (closed_at IS NULL OR closed_at >= ?) ORDER BY created_at DESC').all(this.ns, now - CLOSED_DAYS * 86_400_000) as Row[]
        for (const r of rows) if (r.closed_at !== null) changesOf(this.db).until(r.closed_at + CLOSED_DAYS * 86_400_000 + 1)
        return rows.map((r) => this.view(r))
    }

    get(id: string): ItemGroup | null {
        const r = this.db.query('SELECT * FROM item_groups WHERE namespace = ? AND id = ?').get(this.ns, id) as Row | null
        return r ? this.view(r) : null
    }

    of(lineId: string): ItemGroup | null {
        const r = this.db.query('SELECT g.* FROM item_groups g JOIN item_group_members m ON m.group_id = g.id WHERE g.namespace = ? AND m.line_id = ?').get(this.ns, lineId) as Row | null
        return r ? this.view(r) : null
    }

    create(id: string, title: string, lineIds: readonly string[]): void {
        this.db.query('INSERT INTO item_groups (id, namespace, title, created_at) VALUES (?, ?, ?, ?)').run(id, this.ns, title, this.now())
        this.add(id, lineIds)
    }

    add(id: string, lineIds: readonly string[]): void {
        const at = (this.db.query('SELECT coalesce(max(position), -1) AS n FROM item_group_members WHERE group_id = ?').get(id) as { n: number }).n
        lineIds.forEach((line, i) => this.db.query('INSERT OR IGNORE INTO item_group_members (group_id, line_id, position) VALUES (?, ?, ?)').run(id, line, at + 1 + i))
        this.open(id)
    }

    /** False = one member or none is left, so there is no group any more. */
    remove(id: string, lineIds: readonly string[]): boolean {
        for (const line of lineIds) this.db.query('DELETE FROM item_group_members WHERE group_id = ? AND line_id = ?').run(id, line)
        const stays = this.settle(id)
        if (stays) this.told(id)
        return stays
    }

    /** A member can also go by itself: 撤回 takes the whole item away. */
    settle(id: string): boolean {
        const n = (this.db.query('SELECT count(*) AS n FROM item_group_members WHERE group_id = ?').get(id) as { n: number }).n
        if (n < 2) this.dissolve(id)
        return n >= 2
    }

    /** The change and its event together. */
    private change(id: string, sql: string, ...params: (string | number)[]): void {
        this.db.transaction(() => { this.db.query(sql).run(...params); this.told(id) })()
    }

    dissolve(id: string): void { this.change(id, 'DELETE FROM item_groups WHERE id = ?', id) }
    rename(id: string, title: string): void { this.change(id, 'UPDATE item_groups SET title = ? WHERE id = ?', title, id) }
    open(id: string): void { this.change(id, 'UPDATE item_groups SET closed_at = NULL WHERE id = ?', id) }
    close(id: string): void { this.change(id, 'UPDATE item_groups SET closed_at = coalesce(closed_at, ?) WHERE id = ?', this.now(), id) }
    summaries(id: string): number { return (this.db.query('SELECT summaries AS n FROM item_groups WHERE id = ?').get(id) as { n: number } | null)?.n ?? 0 }
    summarized(id: string, lineId: string): void { this.change(id, 'UPDATE item_groups SET summary_line_id = ?, summaries = summaries + 1 WHERE id = ?', lineId, id) }
}
