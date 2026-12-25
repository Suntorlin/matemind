/** MATEMIND_PUBLIC_SHARES_DISABLED=1: every session a line starts is told first that this instance has no public links. */
import { describe, expect, test } from 'bun:test'
import { NO_PUBLIC_SHARES_NOTE } from '../kernel/flags'
import { linesHarness } from './testkit'

async function spawnedPrompt(publicSharesDisabled: boolean): Promise<string> {
    const h = await linesHarness()
    Object.assign(h.kernel.flags as object, { publicSharesDisabled })
    await h.s.ensureEmployeeMainLines([{ id: 'E', createdAt: 1 }])
    const id = h.s.store.slotLine('default', 'E', 'main')!
    await h.s.post({ kind: 'user' }, { requestId: 'u', to: [id], kind: 'message', text: 'hello', workLineId: id })
    await h.s.tick()
    await h.s.drain()
    expect(h.runner.spawns).toHaveLength(1)
    return h.runner.spawns[0]!.systemPrompt ?? ''
}

describe('instance note in the system prompt', () => {
    test('public shares off: the note comes first', async () => {
        expect((await spawnedPrompt(true)).startsWith(NO_PUBLIC_SHARES_NOTE)).toBe(true)
    })
    test('public shares on: no note', async () => {
        expect(await spawnedPrompt(false)).not.toContain('没有公开链接')
    })
})
