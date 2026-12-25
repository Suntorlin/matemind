/** Demo data for the few pages that ask the hub directly: accounts, usage, gallery, files. Everything is made up. */
import type { ClaudeAccountPoolView } from '@matemind/protocol/schemas'
import type { GalleryItem, Machine, Session, UsageOverview, UsageProviderOverview } from '@/types/api'

export const NOW = Date.now()
const HOUR = 3_600_000, DAY = 24 * HOUR
const HOME = '/Users/me'

export const machine: Machine = {
    id: 'macbook', active: true,
    metadata: { host: 'macbook', platform: 'darwin', happyCliVersion: '0.17.0', displayName: 'macbook' },
} as Machine

/** One session stands in for every tool page. */
export const session = (id: string): Session => ({
    id, namespace: 'default', seq: 1, createdAt: NOW - DAY, updatedAt: NOW, active: true, activeAt: NOW,
    metadata: { path: `${HOME}/code/acme-web`, host: 'macbook', machineId: 'macbook', flavor: 'claude', summary: { text: 'Checkout: charge once', updatedAt: NOW } },
    metadataVersion: 1, agentState: null, agentStateVersion: 1, thinking: false, thinkingAt: NOW,
} as unknown as Session)

const totals = (input: number, cached: number, output: number) => ({ inputTokens: input, cachedInputTokens: cached, cacheReadTokens: cached, cacheCreationTokens: 0, outputTokens: output, reasoningOutputTokens: 0, totalTokens: input + cached + output })
const provider = (name: 'claude' | 'codex', files: number, month: number, all: number): UsageProviderOverview => ({
    provider: name, available: true, roots: [], filesScanned: files, parseErrors: 0, eventCount: files * 40,
    allTime: totals(all * 2e4, all * 9e5, all * 8e3), last30Days: totals(month * 2e4, month * 9e5, month * 8e3), daily: [],
    estimatedCost: { currency: 'USD', unit: 'usd_per_million_tokens', usdPerMillionTokens: 1, allTimeUsd: all, last30DaysUsd: month, approximate: true, rateSource: 'default' },
} as unknown as UsageProviderOverview)
export const usage: UsageOverview = { generatedAt: NOW, windowDays: 30, claude: provider('claude', 412, 86, 240), codex: provider('codex', 96, 21, 58) }

const work = (reportId: string, title: string, lead: string, value: string, label: string, days: number, starred = false): GalleryItem => ({
    reportId, sessionId: null, title, status: 'ready', createdAt: NOW - days * DAY, updatedAt: NOW - days * DAY, hasPage: false, lead,
    keyStat: { value, label }, stats: [{ value, label, note: '', key: true }], assetCount: 0, coverPath: null,
    sharePath: '', shareUrl: '', addedAt: NOW - days * DAY, expiresAt: starred ? null : NOW + (7 - days) * DAY, starredAt: starred ? NOW - days * DAY : null,
})
export const gallery: GalleryItem[] = [
    work('r-home', '云朵首页新版', '一眼看懂的人变多了，城市列表变难找。', '+18%', '一眼看懂', 1, true),
    work('r-cover', '冬季橱窗海报 A/B/C', '画了人的海报停步率更高，推荐 B。', '1.8 倍', '停步率', 2),
    work('r-price', '麦香价格页改版', '字数减掉一半，三档改两档。', '-52%', '字数', 3),
    work('r-share', '分享卡片上线三天', '分享的人多了，新人还不多。', '214', '分享', 5),
]

// ---------- files / git ----------
const PAY_TS = `import { db } from '@/server/db'
import { stripe } from '@/server/stripe'
import { PaymentError } from './errors'

export async function pay(orderId: string, userId: string) {
  // Lock the row so a second tap waits for the first one.
  const order = await db.order.lockForPayment(orderId)
  if (order.userId !== userId) {
    throw new PaymentError('not-owner')
  }
  if (order.status === 'paid') {
    return { ok: true, chargeId: order.chargeId }
  }

  const charge = await stripe.charges.create({
    amount: order.totalCents,
    currency: order.currency,
    customer: order.customerId,
    idempotency_key: \`order-\${order.id}\`,
  })

  await db.order.markPaid(order.id, charge.id)
  return { ok: true, chargeId: charge.id }
}
`
const PAY_TS_OLD = PAY_TS
    .replace("  // Lock the row so a second tap waits for the first one.\n  const order = await db.order.lockForPayment(orderId)", '  const order = await db.order.find(orderId)')
    .replace("    idempotency_key: `order-${order.id}`,\n", '')
    .replace("  if (order.status === 'paid') {\n    return { ok: true, chargeId: order.chargeId }\n  }\n\n", '')
