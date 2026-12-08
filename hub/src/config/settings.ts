import { existsSync } from 'node:fs'
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'

export interface Settings {
    machineId?: string
    machineIdConfirmedByServer?: boolean
    runnerAutoStartWhenRunningHappy?: boolean
    cliApiToken?: string
    memoryInjectionEnabled?: boolean
    pureContextMode?: boolean
    experimentalClaudeLoginShell?: boolean
    codexReportPromptEnabled?: boolean
    /** Short anti-AI-tone writing rules in every session prompt, plus the scan on report_create / report_update. On unless set to false. */
    writingRulesEnabled?: boolean
    previewEnabled?: boolean
    /** System switch: every session starts (and resumes) with every permission granted. On unless set to false. */
    alwaysYolo?: boolean
    /** Memory capture: off, or record (Jev judges, nothing is injected yet); projects that may capture. */
    memoryCapture?: {
        mode?: 'off' | 'record'
        projects?: string[]
        jevApiKey?: string
        /** The user's messages up to this time were read for memories. */
        userCursor?: number
        /** When the user was last told that memories wait for approval, and how many were waiting then. */
        reviewNotifiedAt?: number
        reviewNotifiedCount?: number
    }
    vapidKeys?: {
        publicKey: string
        privateKey: string
    }
    // Server configuration (persisted from environment variables)
    telegramBotToken?: string
    telegramNotification?: boolean
    listenHost?: string
    listenPort?: number
    publicUrl?: string
    reportPublicBaseUrl?: string
    /** Feishu/Lark custom bot for scheduled-task failures. Kept here, never in the repository. */
    alertWebhook?: {
        url?: string
        /** A macOS keychain generic password holding the URL, in place of `url`. */
        keychainService?: string
        secret?: string
    }
    /**
     * Handoff reports are copied into this notes folder (an Obsidian vault or any folder of markdown files) after
     * their session ends. `index` and `inbox` are relative to `root`. Off when `root` is unset.
     */
    handoffNotes?: {
        root?: string
        index?: string
        inbox?: string
        /** IANA time zone for dates in the index and file names; the machine's zone when unset. */
        timeZone?: string
        /** Shown after the time in the index, such as JST. */
        zoneLabel?: string
    }
    corsOrigins?: string[]
    // Legacy field names (for migration, read-only)
    webappHost?: string
    webappPort?: number
    webappUrl?: string
}

export function getSettingsFile(dataDir: string): string {
    return join(dataDir, 'settings.json')
}

/**
 * Read settings from file, preserving all existing fields.
 * Returns null if file exists but cannot be parsed (to avoid data loss).
 */
export async function readSettings(settingsFile: string): Promise<Settings | null> {
    if (!existsSync(settingsFile)) {
        return {}
    }
    try {
        const content = await readFile(settingsFile, 'utf8')
        return JSON.parse(content)
    } catch (error) {
        // Return null to signal parse error - caller should not overwrite
        console.error(`[WARN] Failed to parse ${settingsFile}: ${error}`)
        return null
    }
}

export async function readSettingsOrThrow(settingsFile: string): Promise<Settings> {
    const settings = await readSettings(settingsFile)
    if (settings === null) {
        throw new Error(
            `Cannot read ${settingsFile}. Please fix or remove the file and restart.`
        )
    }
    return settings
}

/**
 * Write settings to file atomically (temp file + rename)
 */
export async function writeSettings(settingsFile: string, settings: Settings): Promise<void> {
    const dir = dirname(settingsFile)
    if (!existsSync(dir)) {
        await mkdir(dir, { recursive: true, mode: 0o700 })
    }

    const tmpFile = settingsFile + '.tmp'
    await writeFile(tmpFile, JSON.stringify(settings, null, 2))
    await rename(tmpFile, settingsFile)
}
