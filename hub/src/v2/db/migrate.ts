/**
 * Applies v2 MIGRATIONS to a database. Idempotent: applied ids are recorded in v2_migrations.
 */
import type { Database } from 'bun:sqlite'
import { MIGRATIONS, type Migration } from './schema'

export function applyV2Migrations(db: Database, migrations: readonly Migration[] = MIGRATIONS, now = Date.now()): number[] {
    db.exec('PRAGMA foreign_keys = ON')
    db.exec('CREATE TABLE IF NOT EXISTS v2_migrations (id INTEGER PRIMARY KEY, name TEXT NOT NULL, applied_at INTEGER NOT NULL)')
    const done = new Set((db.query('SELECT id FROM v2_migrations').all() as { id: number }[]).map((r) => r.id))
    const applied: number[] = []
    const sorted = [...migrations].sort((a, b) => a.id - b.id)
    for (const m of sorted) {
        if (done.has(m.id)) continue
        db.transaction(() => {
            db.exec(m.sql)
            db.query('INSERT INTO v2_migrations (id, name, applied_at) VALUES (?, ?, ?)').run(m.id, m.name, now)
        })()
        applied.push(m.id)
    }
    return applied
}
