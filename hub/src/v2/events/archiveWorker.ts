/**
 * Child process for the daily event archive. Usage: bun archiveWorker.ts <dbPath> <dir> <nowMs>
 * Opens its own connection (WAL lets the hub keep writing) and prints one JSON line.
 */
import { Database } from 'bun:sqlite'
import { runArchive } from './archive'

const [dbPath, dir, nowArg] = process.argv.slice(2)
if (!dbPath || !dir) {
    console.error('usage: archiveWorker.ts <dbPath> <dir> [nowMs]')
    process.exit(2)
}
const db = new Database(dbPath, { readwrite: true, strict: true })
db.exec('PRAGMA busy_timeout = 5000')
try {
    const result = await runArchive(db, dir, Number(nowArg) || Date.now())
    console.log(JSON.stringify(result ?? { skipped: true }))
} finally {
    db.close()
}
