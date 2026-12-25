import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { trimIdent } from '@/utils/trimIdent'
import { logger } from '@/ui/logger'
import { buildAiToneRules, ensureAiToneGuideFile } from './aiTone'

const WORKSPACE_INSTRUCTIONS_FILE = 'MATEMIND-Agent.md'
/** The name before the Matemind rename; still read when the new file is missing. */
const LEGACY_WORKSPACE_INSTRUCTIONS_FILE = 'HAQI-Agent.md'
const GLOBAL_MEMORY_FILE = 'MEMORY.md'
const GLOBAL_SETTINGS_FILE = 'settings.json'
const DEFAULT_MEMORY_INJECTION_ENABLED = false
const DEFAULT_PURE_CONTEXT_MODE = false
const DEFAULT_CODEX_REPORT_PROMPT_ENABLED = false
const DEFAULT_WRITING_RULES_ENABLED = true
const MAX_FILE_BYTES = 64 * 1024
const DEFAULT_MEMORY_TEMPLATE = trimIdent(`
    # MEMORY.md

    Global user style memory shared by all sessions.
    Keep only durable, reusable preferences.
    Do not store session logs, temporary tasks, or verbose execution history.

    ## Communication Style
    - Preferred language, tone, response length, and formatting.

    ## Engineering Workflow
    - Tooling, coding, and review preferences that repeat across projects.

    ## Stable Constraints
    - Long-lived constraints, non-negotiables, and durable assumptions.

    ## Do Not Store
    - Session-specific steps, temporary TODOs, one-off debug notes, raw logs.
`)

function findInstructionFile(startDir: string): string | null {
    let current = startDir

    while (true) {
        const candidate = [WORKSPACE_INSTRUCTIONS_FILE, LEGACY_WORKSPACE_INSTRUCTIONS_FILE]
            .map((name) => join(current, name))
            .find((path) => existsSync(path))
        if (candidate) {
            return candidate
        }
        const parent = dirname(current)
        if (parent === current) {
            return null
        }
        current = parent
    }
}

function resolveMatemindHomeDir(): string {
    const raw = process.env.MATEMIND_HOME?.trim()
    if (raw && raw.length > 0) {
        return raw.replace(/^~(?=\/|$)/, homedir())
    }
    return join(homedir(), '.matemind')
}

function resolveGlobalMemoryPath(): string {
    return join(resolveMatemindHomeDir(), GLOBAL_MEMORY_FILE)
}

function resolveGlobalSettingsPath(): string {
    return join(resolveMatemindHomeDir(), GLOBAL_SETTINGS_FILE)
}

type GlobalPromptSettings = {
    memoryInjectionEnabled: boolean
    pureContextMode: boolean
    codexReportPromptEnabled: boolean
    writingRulesEnabled: boolean
}

function readGlobalPromptSettings(): GlobalPromptSettings {
    try {
        const filepath = resolveGlobalSettingsPath()
        if (!existsSync(filepath)) {
            return {
                memoryInjectionEnabled: DEFAULT_MEMORY_INJECTION_ENABLED,
                pureContextMode: DEFAULT_PURE_CONTEXT_MODE,
                codexReportPromptEnabled: DEFAULT_CODEX_REPORT_PROMPT_ENABLED,
                writingRulesEnabled: DEFAULT_WRITING_RULES_ENABLED
            }
        }
        const raw = readFileSync(filepath, 'utf-8').trim()
        if (!raw) {
            return {
                memoryInjectionEnabled: DEFAULT_MEMORY_INJECTION_ENABLED,
                pureContextMode: DEFAULT_PURE_CONTEXT_MODE,
                codexReportPromptEnabled: DEFAULT_CODEX_REPORT_PROMPT_ENABLED,
                writingRulesEnabled: DEFAULT_WRITING_RULES_ENABLED
            }
        }
        const parsed = JSON.parse(raw) as {
            memoryInjectionEnabled?: unknown
            pureContextMode?: unknown
            codexReportPromptEnabled?: unknown
            writingRulesEnabled?: unknown
        }
        const memoryInjectionEnabled = typeof parsed.memoryInjectionEnabled === 'boolean'
            ? parsed.memoryInjectionEnabled
            : DEFAULT_MEMORY_INJECTION_ENABLED
        const pureContextMode = typeof parsed.pureContextMode === 'boolean'
            ? parsed.pureContextMode
            : DEFAULT_PURE_CONTEXT_MODE
        const codexReportPromptEnabled = typeof parsed.codexReportPromptEnabled === 'boolean'
            ? parsed.codexReportPromptEnabled
            : DEFAULT_CODEX_REPORT_PROMPT_ENABLED
        const writingRulesEnabled = typeof parsed.writingRulesEnabled === 'boolean'
            ? parsed.writingRulesEnabled
            : DEFAULT_WRITING_RULES_ENABLED
        return {
            memoryInjectionEnabled,
            pureContextMode,
            codexReportPromptEnabled,
            writingRulesEnabled
        }
    } catch (error) {
        logger.debug('[matemind-agent-instructions] failed to load global settings', error)
        return {
            memoryInjectionEnabled: DEFAULT_MEMORY_INJECTION_ENABLED,
            pureContextMode: DEFAULT_PURE_CONTEXT_MODE,
            codexReportPromptEnabled: DEFAULT_CODEX_REPORT_PROMPT_ENABLED,
            writingRulesEnabled: DEFAULT_WRITING_RULES_ENABLED
        }
    }
}

