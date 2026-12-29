/**
 * monitor context: rule table, rule engine, self-heal, ops read models, daily health check.
 * - install: seed the rule rows (INSERT OR IGNORE: config rows the user changed stay as they are),
 *   register predicates and heal actions, register routes and the tick.
 * - Each tick: guards on new events, due patrols, and the morning health digest.
 */
import type { RuleHit } from '@matemind/protocol/v2'
import type { V2Module } from '../kernel/ports'
import { RuleEngine } from './engine'
import { buildPredicates } from './predicates'
import { buildHeals, buildLocalHeals } from './heals'
import { seedRules } from './rules'
import { opsOverview, opsRules, patchRule } from './ops'
import { healthDays, maybeDigest } from './health'

export const monitorModule: V2Module = {
    name: 'monitor',
    install(kernel, wiring) {
        seedRules(kernel.db, kernel.clock.now())
        for (const [name, p] of Object.entries(buildPredicates(kernel.db, () => kernel.openAsks?.lines() ?? []))) {
            if (!kernel.predicates.has(name)) kernel.predicates.register(name, p)
        }
        // Outbox row id = (topic, target, time): the rule cooldown already spaces heals of one target,
        // and the id lets the handler stay idempotent when the dispatcher retries.
        const outboxId = (topic: string, hit: RuleHit) => `mon:${topic}:${hit.target}:${kernel.clock.now()}`
        for (const [name, h] of Object.entries({ ...buildHeals(kernel.outbox, outboxId), ...buildLocalHeals(kernel.db, kernel.clock) })) {
            if (!kernel.heals.has(name)) kernel.heals.register(name, h)
        }

        const engine = new RuleEngine(kernel)
        const digest = { lastDay: null as string | null }
        wiring.onTick('monitor.rules', async (now) => {
            await engine.tick(now)
            maybeDigest(kernel, now, digest)
        })

        wiring.router.handle('opsOverview', async () => opsOverview(kernel.db, kernel.namespace, kernel.clock.now()))
        wiring.router.handle('opsRules', async () => ({ items: opsRules(kernel.db, kernel.namespace, kernel.clock.now()) }))
        wiring.router.handle('opsRulePatch', async ({ params, body }) => patchRule(kernel.db, params.key ?? '', body, kernel.clock.now()))
        wiring.router.handle('healthDaily', async ({ query }) => ({ items: healthDays(kernel.db, kernel.namespace, kernel.clock.now(), query.days) }))
    },
}
