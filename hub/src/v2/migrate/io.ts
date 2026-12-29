/**
 * Source snapshot and target database.
 *
 * The live v1 database is opened only with `mode=ro` and only to copy the tables this
 * migration reads into a slim snapshot, inside one read transaction (consistent, no writer
 * blocked, the 10+ GB messages table is left out). Every step then reads the snapshot.
 */
import { Database, constants } from 'bun:sqlite'
import { existsSync, mkdirSync, rmSync } from 'node:fs'
import { dirname } from 'node:path'
import { spawnSync } from 'node:child_process'
import { Store } from '../../store'
import { applyV2Migrations } from '../db/migrate'
import { columns, quoteIdent, tableExists } from './util'

/** v1 tables the migration reads. */
export const SOURCE_TABLES = [
    'employees', 'employee_items', 'employee_issues', 'employee_inbox', 'employee_sessions',
    'memories', 'memory_tags', 'memory_links', 'memory_vectors',
    'scheduled_tasks', 'reports', 'report_shares', 'report_pages', 'report_assets', 'report_gallery', 'report_asset_deletions',
    'groups', 'session_tasks', 'machines', 'sessions', 'employee_item_events', 'group_members',
] as const

/**
 * Sessions whose history the `history` step hangs on migrated lines: the dedicated sessions of open
 * tasks (lead, note, worker/reviewer members, spawned task:<id>; employee main sessions excluded),
 * plus the main sessions that open employee items point at. Only their messages are copied.
 */
const HISTORY_SESSIONS_SQL = `
    SELECT lead_session_id AS sid FROM src.groups WHERE kind = 'task' AND status IN ('active','guiding') AND archived_at IS NULL AND lead_session_id IS NOT NULL
    UNION SELECT note_session_id FROM src.groups WHERE kind = 'task' AND status IN ('active','guiding') AND archived_at IS NULL AND note_session_id IS NOT NULL
    UNION SELECT gm.session_id FROM src.group_members gm JOIN src.groups g ON g.id = gm.group_id
        WHERE g.kind = 'task' AND g.status IN ('active','guiding') AND g.archived_at IS NULL AND gm.session_id IS NOT NULL AND gm.role <> 'member'
    UNION SELECT es.session_id FROM src.employee_sessions es JOIN src.groups g ON es.spawned_by = 'task:' || g.id
        WHERE g.kind = 'task' AND g.status IN ('active','guiding') AND g.archived_at IS NULL
    UNION SELECT e.session_id FROM src.employee_item_events e JOIN src.employee_items i ON i.id = e.item_id WHERE i.status = 'open'`

/** v1 tables kept in v2 (AD-02) that this migration writes. The v1 Store creates them. */
export const KEPT_V1_TABLES = ['employees', 'reports', 'report_shares', 'report_pages', 'report_assets', 'report_gallery', 'machines', 'sessions'] as const

export function createSnapshot(livePath: string, outPath: string): { path: string; tables: number } {
    if (!existsSync(livePath)) throw new Error(`v1 database not found: ${livePath}`)
    mkdirSync(dirname(outPath), { recursive: true })
    rmSync(outPath, { force: true })
    // The URI flag: without it the SQLite of Bun on Linux takes 「file:…?mode=ro」 for a file name, and nothing can be read.
    const db = new Database(outPath, constants.SQLITE_OPEN_READWRITE | constants.SQLITE_OPEN_CREATE | constants.SQLITE_OPEN_URI)
    try {
        db.exec(`ATTACH DATABASE ${sqlString(`file:${livePath}?mode=ro`)} AS src`)
        db.exec('BEGIN IMMEDIATE')
        const live = new Set((db.query("SELECT name FROM src.sqlite_master WHERE type = 'table'").all() as { name: string }[]).map((r) => r.name))
        let n = 0
        for (const t of SOURCE_TABLES) {
            if (!live.has(t)) continue
            db.exec(`CREATE TABLE main.${quoteIdent(t)} AS SELECT * FROM src.${quoteIdent(t)}`)
            n++
        }
        // Messages and turns of the history sessions only (the full messages table is 10+ GB).
        if (live.has('messages') && live.has('conversation_turns') && live.has('employee_item_events') && live.has('group_members')) {
            db.exec(`CREATE TEMP TABLE hist AS SELECT DISTINCT sid FROM (${HISTORY_SESSIONS_SQL}) WHERE sid IS NOT NULL`)
            db.exec('CREATE TABLE main.conversation_turns AS SELECT * FROM src.conversation_turns WHERE session_id IN (SELECT sid FROM temp.hist)')
            db.exec('CREATE TABLE main.messages AS SELECT * FROM src.messages WHERE session_id IN (SELECT sid FROM temp.hist)')
            db.exec('CREATE INDEX main.idx_snap_messages ON messages(session_id, seq)')
            n += 2
        }
        // Keep the original DDL: the target creates kept v1 tables from it.
        db.exec("CREATE TABLE main._v1_ddl AS SELECT type, name, tbl_name, sql FROM src.sqlite_master WHERE sql IS NOT NULL")
        db.exec(`CREATE TABLE main._snapshot AS SELECT ${Date.now()} AS taken_at, ${sqlString(livePath)} AS source`)
        db.exec('COMMIT')
        db.exec('DETACH DATABASE src')
        return { path: outPath, tables: n }
    } finally {
        db.close()
    }
}

export function openSnapshot(path: string): Database {
    if (!existsSync(path)) throw new Error(`snapshot not found: ${path}`)
    const db = new Database(path, { readonly: true })
    if (!tableExists(db, '_v1_ddl')) throw new Error(`${path} is not a migration snapshot (no _v1_ddl). Make one with --snapshot-from.`)
    return db
}

/**
 * Open (or create) the v2 target, in the same order a v2 hub starts: the v1 Store first (all
 * v1 tables complete, user_version set, so a hub opening this file takes no legacy-upgrade path),
 * then applyV2Migrations. Write the target to its own file; the deploy swaps it in while the hub
 * is stopped (never write the database of a running instance).
 */
export function openTarget(path: string, _snapshot?: Database): Database {
    mkdirSync(dirname(path), { recursive: true })
    const store = new Store(path)
    ;(store as unknown as { db?: Database }).db?.close()
    const db = new Database(path, { create: true, readwrite: true, strict: true })
    db.exec('PRAGMA journal_mode = WAL')
    db.exec('PRAGMA busy_timeout = 5000')
    db.exec('PRAGMA foreign_keys = ON')
    for (const t of KEPT_V1_TABLES) if (!tableExists(db, t)) throw new Error(`v1 Store did not create ${t}`)
    applyV2Migrations(db)
    if (!tableExists(db, 'memory_entry_tags') || !columns(db, 'memory_entry_tags').includes('kind')) {
        throw new Error('target has no v2 memory_entry_tags table after the v2 migrations (see AD-18)')
    }
    return db
}

/** Pids (other than this one) that hold the file or its -wal/-shm open. macOS/Linux lsof. */
export function filesInUse(path: string): number[] {
    const files = [path, `${path}-wal`, `${path}-shm`].filter((f) => existsSync(f))
    if (!files.length) return []
    const r = spawnSync('lsof', ['-t', ...files], { encoding: 'utf8' })
    return [...new Set(r.stdout.split('\n').map((x) => Number(x)).filter((n) => n > 0 && n !== process.pid))]
}

function sqlString(s: string): string {
    return `'${s.replaceAll("'", "''")}'`
}