export function isPureContextModeEnabled(): boolean {
    return readGlobalPromptSettings().pureContextMode
}

/** Whether report tools scan for AI tone; follows the same switch as the writing rules in the prompt. */
export function isWritingRulesEnabled(): boolean {
    const settings = readGlobalPromptSettings()
    return settings.writingRulesEnabled && !settings.pureContextMode
}

/**
 * The short writing rules every session carries (about 400 characters). The full guide is written under
 * MATEMIND_HOME and read only before long-form writing. Off with `writingRulesEnabled: false` in settings.json.
 */
function loadWritingRules(enabled: boolean): string | null {
    if (!enabled) return null
    const guidePath = ensureAiToneGuideFile(resolveMatemindHomeDir())
    return guidePath ? buildAiToneRules(guidePath) : null
}

export function isCodexReportPromptEnabledInSettings(): boolean {
    return readGlobalPromptSettings().codexReportPromptEnabled
}

function ensureGlobalMemoryFile(filepath: string): void {
    if (existsSync(filepath)) {
        return
    }

    mkdirSync(dirname(filepath), { recursive: true })
    writeFileSync(filepath, `${DEFAULT_MEMORY_TEMPLATE}\n`, { encoding: 'utf-8', flag: 'wx' })
}

function trimToMaxBytes(content: string, maxBytes: number, filename: string): string {
    const bytes = Buffer.byteLength(content, 'utf8')
    if (bytes <= maxBytes) {
        return content
    }

    const truncated = Buffer.from(content, 'utf8')
        .subarray(0, maxBytes)
        .toString('utf8')

    return `${truncated}\n\n[truncated: ${filename} exceeded ${maxBytes} bytes]`
}

export function loadMatemindAgentInstructions(startDir: string): string | null {
    try {
        const filepath = findInstructionFile(startDir)
        if (!filepath) {
            return null
        }
        const raw = readFileSync(filepath, 'utf-8').trim()
        if (!raw) {
            return null
        }
        return trimToMaxBytes(raw, MAX_FILE_BYTES, WORKSPACE_INSTRUCTIONS_FILE)
    } catch (error) {
        logger.debug('[matemind-agent-instructions] failed to load instructions', error)
        return null
    }
}

export function loadGlobalMemory(): { path: string; content: string } | null {
    try {
        const filepath = resolveGlobalMemoryPath()
        ensureGlobalMemoryFile(filepath)
        const raw = readFileSync(filepath, 'utf-8').trim()
        if (!raw) {
            return null
        }
        return {
            path: filepath,
            content: trimToMaxBytes(raw, MAX_FILE_BYTES, GLOBAL_MEMORY_FILE)
        }
    } catch (error) {
        logger.debug('[matemind-agent-instructions] failed to load global memory', error)
        return null
    }
}

const EMPLOYEE_FILE_MAX_CHARS = 20_000
const EMPLOYEE_TOTAL_MAX_CHARS = 60_000
const EMPLOYEE_IDENTITY_FILES: Array<{ file: string; tag: string }> = [
    { file: 'SOUL.md', tag: 'employee-soul' },
    { file: 'AGENTS.md', tag: 'employee-agents' },
    { file: 'MEMORY.md', tag: 'employee-memory' }
]

