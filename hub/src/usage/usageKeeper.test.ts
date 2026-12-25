import { afterAll, describe, expect, it } from 'bun:test'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { UsageKeeper } from './usageKeeper'
import type { UsageOverview } from './usageScanner'

const dir = mkdtempSync(join(tmpdir(), 'matemind-usage-')), file = join(dir, 'usage.json')
afterAll(() => rmSync(dir, { recursive: true, force: true }))

describe('UsageKeeper', () => {
    let now = 1_000, n = 0
    const scan = async () => { n++; return { generatedAt: now, windowDays: 30, claude: {}, codex: {} } as unknown as UsageOverview }
    const keeper = () => new UsageKeeper(() => file, scan, () => now)

    it('counts once, then answers from what it kept, also after a restart', async () => {
        const k = keeper()
        await Promise.all([k.get(false), k.get(false)])
        expect(n).toBe(1)
        expect(await keeper().get(false)).toMatchObject({ value: { generatedAt: 1_000 }, counting: false })
        expect(n).toBe(1)
    })
    it('an old count is given at once and a new one runs behind it', async () => {
        const k = keeper()
        now += 11 * 60_000
        expect(await k.get(false)).toMatchObject({ value: { generatedAt: 1_000 }, counting: true })
        await Bun.sleep(5)
        expect(await k.get(false)).toMatchObject({ value: { generatedAt: now }, counting: false })
        expect(n).toBe(2)
    })
    it('重新数 waits for the new one; a broken file is as none', async () => {
        now += 1
        expect((await keeper().get(true)).value.generatedAt).toBe(now)
        writeFileSync(file, '{')
        expect((await keeper().get(false)).value.generatedAt).toBe(now)
        expect(n).toBe(4)
    })
})
