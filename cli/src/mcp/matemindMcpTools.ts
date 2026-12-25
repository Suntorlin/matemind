import { z } from 'zod'

const HTML_PATH_DESCRIPTION = 'Absolute path of a full HTML page (up to 10 MB) on this machine. The share link then shows this page in place of the markdown, and keeps the same link when you update it. Use a page only when markdown cannot show the content, for example a gallery or an interactive prototype. The page must use the Matemind report look: put <link rel="stylesheet" href="/share/r/_kit/report.css"> in the head, put the content in <div class="layout"><main class="doc">, and put <script src="/share/r/_kit/report.js" defer></script> at the end of the body. Do not write your own fonts, colors or page layout.'

/** A full HTML page that does not link the report kit gets this line in the tool result, so the agent fixes it. */
export function reportKitWarning(html: string | undefined): string {
    if (!html || html.includes('/share/r/_kit/report.css')) return ''
    return '\n\nWarning: this HTML page does not use the Matemind report look. Add <link rel="stylesheet" href="/share/r/_kit/report.css">, put the content in <div class="layout"><main class="doc">, add <script src="/share/r/_kit/report.js" defer></script>, and remove your own fonts, colors and layout. Then call report_update with the same html_path. If markdown can show the content, use markdown and remove the page (html_path "").'
}

export const changeTitleInputSchema: z.ZodTypeAny = z.object({
    title: z.string().describe('The new title for the chat session'),
    short_title: z.string().optional().describe('The same title in a few words (at most 6 Chinese characters or 3 English words), for narrow places such as avatar captions')
})

export const HANDOFF_DESCRIPTION = "Mark the report as a handoff. After the session ends, Matemind copies the report markdown word for word into the user's notes folder (Obsidian) and adds one line to the notes index. Do not write the notes folder yourself. Keep the markdown complete: a report with only an HTML page is not copied. Fields merge with the handoff fields already on the report."

export const reportHandoffSchema: z.ZodTypeAny = z.object({
    folder: z.string().min(1).max(500).optional().describe('Folder in the notes folder, relative to its root, that already exists. Get choices from handoff_folders.'),
    summary: z.string().min(1).max(600).optional().describe('The one-line index entry: the result and key numbers, risks, and what the user must decide.'),
    short_title: z.string().min(1).max(60).optional().describe('Short link text for the index line. The report title is used when not set.')
}).describe(HANDOFF_DESCRIPTION)

export const handoffFoldersInputSchema: z.ZodTypeAny = z.object({})

export const REPORT_CREATE_DESCRIPTION = [
    'Create a markdown report and a public share link (/share/r/<token>, for example <report-public-base-url>/share/r/FrG7h-uOFtuKw0Ay1S8NNWhuBB9uNgDq).',
    'Write the report in markdown. Do not use html_path for layout. The share page lays the markdown out in the Matemind style and adds a table of contents, a note on each block, and a button that sends the notes of the reader back to this session.',
    'Structure: the title states the result. The first paragraph states the conclusion and the key numbers. Then one "## " part for each topic; the first sentence of a part is its conclusion. Evidence comes after the conclusion. Logs, code and long lists go last, in a details block. Decisions for the user go at the end.',
    'Layout blocks are fenced blocks with these languages. Inside split and cards, a line "---" starts the next part.',
    '- stats: one tile per line, "value | label | note". A "*" at the start of a line marks the key number. Use it for 2 to 4 key numbers.',
    '- bars: one bar per line, "label | value". A "*" marks the bar to read.',
    '- timeline: one step per line, "when | what | state". The state is done, now, next or blocked.',
    '- split: two columns, an image and its text, or before and after.',
    '- cards: 2 to 4 parallel options. A heading with (推荐) marks the option you suggest.',
    '- details <title>: content that stays folded until the reader opens it. When it holds a code block, open and close it with four backticks.',
    '- decide: the first line is the question, each "- " line is an option, "(推荐)" marks the option you suggest. The reader picks an option on the page.',
    'Callouts: "> [!NOTE]", "> [!TIP]", "> [!IMPORTANT]", "> [!WARNING]", "> [!CAUTION]" as the first line of a quote. A plain ">" is a quotation.',
    'Images: one image on its own line is a figure. Images on adjacent lines, with no empty line between them, make a gallery. To show a screenshot, a video or an audio file, write its absolute local path in the text: ![caption](/abs/path.png). The tool uploads each file and puts it in place, in the same call. report_add_asset is only for files given as base64.',
    'Tables: put the options in the columns. A header with (推荐) marks that column. A cell with only a status word (通过, 失败, 进行中, 未开始) becomes a coloured label.',
    'The full guide with examples is at /share/r/_kit/guide.md on the host of the share link. The tool result gives layout hints; follow them with report_update.'
].join('\n')