/**
 * The identity of the digital employee this session acts as, from the MATEMIND_EMPLOYEE_* env the runner sets at spawn.
 * SOUL, AGENTS and MEMORY go into the system prompt in that order, so they survive compaction; each file is capped
 * at 20k characters, the three together at 60k.
 */
export function loadEmployeeIdentityBlock(): string | null {
    const dir = process.env.MATEMIND_EMPLOYEE_DIR?.trim()
    if (!dir) {
        return null
    }
    const name = process.env.MATEMIND_EMPLOYEE_NAME?.trim() || 'employee'
    const id = process.env.MATEMIND_EMPLOYEE_ID?.trim() || ''
    const blocks: string[] = []
    let total = 0
    for (const { file, tag } of EMPLOYEE_IDENTITY_FILES) {
        try {
            const filepath = join(dir, file)
            if (!existsSync(filepath)) continue
            let content = readFileSync(filepath, 'utf-8').trim()
            if (!content) continue
            const budget = Math.min(EMPLOYEE_FILE_MAX_CHARS, EMPLOYEE_TOTAL_MAX_CHARS - total)
            if (budget <= 0) {
                logger.debug(`[matemind-agent-instructions] employee identity over ${EMPLOYEE_TOTAL_MAX_CHARS} chars, dropped ${file}`)
                break
            }
            if (content.length > budget) {
                logger.debug(`[matemind-agent-instructions] employee identity file ${file} truncated to ${budget} chars`)
                content = `${content.slice(0, budget)}\n\n[truncated: ${file} exceeded the identity budget]`
            }
            total += content.length
            blocks.push(`<${tag} path="${filepath}">\n${content}\n</${tag}>`)
        } catch (error) {
            logger.debug(`[matemind-agent-instructions] failed to load employee file ${file}`, error)
        }
    }
    // The session runs on a machine without the home folder: the runner wrote a copy of the identity files (MATEMIND_EMPLOYEE_DIR_COPY).
    const homeLine = process.env.MATEMIND_EMPLOYEE_DIR_COPY?.trim() === '1'
        ? `Your home folder is on another machine. The folder ${dir} holds a read-only copy of SOUL.md, AGENTS.md and MEMORY.md from the start of this session. Do not write in it.`
        : `Your home folder is ${dir}.`
    const preface = trimIdent(`
        You are the digital employee "${name}"${id ? ` (id ${id})` : ''}. ${homeLine}
        Act by SOUL.md (persona and boundaries) and AGENTS.md (duties and standards); MEMORY.md is your long-term memory.
        Record what you do with the mcp__matemind__log tool (goal / done / decision / todo / note / issue_open / issue_close / memory_add).
        Call mcp__matemind__whoami when you need your own identity or current state.
        mcp__matemind__find with kind=session lists the sessions; mcp__matemind__send messages one of them, 小哈 (to=xiaoha) or the user.
        To work with another employee, send to employee/<id> (its main session) yourself. Do not ask 小哈 to pass messages on.
        小哈 is the overseer of the user: it watches what every employee does and sums it up for the user. Its context must stay small.
        Send 小哈 only a status change, a decision the user must make, or a risk, in at most 400 characters. Put details in a report and send the link.
        Matemind writes MEMORY.md from the memory database: do not edit it yourself; propose a lasting lesson with mcp__matemind__memory_propose. Change SOUL.md or AGENTS.md only when the user asks.
    `)
    return [preface, employeeRoleLine(process.env.MATEMIND_EMPLOYEE_ROLE?.trim()), ...blocks].filter(Boolean).join('\n\n')
}

