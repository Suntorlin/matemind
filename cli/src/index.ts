#!/usr/bin/env bun

import './legacyEnv'
import { dirname } from 'node:path'
import { bundleEntry, holdBundle } from './bundle'
import { getCliArgs } from './utils/cliArgs'

/** Long-lived processes of their own; they stay on the source, whose files they read and compare. */
const FROM_SOURCE = new Set(['hub', 'server', 'runner', 'doctor'])

async function main(args: string[]): Promise<void> {
    if (args[0] === 'hook-forwarder') {
        // Claude starts this for every hook event, at least twice per tool call. It must not load the whole CLI
        // (0.5 s of CPU and 110 MB each time); it needs only this one file.
        const { runSessionHookForwarder } = await import('./claude/utils/sessionHookForwarder')
        return runSessionHookForwarder(args.slice(1))
    }
    const entry = FROM_SOURCE.has(args[0] ?? '') ? null : bundleEntry(dirname(import.meta.dir))
    if (entry) {
        let packed: typeof import('./commands/runCli') | null = null
        try {
            packed = await import(entry)
        } catch (error) {
            // Nothing has run yet, so the source can take over.
            console.error(`[bundle] ${entry} does not load, using the source:`, error instanceof Error ? error.message : error)
        }
        if (packed) {
            holdBundle(entry)
            return packed.runCli()
        }
    }
    const { runCli } = await import('./commands/runCli')
    return runCli()
}

void main(getCliArgs())
