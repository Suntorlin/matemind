/**
 * What the user said while no judge could read it (budget used up, API down), sent through the memory once more.
 *
 *   bun scripts/v2-memory-unjudged.ts <db> --since YYYY-MM-DDTHH:MM --until YYYY-MM-DDTHH:MM [--deliveries] [--apply]
 *
 * Without --apply it only counts, and the database is opened read-only. With --apply it puts them into the outbox, one every 10 seconds; the
 * running hub reads them with its own key and within its budget of the day, so nothing is paid here. The hub must be of the version that has
 * this script: an older one passes them over and they are used up. Times are local, and those of the words, not of the record. A second run
 * adds nothing; one that fails again can be sent again. --deliveries: also what employees handed in and no model read (a paid call for each).
 * Refused while the start-memory.json beside the database does not say "deliveryLessons": true: the hub would pass them over and they were used up.
 */
import { Database } from 'bun:sqlite'
import { dirname, join } from 'node:path'
import { SqlOutbox } from '../src/v2/kernel/sqlPorts'
import { systemClock } from '../src/v2/kernel/clock'
import { readStartConfig } from '../src/v2/memory/start'
import { AGAIN_EVERY_MS, queueAgain, unjudgedMessages, unreadDeliveries } from '../src/v2/memory/unjudged'

const args = process.argv.slice(2), take = (name: string) => { const i = args.indexOf(name); return i < 0 ? undefined : args.splice(i, 2)[1] }, has = (name: string) => { const i = args.indexOf(name); return i >= 0 && !!args.splice(i, 1) }
// A date alone would be read as UTC.
const local = (text: string | undefined) => Date.parse(text && /^\d{4}-\d\d-\d\d$/.test(text) ? `${text}T00:00` : text ?? '')
const since = local(take('--since')), until = local(take('--until')), withDeliveries = has('--deliveries'), apply = has('--apply'), [file, ...rest] = args
if (!file || rest.length || Number.isNaN(since) || Number.isNaN(until)) { console.error('usage: v2-memory-unjudged.ts <db> --since YYYY-MM-DD[THH:MM] --until YYYY-MM-DD[THH:MM] [--deliveries] [--apply]'); process.exit(2) }

const config = join(dirname(file), 'start-memory.json'), lessons = readStartConfig(config).deliveryLessons
if (withDeliveries && !lessons) { console.error(`不能补交付：从交付提炼记忆是关着的，排进去也会被跳过。什么都没写。要补，先在 ${config} 里写 "deliveryLessons": true，补完再去掉。只补用户的话，去掉 --deliveries。`); process.exit(1) }

const db = apply ? new Database(file, { readwrite: true, create: false }) : new Database(file, { readonly: true })
db.exec('PRAGMA busy_timeout = 5000')
const messages = unjudgedMessages(db, 'default', since, until), deliveries = unreadDeliveries(db, 'default', since, until), own = messages.filter((m) => m.own).length
console.log(`用户的话没判断过：${messages.length} 条${own ? `（其中 ${own} 条的员工自己记笔记，只补判断，不写记忆）` : ''}`)
console.log(`员工交付没提炼过：${deliveries.length} 份${withDeliveries ? '' : lessons ? '（没带 --deliveries，不补）' : '（从交付提炼是关着的，不补）'}`)
if (!apply) console.log('只是空跑，什么都没写。确认后加 --apply。')
else {
    const items = [...messages, ...(withDeliveries ? deliveries : [])], added = queueAgain(db, new SqlOutbox(db, systemClock, 'default'), items)
    console.log(`排进去 ${added} 条，之前排过 ${items.length - added} 条。每 ${AGAIN_EVERY_MS / 1000} 秒一条，约 ${Math.ceil(added * AGAIN_EVERY_MS / 60_000)} 分钟做完。`)
}
