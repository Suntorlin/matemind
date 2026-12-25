import { join } from 'node:path'
import { Hono } from 'hono'
import { configuration } from '../../configuration'
import type { WebAppEnv } from '../middleware/auth'
import { UsageKeeper } from '../../usage/usageKeeper'
import { scanUsageOverview } from '../../usage/usageScanner'
import { withUsageCostEstimate } from '../../usage/usageCostEstimate'

const keeper = new UsageKeeper(() => join(configuration.dataDir, 'usage-overview.json'), () => scanUsageOverview())

function parseForceRefresh(raw: string | undefined): boolean {
    if (!raw) return false
    const normalized = raw.trim().toLowerCase()
    return normalized === '1'
        || normalized === 'true'
        || normalized === 'yes'
}

export function createUsageRoutes(): Hono<WebAppEnv> {
    const app = new Hono<WebAppEnv>()

    app.get('/usage/overview', async (c) => {
        const forceRefresh = parseForceRefresh(c.req.query('refresh'))

        try {
            const { value, counting } = await keeper.get(forceRefresh)
            const overviewWithEstimate = await withUsageCostEstimate(value)
            return c.json({
                success: true,
                overview: overviewWithEstimate,
                counting
            })
        } catch (error) {
            return c.json({
                success: false,
                error: error instanceof Error ? error.message : 'Failed to compute usage overview'
            }, 500)
        }
    })

    return app
}
