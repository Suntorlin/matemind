/** How often the suggested employee kept the work. Read-only: bun src/v2/plan/accuracy.ts <db file> [days=30] */
import { Database } from 'bun:sqlite'
import { DEFAULT_NAMESPACE } from '@matemind/protocol/v2'
import { PlanStore } from './store'

if (import.meta.main) {
    const [file, days = '30'] = process.argv.slice(2)
    if (!file) {
        console.error('usage: bun src/v2/plan/accuracy.ts <db file> [days]')
        process.exit(1)
    }
    const { total, right, byBasis } = new PlanStore(new Database(file, { readonly: true }), DEFAULT_NAMESPACE, Date.now).accuracy(Date.now() - Number(days) * 24 * 3600_000)
    console.log(total ? `${days} 天内分派 ${total} 件，没换人 ${right} 件（${Math.round((right / total) * 100)}%）` : `${days} 天内没有分派记录`)
    for (const b of byBasis) console.log(`  ${b.basis}: ${b.right}/${b.total}`)
}
