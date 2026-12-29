/** The settings of the cleanup: <MATEMIND_HOME>/cleanup/config.json. Off (only the daily list) until somebody turns it on. */
import { existsSync, mkdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { z } from 'zod'
import { writePrivate } from '../backup/config'
import { BackupError } from '../backup/errors'
import { cleanupDir } from './run'

export const cleanupSchema = z.object({
    /** false: once a day the list, and no file is moved. */ on: z.boolean().default(false),
    days: z.number().int().min(7).max(3650).default(30),
    /**
     * Reports made before this moment are never cleaned, whatever else is said here: 2026-01-01T00:00:00Z. Without it
     * there is no such limit. For an instance that took over the reports of an older one.
     */ since: z.iso.datetime({ offset: true }).optional(),
    /** Reports the user brought back from the trash. Their files stay. */ kept: z.array(z.string()).default([]),
})
export type CleanupConfig = z.infer<typeof cleanupSchema>

/** `since` as a time, or null. */
export const sinceOf = (c: Pick<CleanupConfig, 'since'>): number | null => (c.since ? Date.parse(c.since) : null)

const file = (dataDir: string) => join(cleanupDir(dataDir), 'config.json')
export function readCleanup(dataDir: string): CleanupConfig {
    if (!existsSync(file(dataDir))) return cleanupSchema.parse({})
    // Broken: stop, and never fall back to a default that could move files.
    try { return cleanupSchema.parse(JSON.parse(readFileSync(file(dataDir), 'utf8'))) } catch { throw new BackupError('config', `${file(dataDir)} 读不了，内容坏了`) }
}
export function writeCleanup(dataDir: string, c: CleanupConfig): void {
    mkdirSync(cleanupDir(dataDir), { recursive: true, mode: 0o700 })
    writePrivate(file(dataDir), `${JSON.stringify(cleanupSchema.parse(c), null, 2)}\n`)
}