const BTN_TSX = `export function PayButton({ orderId }: { orderId: string }) {
  const pay = usePay()
  return (
    <Button
      disabled={pay.isPending}
      onClick={() => pay.mutate(orderId)}
    >
      {pay.isPending ? 'Paying…' : 'Pay now'}
    </Button>
  )
}
`
const BTN_OLD = BTN_TSX.replace("      disabled={pay.isPending}\n", '').replace("{pay.isPending ? 'Paying…' : 'Pay now'}", "Pay now")
const RACE_TEST = `import { describe, expect, it } from 'vitest'
import { pay } from './pay'

describe('pay', () => {
  it('charges once on double tap', async () => {
    const order = await seedOrder({ totalCents: 4900 })
    await Promise.all([pay(order.id, order.userId), pay(order.id, order.userId)])
    expect(stripe.charges).toHaveLength(1)
  })
})
`
export const FILES: Record<string, { content: string; head: string | null; status: 'modified' | 'untracked' }> = {
    'src/checkout/pay.ts': { content: PAY_TS, head: PAY_TS_OLD, status: 'modified' },
    'src/checkout/PayButton.tsx': { content: BTN_TSX, head: BTN_OLD, status: 'modified' },
    'src/checkout/pay.race.test.ts': { content: RACE_TEST, head: null, status: 'untracked' },
}
export const DIRS: Record<string, Array<[name: string, type: 'file' | 'directory', size?: number]>> = {
    '': [['src', 'directory'], ['e2e', 'directory'], ['public', 'directory'], ['docs', 'directory'], ['package.json', 'file', 812], ['pnpm-lock.yaml', 'file', 182344], ['README.md', 'file', 2310], ['tsconfig.json', 'file', 644], ['vite.config.ts', 'file', 1022], ['.env.example', 'file', 210]],
    'src': [['checkout', 'directory'], ['components', 'directory'], ['routes', 'directory'], ['server', 'directory'], ['main.tsx', 'file', 702], ['App.tsx', 'file', 1840]],
    'src/checkout': [['api.ts', 'file', 1320], ['errors.ts', 'file', 410], ['pay.ts', 'file', PAY_TS.length], ['pay.race.test.ts', 'file', RACE_TEST.length], ['PayButton.tsx', 'file', BTN_TSX.length], ['refund.ts', 'file', 990]],
}

export function numstatLine(path: string) {
    const f = FILES[path]
    const a = f.content.split('\n'), b = (f.head ?? '').split('\n')
    const added = a.filter(l => !b.includes(l)).length, removed = b.filter(l => l && !a.includes(l)).length
    return { added, removed }
}
export function unifiedDiff(path: string) {
    const f = FILES[path]
    const a = (f.head ?? '').split('\n'), b = f.content.split('\n')
    // simple LCS diff
    const n = a.length, m = b.length
    const dp = Array.from({ length: n + 1 }, () => new Array<number>(m + 1).fill(0))
    for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) dp[i][j] = a[i] === b[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1])
    const lines: string[] = []
    let i = 0, j = 0
    while (i < n || j < m) {
        if (i < n && j < m && a[i] === b[j]) { lines.push(' ' + a[i]); i++; j++ }
        else if (j < m && (i >= n || dp[i][j + 1] >= dp[i + 1][j])) { lines.push('+' + b[j]); j++ }
        else { lines.push('-' + a[i]); i++ }
    }
    const header = f.head == null
        ? `diff --git a/${path} b/${path}\nnew file mode 100644\n--- /dev/null\n+++ b/${path}\n@@ -0,0 +1,${m} @@\n`
        : `diff --git a/${path} b/${path}\n--- a/${path}\n+++ b/${path}\n@@ -1,${n} +1,${m} @@\n`
    return header + lines.join('\n') + '\n'
}

export const claudeAccounts: ClaudeAccountPoolView = {
    revision: 'rev-3',
    pool: {
        initialAccount: 'work', autoSwitch: true,
        profiles: [
            { id: 'work', email: 'you@example.com', trustGroup: 'Work', enabled: true },
            { id: 'personal', email: 'you+side@example.com', trustGroup: 'Personal', enabled: true },
            { id: 'team', email: 'team@example.com', trustGroup: 'Work', enabled: true },
        ],
    },
    usage: {
        work: { usageLimits: [{ kind: 'session', percent: 38, resetsAt: Math.floor((NOW + 2 * HOUR) / 1000), severity: 'normal', observedAt: NOW }, { kind: 'weekly_all', percent: 61, resetsAt: Math.floor((NOW + 3 * DAY) / 1000), severity: 'normal', observedAt: NOW }] },
        personal: { usageLimits: [{ kind: 'session', percent: 9, resetsAt: Math.floor((NOW + 4 * HOUR) / 1000), severity: 'normal', observedAt: NOW }, { kind: 'weekly_all', percent: 22, resetsAt: Math.floor((NOW + 5 * DAY) / 1000), severity: 'normal', observedAt: NOW }] },
        team: { usageLimits: [{ kind: 'session', percent: 87, resetsAt: Math.floor((NOW + 1 * HOUR) / 1000), severity: 'warning', observedAt: NOW }, { kind: 'weekly_all', percent: 74, resetsAt: Math.floor((NOW + 2 * DAY) / 1000), severity: 'normal', observedAt: NOW }] },
    },
}


export const b64 = (text: string) => {
    const bytes = new TextEncoder().encode(text)
    let binary = ''
    bytes.forEach((byte) => { binary += String.fromCharCode(byte) })
    return btoa(binary)
}