const LAYOUT_FENCES = new Set(['stats', 'bars', 'timeline', 'split', 'cards', 'details', 'decide'])

/** Short hints when a markdown report breaks the layout rules. The agent sees them in the tool result. */
export function reportLayoutHints(markdown: string | undefined): string {
    if (!markdown || !markdown.trim()) return ''
    const hints: string[] = []
    const lines = markdown.split('\n')

    const parts = (markdown.match(/^## /gm) ?? []).length
    if (markdown.length > 1500 && parts < 2) {
        hints.push('Split the report into parts with "## " headings.')
    }

    const top = lines.findIndex((line) => line.trim())
    const start = /^#\s/.test(lines[top]?.trim() ?? '') ? top + 1 : top
    const first = lines.slice(start).find((line) => line.trim())?.trim() ?? ''
    if (/^(\||[-*+]\s|\d+\.\s|#{2,}\s|```|~~~|!\[)/.test(first)) {
        hints.push('Start with one paragraph that states the result and the key numbers, before any heading, list, table or image.')
    }

    // Top-level fences: a long code or log block that is not folded, and the layout blocks that are skipped.
    let longCode = false
    let fence: { mark: string; lang: string; start: number } | null = null
    let tableRows = 0
    let longTable = false
    let lonelyImages = 0
    let lonelyRun = 0
    let previousBlank = true
    lines.forEach((raw, index) => {
        const line = raw.trim()
        if (fence) {
            if (line.startsWith(fence.mark) && /^(`+|~+)$/.test(line) && line.length >= fence.mark.length) {
                if (!LAYOUT_FENCES.has(fence.lang) && index - fence.start - 1 > 20) longCode = true
                fence = null
            }
            return
        }
        const open = /^(`{3,}|~{3,})\s*(\S*)/.exec(line)
        if (open) {
            fence = { mark: open[1] ?? '```', lang: (open[2] ?? '').toLowerCase(), start: index }
            return
        }
        tableRows = line.startsWith('|') ? tableRows + 1 : 0
        if (tableRows > 17) longTable = true
        // An image alone in its paragraph, right after another lone image, should have been one gallery.
        const lonely = /^!\[[^\]]*\]\([^)]*\)$/.test(line) && previousBlank && !(lines[index + 1] ?? '').trim().startsWith('![')
        if (lonely) {
            lonelyRun += 1
            lonelyImages = Math.max(lonelyImages, lonelyRun)
        } else if (line) {
            lonelyRun = 0
        }
        previousBlank = !line
    })
    if (longCode) hints.push('Put code or logs longer than 20 lines in a details block (four backticks, language details).')
    if (longTable) hints.push('Keep only the key rows of a long table in the text. Put the full table in a details block.')
    if (lonelyImages >= 3) hints.push('Put screenshots that belong together on adjacent lines, with no empty line between them, to make a gallery.')

    return hints.length > 0 ? `\n\nLayout hints:\n${hints.map((hint) => `- ${hint}`).join('\n')}` : ''
}

export const REPORT_ADD_ASSET_DESCRIPTION = 'Add an image, video, audio or other file to a report. Give the file as source_path, content_base64 or content_data_url. The result contains markdownRef, which is asset://<id>. Put each file in the report text at the place where the reader needs it. Use ![caption](asset://<id>) for an image, a video or an audio file. Use [name](asset://<id>) for other files. Then call report_update with the new markdown. The share page shows images in the text and plays video and audio in the text. The page puts each file that the markdown does not use in an Assets list at the end of the page. Do not tell the reader to look at that list or at "the attachment below".'

export const HANDOFF_FOLDERS_DESCRIPTION = "List the folders of the user's notes folder that a handoff report of this session can go to: the folders this project used before, then the folders the notes index links to. Use one of them as handoff.folder in report_create or report_update."

export const reportCreateInputSchema: z.ZodTypeAny = z.object({
    session_id: z.string().min(1).max(255).optional(),
    task_id: z.string().min(1).max(120).optional(),
    title: z.string().min(1).max(200).optional(),
    status: z.string().min(1).max(40).optional(),
    markdown: z.string().max(400_000).optional(),
    html_path: z.string().min(1).max(1000).optional().describe(HTML_PATH_DESCRIPTION),
    metadata: z.unknown().optional(),
    handoff: reportHandoffSchema.optional(),
    share_expires_in_hours: z.number().positive().max(24 * 365).optional().describe('Hours until the public link expires. At most 72 (3 days), which is also the default.')
})

export const memoryProposeInputSchema: z.ZodTypeAny = z.object({
    text: z.string().min(4).max(400).describe('One short sentence to remember'),
    said_by_user: z.boolean().optional().describe('True when the user said it in so many words')
})

export const memorySearchInputSchema: z.ZodTypeAny = z.object({
    query: z.string().min(1).max(500).describe('What to look up, in any language'),
    limit: z.number().int().min(1).max(20).optional().describe('Most results to return (default 8)'),
    tag: z.string().min(1).max(40).optional().describe('Only memories with this tag, such as the tag of the current task')
})

export const MEMORY_SEARCH_DESCRIPTION = "Search the user's long-term memory by meaning (Chinese and English both match). Use it to look up the user's rules, preferences and lessons about this project before you decide how to do something. Each result shows its level (fact, experience, principle), scope and status (active; pending = waiting for the user; candidate = on trial, not yet confirmed)."

export const MEMORY_PROPOSE_DESCRIPTION = "Offer one sentence for the user's long-term memory: a standing preference or rule the user stated, or a durable lesson or fact about this project. Matemind decides whether it is a fact, experience or principle, global or for this project, and may hold it for the user's review. Not for task progress, temporary details, secrets, or anything the code or git history already shows."

export const whoamiInputSchema: z.ZodTypeAny = z.object({})

export const WHOAMI_DESCRIPTION = 'Show who you are in Matemind: your address, your role, your machine, your groups with their latest note, and the tools you can use. In a session of a digital employee, it also shows the employee state package and the open issues. Use it at the start of a job, and when you do not know what you can do. All sessions can use it. It changes nothing.'

export const logInputSchema: z.ZodTypeAny = z.object({
    kind: z.enum(['goal', 'done', 'decision', 'todo', 'issue_open', 'issue_close', 'memory_add', 'memory_drop', 'note']).describe('What the line records. issue_open, issue_close, memory_add and memory_drop also change the issue list or the employee memory.'),
    text: z.string().min(1).max(2000).describe('One short line. For issue_close and memory_drop, put the first 8 characters of the id here.'),
    ref: z.string().min(1).max(500).optional().describe('Optional reference: a file, a link or a close note. For memory_add: principle, experience or fact.')
})

export const LOG_DESCRIPTION = [
    'Write one line into your run log as a digital employee. Use goal, done, decision, todo or note for the record.',
    'Use issue_open for a loose end. Write one problem in each line, with 120 characters at most. Use memory_add for a lesson or a fact that the employee must keep. Write one rule or one fact, with 200 characters at most.',
    'Every session of the employee can use issue_open. The issue list holds 10 issues at most. When it is full, the tool refuses the new issue. Then use issue_close to remove an old issue first.',
    'Only the main session can use memory_add and memory_drop. The employee memory holds 20 memories or 3000 characters at most. Other sessions use memory_propose for a lesson.',
    'Use issue_close to close an issue. Put the first 8 characters of the issue id in text. Every session can close an issue.',
    'Use memory_drop to archive a memory. Put the first 8 characters of the memory id in text.',
    'The same open issue logged again only raises its count. The tool does not make a second line for it.'
].join(' ')

export const spawnInputSchema: z.ZodTypeAny = z.object({
    task: z.string().min(1).max(20_000).describe('The one job the clone does, with everything it needs to know'),
    title: z.string().min(1).max(80).optional().describe('Short name of the job; shown in the session list'),
    key: z.string().regex(/^[A-Za-z0-9_-]{1,40}$/).optional().describe('Optional name of a long-lived clone: the next job with the same key goes to it while it is alive. The key "resident" is your resident clone: it keeps its context, comes back when it went offline, and does not count against the clone limit'),
    machine: z.string().min(1).max(200).optional().describe('The machine the clone runs on: a machine id or a machine name from find kind=machine, for example "vm-1". Leave it out to run on your own machine. The machine must be online'),
    directory: z.string().min(1).max(1000).optional().describe('The working folder of the clone, as an absolute path on the machine it runs on. Leave it out to use your own folder, or the home folder of the other machine when machine is set')
})

export const SPAWN_DESCRIPTION = 'Start a clone of yourself: a new session with your identity that does one job in parallel. The clone sends its result back to you with send (to=parent, kind=result). Only 小哈 and the main session of an employee can use it. At most 10 clones work at the same time: a clone that has not sent its result, or is busy, takes a place; a clone that sent its result and is idle does not. A clone cannot start clones. When a clone has done its job, end it with clone_end. Use it for independent jobs. For large code changes, use task_escalate. Set machine when the job needs something that is only on another machine: a token, a login, data, a tool or a repository. The clone then runs on that machine with your identity (a copy of SOUL.md, AGENTS.md and MEMORY.md) and with an account of that machine. Its log and its result come back to you as usual. Paths are not shared between machines: put what the clone needs in task, not a path on your machine. An offline machine is refused with the code offline.'

export const cloneEndInputSchema: z.ZodTypeAny = z.object({
    clone: z.string().min(1).max(200).describe('The clone to end: session/<id> or the session id, as spawn returned it')
})

export const CLONE_END_DESCRIPTION = 'End a clone that you started with spawn, when it has done its job. Matemind archives the clone: its process stops, its history stays, and it can be resumed. Only 小哈 and the main session of an employee can use it, and only for clones that they started. A clone that is busy, or that asked something and may wait for the answer, is refused with a next step. A clone that already ended gives outcome already_ended. Idle clones that sent their result are also archived automatically after 24 hours.'

export const findInputSchema: z.ZodTypeAny = z.object({
    kind: z.enum(['session', 'employee', 'machine', 'group', 'task', 'schedule', 'report']).describe('What to list'),
    query: z.string().max(200).optional().describe('Words that must be in the name or title, for example "acme 部署"'),
    limit: z.number().int().min(1).max(100).optional().describe('Most items to return (default 30)')
})

export const FIND_DESCRIPTION = 'List the items of one kind in this Matemind workspace: session, employee, machine, group, task, schedule or report. Use query to keep only the items with these words in the name or title. Each line starts with the address of the item. Use that address in get and in send. All sessions can use it. It shows names and states only, never the text of a conversation. It changes nothing.'

export const getInputSchema: z.ZodTypeAny = z.object({
    ref: z.string().min(1).max(200).describe('The address of the item, for example session/<id>, employee/<id>, task/<id>, schedule/<id> or report/<id>'),
    turns: z.number().int().min(0).max(10).optional().describe('For a session: how many of its last turns to add (0 to 10)')
})

export const GET_DESCRIPTION = 'Show the details of one item. Give its address in ref: session/<id>, employee/<id>, machine/<id>, group/<id>, task/<id>, schedule/<id> or report/<id>. For a session, set turns to add its last turns. Only 小哈 and the sessions of the same employee can read the turns of a session. For a report, it shows the markdown. It changes nothing.'

export const statsInputSchema: z.ZodTypeAny = z.object({
    view: z.enum(['attention', 'load', 'health']).describe('attention: what waits for the user; load: live and busy sessions per machine; health: tasks and scheduled runs of the last 7 days')
})

export const STATS_DESCRIPTION = 'Show numbers about the whole workspace. view=attention: what waits for the user (decisions, drafts, reports to accept, sessions that wait for an answer). view=load: live and busy sessions on each machine. view=health: tasks and scheduled runs of the last 7 days, done and failed. Only 小哈 and the main session of an employee can use it. It changes nothing.'

export const sendInputSchema: z.ZodTypeAny = z.object({
    to: z.string().min(1).max(200).describe('xiaoha, user, parent, session/<id>, employee/<id>, employee/<id>/all, group/<id> or task/<id>'),
    kind: z.enum(['ask', 'tell', 'result', 'notify']).optional().describe('ask: you need an answer; tell (default): no answer needed; result: the answer to an ask; notify: a reminder, only to=user'),
    text: z.string().min(1).max(20_000).describe('The message: a job, a question or a result. Put everything the reader needs in it.'),
    thread: z.string().regex(/^[A-Za-z0-9_-]{1,40}$/).optional().describe('For kind=result: the thread of the ask you answer'),
    deadline_minutes: z.number().int().min(1).max(1440).optional().describe('For kind=ask: minutes to wait for the answer (default 30)')
})

export const SEND_DESCRIPTION = [
    'Send a message to another session through Matemind. Write the address in to:',
    '- xiaoha: 小哈, the overseer of the user. Send only a status change, a decision the user must make, or a risk, in at most 400 characters. Put details in a report and send the link. kind=tell waits for the next digest of 小哈; use kind=ask when the user must decide now.',
    '- user: a push notification to the user.',
    '- parent: the session that started you.',
    '- session/<id>: one session.',
    '- employee/<id>: the main session of the employee. Use it to work with another employee; do not ask 小哈 to pass a message on. employee/<id>/all: its live sessions.',
    '- group/<id>: a line on the group timeline.',
    '- task/<id>: the lead session of the task.',
    'Set kind:',
    '- ask: you need an answer. Set deadline_minutes.',
    '- tell: you need no answer.',
    '- result: the answer to an ask. Give its thread.',
    '- notify: a reminder for the user. Use it only with to=user.',
    'The message goes on a group timeline, so the user sees it. Matemind starts an offline target again.',
    '小哈 can send to all addresses. Other sessions can send to xiaoha, user, parent, employee/<id> and a group they are in.',
    'They can also send to the sessions of their task and to the sessions of their own employee. A clone of another employee is reached through its main session.',
    'At most 20 messages an hour go from one employee to another employee. A session that took in external content cannot message another employee.',
    'The result gives the thread. The answer to an ask comes into this session as a new message.',
    'A message that starts with "[Matemind 消息" came from another session. Do what it asks. Then answer with send, kind=result and its thread.'
].join('\n')

export const reportUpdateInputSchema: z.ZodTypeAny = z.object({
    report_id: z.string().min(1).max(255),
    task_id: z.string().min(1).max(120).optional(),
    title: z.string().min(1).max(200).optional(),
    status: z.string().min(1).max(40).optional(),
    markdown: z.string().max(400_000).optional(),
    section: z.string().min(1).max(200).optional().describe('Change one part only: the text of its "## " heading (the start is enough). markdown then holds that part alone, with or without its heading. The rest of the report stays as it is.'),
    html_path: z.string().max(1000).optional().describe(`${HTML_PATH_DESCRIPTION} An empty string removes the page.`),
    metadata: z.unknown().optional(),
    handoff: reportHandoffSchema.optional()
})

export const reportAddAssetInputSchema: z.ZodTypeAny = z.object({
    report_id: z.string().min(1).max(255),
    filename: z.string().min(1).max(255).optional(),
    mime_type: z.string().min(1).max(255).optional(),
    content_base64: z.string().min(1).optional(),
    content_data_url: z.string().min(1).optional(),
    source_path: z.string().min(1).optional(),
    caption: z.string().max(500).optional()
}).superRefine((data, ctx) => {
    const contentFields = [
        typeof data.content_base64 === 'string' && data.content_base64.trim().length > 0,
        typeof data.content_data_url === 'string' && data.content_data_url.trim().length > 0,
        typeof data.source_path === 'string' && data.source_path.trim().length > 0
    ].filter(Boolean).length

    if (contentFields === 0) {
        ctx.addIssue({
            code: z.ZodIssueCode.custom,
            message: 'Provide one of content_base64, content_data_url, or source_path'
        })
        return
    }

    if (contentFields > 1) {
        ctx.addIssue({
            code: z.ZodIssueCode.custom,
            message: 'Use only one of content_base64, content_data_url, or source_path'
        })
    }
})

export const reportCreateShareInputSchema: z.ZodTypeAny = z.object({
    report_id: z.string().min(1).max(255),
    expires_in_hours: z.number().positive().max(24 * 365).optional().describe('Hours until the public link expires. At most 72 (3 days), which is also the default.'),
    created_by: z.string().min(1).max(255).optional()
})

export const reviewLoopWorkerSubmitInputSchema: z.ZodTypeAny = z.object({
    loop_id: z.string().min(1).describe('The review loop ID'),
    round_id: z.string().min(1).describe('The current round ID'),
    raw_response: z.string().describe('Your complete response/output'),
    summary: z.string().optional().describe('Brief summary of what you did'),
    diff: z.string().describe('Git diff of changes made'),
    files_changed: z.array(z.string()).describe('List of files changed'),
    commands: z.array(z.object({
        command: z.string(),
        exit_code: z.number(),
        stdout: z.string(),
        stderr: z.string()
    })).describe('Commands executed and their results'),
    exit_status: z.enum(['success', 'error']).describe('Overall execution status')
})

export const taskDraftSubmitInputSchema: z.ZodTypeAny = z.object({
    task_id: z.string().min(1).max(40).describe('The task id from the guide message'),
    tag: z.string().min(1).max(40).optional().describe('The tag you picked for the task (lowercase); leave out when the guide message says the user set it'),
    repo_path: z.string().min(1).max(500).optional().describe('Absolute path of the repository you picked, when the guide message asks you to pick one'),
    machine_id: z.string().min(1).max(100).optional().describe('The id of the machine you picked, when the guide message asks you to pick one; repo_path is then the path on that machine'),
    machine_reason: z.string().min(1).max(80).optional().describe('One line on why you picked that machine'),
    goal: z.string().min(1).max(120).describe('One sentence: what the task achieves'),
    non_goals: z.array(z.string().min(1).max(200)).max(3).optional().describe('What the task does not do (at most 3)'),
    criteria: z.array(z.object({
        text: z.string().min(1).max(300).describe('One acceptance criterion that can be checked'),
        source: z.enum(['principle', 'repo', 'inferred']).describe('principle = from a user principle; repo = from a repository convention file; inferred = your own guess'),
        source_ref: z.string().min(1).max(200).optional().describe('The principle id or the file name'),
        verify: z.string().min(1).max(300).describe('How to check it: a command, a page or data')
    })).min(3).max(6).describe('3 to 6 acceptance criteria'),
    questions: z.array(z.object({
        id: z.string().min(1).max(40),
        text: z.string().min(1).max(200).describe('Only what the context and the repository cannot settle'),
        options: z.array(z.object({
            id: z.string().min(1).max(40),
            label: z.string().min(1).max(80),
            good: z.string().min(1).max(100).optional().describe('What picking this option gains'),
            cost: z.string().min(1).max(100).optional().describe('What it costs')
        })).min(2).max(4),
        default: z.string().min(1).max(40).describe('The id of the default option'),
        precedent_ref: z.string().min(1).max(80).optional().describe('The experience id the default comes from')
    })).max(3).optional().describe('At most 3 choice questions for the user')
})

export const taskPlanSubmitInputSchema: z.ZodTypeAny = z.object({
    task_id: z.string().min(1).max(40).describe('The task id from the message'),
    subtasks: z.array(z.object({
        id: z.string().min(1).max(40).describe('Short English id: letters, digits, - and _'),
        title: z.string().min(1).max(60).describe('At most 20 Chinese characters'),
        brief: z.string().min(1).max(4000).describe('What to change, where, and how to verify; the executor sees only this'),
        criteria: z.array(z.string().min(1).max(40)).describe('Acceptance criterion ids this subtask is responsible for'),
        depends_on: z.array(z.string().min(1).max(40)).optional().describe('Ids of subtasks that must finish first')
    })).min(1).max(5).describe('1 to 5 subtasks that together cover every acceptance criterion')
})

export const subtaskDoneInputSchema: z.ZodTypeAny = z.object({
    task_id: z.string().min(1).max(40),
    subtask_id: z.string().min(1).max(60),
    summary: z.string().min(1).max(4000).describe('What you changed and how you verified it'),
    evidence: z.array(z.string().min(1).max(1000)).max(20).optional().describe('One piece of evidence each: a command and its result, a file and line, a screenshot path')
})

export const askUserInputSchema: z.ZodTypeAny = z.object({
    task_id: z.string().min(1).max(40).optional().describe('The task id, when you work on a Matemind task'),
    question: z.string().min(1).max(300).describe('The one thing the user has to decide'),
    context: z.string().max(1000).optional().describe('Why it needs the user, in one or two sentences'),
    options: z.array(z.object({
        label: z.string().min(1).max(80),
        good: z.string().max(120).optional().describe('What picking it gains'),
        cost: z.string().max(120).optional().describe('What it costs')
    })).min(2).max(4),
    recommended: z.string().max(80).optional().describe('The label you recommend'),
    force: z.boolean().optional().describe('Only after Matemind answered that you need not ask: ask the user anyway. Needs force_reason'),
    force_reason: z.string().max(500).optional().describe('With force: why only the user can answer this')
})

export const taskEscalateInputSchema: z.ZodTypeAny = z.object({
    text: z.string().trim().min(1).max(4000).describe('What the task must achieve, with the background the planner needs; name the repositories when you know them'),
    files: z.array(z.string().min(1).max(1000)).max(5).optional().describe('Absolute paths of reference files on this machine; each is copied into the task')
})

export const TASK_ESCALATE_DESCRIPTION = 'Escalate work into a Matemind task: for work that spans repositories, splits into parallel parts, or needs hours. Matemind drafts the goal and acceptance criteria, the user confirms, executor sessions do the work, and the delivery summary comes back to this session. Stay available here; do not do the task yourself.'

export const taskIntegratedInputSchema: z.ZodTypeAny = z.object({
    task_id: z.string().min(1).max(40),
    branch: z.string().min(1).max(200),
    worktree_path: z.string().min(1).max(500).describe('Absolute path of the merge worktree'),
    summary: z.string().max(4000).optional().describe('Merge result and test results')
})

export const taskReviewSubmitInputSchema: z.ZodTypeAny = z.object({
    task_id: z.string().min(1).max(40),
    results: z.array(z.object({
        criterion_id: z.string().min(1).max(40),
        status: z.enum(['met', 'not_met', 'unclear']),
        evidence: z.string().min(1).max(2000).describe('What you checked and saw')
    })).min(1).describe('One result per acceptance criterion'),
    suggestions: z.array(z.string().min(1).max(500)).max(10).optional().describe('Your own ideas outside the acceptance list; they never fail the review')
})

export const taskDecisionAnswerInputSchema: z.ZodTypeAny = z.object({
    task_id: z.string().min(1).max(40),
    decision_id: z.string().min(1).max(20).describe('The decision id from the Matemind message, for example d2'),
    label: z.string().min(1).max(80).describe('The exact label of one option'),
    reason: z.string().max(300).optional().describe('Why, in one sentence')
})

export const TASK_RUN_TOOL_DESCRIPTIONS = {
    task_decision_answer: 'Answer a decision on a task of your employee. Only the main session of the employee who owns the task can use this tool. Use the task_id, the decision_id and the exact label of one option from the Matemind message. Write the reason in one sentence. Do not answer when the decision pushes, deploys, spends money or sends something outside. Do not answer when you are not sure. Then Matemind asks the user after 10 minutes.',
    task_plan_submit: 'Submit how a confirmed Matemind task splits into subtasks. Each subtask goes to an executor session in its own git worktree. Do not change code yourself.',
    subtask_done: 'Tell Matemind your subtask is done, with a summary and evidence. Commit to your branch first. Do not push.',
    task_integrated: 'Tell Matemind the subtask branches are merged into one branch, with the test results.',
    task_review_submit: 'Submit your review of a Matemind task: one result per acceptance criterion (met / not_met / unclear) with evidence.'
} as const

export const ASK_USER_DESCRIPTION = 'Ask the user to decide one thing that the work needs. Examples: a disagreement, a change of scope, an unclear criterion, or a step that pushes, deploys, spends money or sends something outside. Give 2 to 4 options with gains and costs, and the label you recommend. In a task, give task_id. The decision then shows on the task page, and the answer comes back to this session. Outside a task, Matemind sends the user a notification. Then end your turn with the question and the options. The answer comes as the next user message. Continue with the parts that do not need the answer. Do not use it to ask the user to authorize a claude.ai connector (mcp__claude_ai_*): get the data in a local way, or write that it was not checked and continue.'

export const TASK_DRAFT_SUBMIT_DESCRIPTION = 'Submit the goal and acceptance criteria you drafted for a Matemind task, during its guide step. The user ticks the criteria and answers the questions in the Matemind web app. Call it again with a new draft when the user asks for changes. Do not start the work.'

export const reviewLoopReviewerSubmitInputSchema: z.ZodTypeAny = z.object({
    loop_id: z.string().min(1).describe('The review loop ID'),
    round_id: z.string().min(1).describe('The current round ID'),
    action: z.enum(['continue', 'pass', 'abort', 'notify_user']).describe('Verdict action'),
    feedback: z.string().describe('Feedback or next instruction for worker'),
    user_message: z.string().optional().describe('Message for user (required for notify_user)'),
    progress: z.number().min(0).max(100).describe('Estimated progress percentage'),
    criteria_status: z.array(z.object({
        criteria: z.string(),
        status: z.enum(['met', 'not_met', 'unclear']),
        note: z.string().optional()
    })).describe('Status of each acceptance criterion')
})

export const scheduledRunDoneInputSchema: z.ZodTypeAny = z.object({
    status: z.enum(['success', 'failed', 'skipped']).describe('success: done; failed: it could not be done; skipped: nothing to do this time'),
    summary: z.string().min(1).max(2000).describe('One sentence: the result, in the language of the task'),
    links: z.array(z.string().min(1).max(2000)).max(20).optional().describe('Links to what the run produced')
})

const scheduleFields = {
    name: z.string().min(1).max(120).optional().describe('Short name of the task'),
    prompt: z.string().max(20_000).optional().describe('What to do on each run'),
    prompt_file: z.string().min(1).max(1000).optional().describe('Absolute path of a file with the instructions; it is read fresh on each run'),
    cron: z.string().min(9).max(120).optional().describe('Five-field cron in the time zone, e.g. "0 9 * * 1-5" (weekdays 09:00). Sunday is 0'),
    run_at: z.string().min(1).max(40).optional().describe('One run at this ISO 8601 time instead of a cron, e.g. "2026-10-26T15:00:00+09:00"'),
    timezone: z.string().min(1).max(80).optional().describe('IANA time zone of the cron, e.g. "Asia/Tokyo". Default: this machine\'s time zone'),
    directory: z.string().min(1).max(1000).optional().describe('Folder the run starts in. Default: this session\'s folder'),
    model: z.string().min(1).max(100).optional(),
    permission_mode: z.enum(['default', 'acceptEdits', 'bypassPermissions', 'plan']).optional().describe('bypassPermissions runs without permission prompts'),
    max_minutes: z.number().int().min(1).max(1440).optional().describe('A run still open after this fails and stops (default 90)'),
    enabled: z.boolean().optional(),
    session_target: z.string().regex(/^(isolated|main|named:[A-Za-z0-9_-]{1,40})$/).optional()
        .describe('Digital employees only: where each run goes. isolated (default): a fresh session; main: your main session; named:<key>: one long-lived session per key')
}

export const scheduleCreateInputSchema: z.ZodTypeAny = z.object({
    ...scheduleFields,
    name: z.string().min(1).max(120).describe('Short name of the task')
})

export const scheduleUpdateInputSchema: z.ZodTypeAny = z.object({
    id: z.string().min(1).max(80).describe('The scheduled task id, from find with kind=schedule'),
    ...scheduleFields,
    manual: z.boolean().optional().describe('true: remove the clock; the task runs only with Run now')
})

export const SCHEDULE_TOOL_DESCRIPTIONS = {
    scheduled_run_done: 'Report the result of this scheduled run to Matemind. Call it once, at the end of every scheduled run. A run without it counts as failed and raises an alert.',
    schedule_create: 'Create a Matemind scheduled task: at each time of its cron (or once at run_at) Matemind starts a new session on this machine and sends the prompt. Give a cron, a run_at, or neither (run only on demand).',
    schedule_update: 'Change a Matemind scheduled task: its prompt, schedule, folder or settings. enabled=false pauses it; enabled=true resumes it.'
} as const

/** The description and input schema of every Matemind protocol tool. The registry (@matemind/protocol/matemindProtocol) gives the name, title and audience. */
export const MATEMIND_TOOL_TEXT: Record<string, { description: string; inputSchema: z.ZodTypeAny }> = {
    whoami: { description: WHOAMI_DESCRIPTION, inputSchema: whoamiInputSchema },
    change_title: { description: 'Change the title of the current chat session', inputSchema: changeTitleInputSchema },
    log: { description: LOG_DESCRIPTION, inputSchema: logInputSchema },
    find: { description: FIND_DESCRIPTION, inputSchema: findInputSchema },
    get: { description: GET_DESCRIPTION, inputSchema: getInputSchema },
    stats: { description: STATS_DESCRIPTION, inputSchema: statsInputSchema },
    send: { description: SEND_DESCRIPTION, inputSchema: sendInputSchema },
    spawn: { description: SPAWN_DESCRIPTION, inputSchema: spawnInputSchema },
    clone_end: { description: CLONE_END_DESCRIPTION, inputSchema: cloneEndInputSchema },
    task_escalate: { description: TASK_ESCALATE_DESCRIPTION, inputSchema: taskEscalateInputSchema },
    task_draft_submit: { description: TASK_DRAFT_SUBMIT_DESCRIPTION, inputSchema: taskDraftSubmitInputSchema },
    task_plan_submit: { description: TASK_RUN_TOOL_DESCRIPTIONS.task_plan_submit, inputSchema: taskPlanSubmitInputSchema },
    subtask_done: { description: TASK_RUN_TOOL_DESCRIPTIONS.subtask_done, inputSchema: subtaskDoneInputSchema },
    task_integrated: { description: TASK_RUN_TOOL_DESCRIPTIONS.task_integrated, inputSchema: taskIntegratedInputSchema },
    task_review_submit: { description: TASK_RUN_TOOL_DESCRIPTIONS.task_review_submit, inputSchema: taskReviewSubmitInputSchema },
    task_decision_answer: { description: TASK_RUN_TOOL_DESCRIPTIONS.task_decision_answer, inputSchema: taskDecisionAnswerInputSchema },
    schedule_create: { description: SCHEDULE_TOOL_DESCRIPTIONS.schedule_create, inputSchema: scheduleCreateInputSchema },
    schedule_update: { description: SCHEDULE_TOOL_DESCRIPTIONS.schedule_update, inputSchema: scheduleUpdateInputSchema },
    scheduled_run_done: { description: SCHEDULE_TOOL_DESCRIPTIONS.scheduled_run_done, inputSchema: scheduledRunDoneInputSchema },
    report_create: { description: REPORT_CREATE_DESCRIPTION, inputSchema: reportCreateInputSchema },
    report_update: {
        description: 'Update a report. To change one part, give section (its "## " heading) and markdown for that part only; do not send the whole report again. Local image paths in markdown are uploaded as in report_create. The result is a short line, not the report.',
        inputSchema: reportUpdateInputSchema
    },
    report_add_asset: { description: REPORT_ADD_ASSET_DESCRIPTION, inputSchema: reportAddAssetInputSchema },
    report_create_share: {
        description: 'Create a public share link for a report. Public links use /share/r/<token> (for example <report-public-base-url>/share/r/FrG7h-uOFtuKw0Ay1S8NNWhuBB9uNgDq).',
        inputSchema: reportCreateShareInputSchema
    },
    handoff_folders: { description: HANDOFF_FOLDERS_DESCRIPTION, inputSchema: handoffFoldersInputSchema },
    memory_propose: { description: MEMORY_PROPOSE_DESCRIPTION, inputSchema: memoryProposeInputSchema },
    memory_search: { description: MEMORY_SEARCH_DESCRIPTION, inputSchema: memorySearchInputSchema },
    ask_user: { description: ASK_USER_DESCRIPTION, inputSchema: askUserInputSchema },
    review_loop_worker_submit: {
        description: 'Submit your execution results for the current ReviewLoop round. Call this when you have completed the instruction.',
        inputSchema: reviewLoopWorkerSubmitInputSchema
    },
    review_loop_reviewer_submit: {
        description: 'Submit your review verdict for the current ReviewLoop round. Use action "continue" with feedback as next instruction, "pass" if all criteria met, "abort" if task is impossible, or "notify_user" if human input needed.',
        inputSchema: reviewLoopReviewerSubmitInputSchema
    }
}