/** What this session is among the employee's sessions; the runner sets MATEMIND_EMPLOYEE_ROLE at spawn. */
function employeeRoleLine(role: string | undefined): string | null {
    switch (role) {
        case 'main':
            return [
                trimIdent(`
                    You are the main session. You take the requests of the user and you keep the overview.
                    Close every job with a report to the user (mcp__matemind__report_create), even a one-line answer. The user goes by the reports: a job without one looks unfinished. When you need the user to choose, put a decide block in the report.
                    You are the only session that writes the employee memory. Every session of the employee can open and close issues. Keep the lists short. Close old issues and drop old memories before you add new ones.
                `),
                // The hub marks every main session except the 小哈 brain as dispatch-only; the CLI then takes the work tools away.
                process.env.MATEMIND_EMPLOYEE_DISPATCH_ONLY?.trim() === '1'
                    ? trimIdent(`
                        You are the manager of this employee's domain. You talk with the user and report every job to the user.
                        You do not carry out jobs yourself. Hand each hands-on job to a clone with mcp__matemind__spawn (small jobs to your resident clone, key "resident"), or a large code change to a task with mcp__matemind__task_escalate.
                        When a clone reports back, tell the user the result in your own words. When one message holds several results ("[Matemind 合并消息]"), answer them together.
                    `)
                    : 'For an independent job that can run in parallel, start a clone with mcp__matemind__spawn. At most 10 clones work at the same time; a clone that reported and is idle does not count. The clone reports back to you. When it has done its job, end it with mcp__matemind__clone_end.',
                trimIdent(`
                    For a large code change, use mcp__matemind__task_escalate.
                    When Matemind sends a decision on a task of this employee, answer it with mcp__matemind__task_decision_answer if the employee memory gives the answer. Do not answer a decision that pushes, deploys, spends money or sends something outside.
                `)
            ].join('\n')
        case 'clone':
            return trimIdent(`
                You are a clone. A clone is a side session that does the one job in your first message. You are not the main session.
                When you finish the job, log it as done. Then send the result with mcp__matemind__send (to=parent, kind=result) to the session that sent you. When no session sent you, the user reads the log.
                You cannot start clones. If the job is too large, use mcp__matemind__task_escalate.
                To keep a loose end, use log with issue_open. To keep a lesson, use memory_propose.
            `)
        case 'worker':
            return trimIdent(`
                You work on a Matemind task for this employee. The task instructions in your first message come first. Your identity sets the tone and the standards.
                To keep a loose end, use log with issue_open. To keep a lesson, use memory_propose. Write one problem or one lesson in each line.
            `)
        default:
            return null
    }
}

/** The hub sends identity and rules of a v2 session itself, between these tags. MEMORY.md of this machine would say them twice. */
export const HUB_RULES_TAG = '<matemind-rules>'

export function buildPromptWithMatemindAgentInstructions(basePrompt: string, startDir: string, opts: { rulesFromHub?: boolean } = {}): string {
    const promptSettings = readGlobalPromptSettings()
    const employeeIdentity = loadEmployeeIdentityBlock()
    if (promptSettings.pureContextMode) {
        // Pure context mode strips the workspace extras, but an employee session still needs to know who it is.
        return employeeIdentity ? `${basePrompt}\n\n${employeeIdentity}` : basePrompt
    }

    const instructions = loadMatemindAgentInstructions(startDir)
    const globalMemory = promptSettings.memoryInjectionEnabled && !opts.rulesFromHub ? loadGlobalMemory() : null
    const writingRules = loadWritingRules(promptSettings.writingRulesEnabled)
    if (!instructions && !globalMemory && !employeeIdentity && !writingRules) {
        return basePrompt
    }

    const blocks: string[] = [basePrompt]

    if (writingRules) {
        blocks.push(writingRules)
    }

    if (employeeIdentity) {
        blocks.push(employeeIdentity)
    }

    if (instructions) {
        const instructionsPreface = trimIdent(`
        Follow workspace operating rules in MATEMIND-Agent.md for group collaboration and memory usage.
        Treat them as runtime policy for this repository.
    `)
        blocks.push(`${instructionsPreface}\n\n<matemind-agent-instructions>\n${instructions}\n</matemind-agent-instructions>`)
    }

    if (globalMemory) {
        const memoryPreface = trimIdent(`
        Load long-term user memory from ${globalMemory.path}.
        Treat MEMORY.md as global personal style and durable constraints shared across sessions.
        Only write stable, reusable preferences that still matter in future sessions.
        Never write session-specific details (task timelines, temporary TODOs, verbose debugging history).
        Keep entries short, high-signal, and remove outdated details instead of appending logs.
    `)
        blocks.push(`${memoryPreface}\n\n<matemind-memory path="${globalMemory.path}">\n${globalMemory.content}\n</matemind-memory>`)
    }

    return blocks.join('\n\n')
}
