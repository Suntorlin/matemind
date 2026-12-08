/**
 * What Matemind tells the lead, the executors and the reviewer after the guide step. Every message starts with
 * WORK_MARKER so memory never reads it as the user's words.
 */
import type { AcceptanceCriterion, TaskSubtask } from '@matemind/protocol/types'
import { DELIVERY_DETAILS, DELIVERY_LIMITS } from '../../kernel/run'

export const WORK_MARKER = '[MATEMIND_TASK_WORK]'

export type TaskBrief = {
    taskId: string
    goal: string
    nonGoals: string[]
    acceptance: AcceptanceCriterion[]
    repoPath: string
    /** Decisions already taken during the run (by the user or by precedent). */
    decisions?: Array<{ question: string; label: string }>
    /** What the user said in the task's conversation during the run, oldest first. */
    userMessages?: string[]
    /** The folder is not a git repository: no branches, no commits; every executor works in it directly. */
    plainFolder?: boolean
}

/** The user reads questions, options and summaries on a phone: the user's writing rule, for every session. */
const PLAIN_WORDS = 'task_decision_ask 的问题和选项、subtask_done 的 summary 会直接给用户看：结论先行；一句话只说一件事，句子短（约 25 字）；写清谁做了什么；不用黑话，缩写先解释；问题只问一件事，背景放 context。'

/** Rules every session that touches code gets: the user's hard limits. */
function hardRules(brief: TaskBrief): string[] {
    return [
        '不推送（git push）、不部署、不花钱、不对外发送消息、不动线上和生产目录。需要做这些时，先调用 task_decision_ask 问用户，等回答。',
        brief.plainFolder
            ? `${brief.repoPath} 不是 git 仓库：不建分支，不提交。别的子任务可能同时在这个目录里干活，只动你负责的文件，新文件放进以你的子任务 id 命名的子目录。`
            : '只在你自己的目录里改。提交到你自己的分支（git commit），不要合并到主分支。'
    ]
}

function criteriaLines(acceptance: AcceptanceCriterion[], only?: string[]): string[] {
    return acceptance
        .filter((c) => !only || only.length === 0 || only.includes(c.id))
        .map((c) => `- [${c.id}] ${c.text}${c.verify ? `（验证：${c.verify}）` : ''}`)
}

function header(brief: TaskBrief, title: string): string[] {
    return [
        `${WORK_MARKER} 任务 ${brief.taskId}：${title}`,
        '',
        `## 目标\n${brief.goal}`,
        ...(brief.nonGoals.length ? ['', '## 不做什么', ...brief.nonGoals.map((line) => `- ${line}`)] : []),
        ...(brief.decisions?.length ? ['', '## 已定的决定（照做）', ...brief.decisions.map((d) => `- ${d.question} → ${d.label}`)] : []),
        ...(brief.userMessages?.length ? ['', '## 用户在任务里说过的话（照顾到）', ...brief.userMessages.map((text) => `- ${text}`)] : []),
        '',
        '## 写给用户的话',
        `- ${PLAIN_WORDS}`
    ]
}

export function planPrompt(brief: TaskBrief): string {
    return [
        ...header(brief, '用户确认了目标和验收标准，请拆成子任务。'),
        '',
        '## 验收标准',
        ...criteriaLines(brief.acceptance),
        '',
        '## 要做的事',
        `1. 读仓库 ${brief.repoPath} 里和这件事有关的代码，只读。读文件只用 Read、Glob、Grep，不要用 Bash，不要派子 agent。`,
        '2. 拆成 1–5 个子任务。每个子任务交给一个执行会话，在它自己的 git worktree 里独立完成。能一个会话做完就只拆 1 个；会改同一批文件的不要拆开。',
        '3. 每个子任务写：id（英文短词）、title（不超过 20 字）、brief（要改什么、在哪里改、怎么验证；执行会话只看得到这段）、criteria（它负责的验收标准 id）、depends_on（必须先做完的子任务 id）。所有验收标准都要有子任务负责。',
        `4. 调用 task_plan_submit 提交，task_id 填 "${brief.taskId}"。工具报错就按报错改了再交。`,
        '5. 提交后停下。你不用自己改代码。'
    ].join('\n')
}

export function workPrompt(brief: TaskBrief, subtask: TaskSubtask): string {
    return [
        ...header(brief, `你负责子任务「${subtask.title}」。`),
        '',
        '## 你的子任务',
        subtask.brief,
        '',
        '## 你负责的验收标准',
        ...criteriaLines(brief.acceptance, subtask.criteria),
        '',
        '## 规则',
        ...hardRules(brief).map((rule) => `- ${rule}`),
        '- 遇到要用户拍板的事（方案分歧、超出范围、验收标准说不清），调用 task_decision_ask，给 2–4 个选项、每个选项的好处和代价、你的建议。然后先做不依赖这个决定的部分；回答会发到这个会话。',
        '',
        '## 做完以后',
        '1. 按“验证”一栏自己验证，跑相关的测试。',
        brief.plainFolder ? '2. 不用提交：summary 里写清每个产出文件的绝对路径。' : '2. git commit 到你的分支。',
        `3. 调用 subtask_done：task_id 填 "${brief.taskId}"，subtask_id 填 "${subtask.id}"，summary 写改了什么、怎么验证的，evidence 每条写一个证据（命令和结果、文件和行、截图路径）。`
    ].join('\n')
}

export function integratePrompt(brief: TaskBrief, done: TaskSubtask[], target: { branch: string; worktree: string }): string {
    return [
        ...header(brief, '子任务都做完了，请把它们合并到一个分支。'),
        '',
        '## 子任务和分支',
        ...done.map((s) => `- ${s.title}：分支 ${s.branch ?? '（未知）'}。${s.summary ?? ''}`),
        '',
        '## 要做的事',
        `1. 在仓库 ${brief.repoPath} 新建一个 worktree：git -C ${brief.repoPath} worktree add ${target.worktree} -b ${target.branch}（从当前主分支）。不要在仓库主目录切分支或改文件。`,
        `2. 在 ${target.worktree} 里依次 git merge 上面的分支。冲突能确定的就解决；拿不准的调用 task_decision_ask 问用户。`,
        '3. 跑项目的测试。',
        `4. 调用 task_integrated：task_id 填 "${brief.taskId}"，branch 填 "${target.branch}"，worktree_path 填 "${target.worktree}"，summary 写合并结果和测试结果。`,
        '',
        '## 规则',
        ...hardRules(brief).map((rule) => `- ${rule}`)
    ].join('\n')
}

export function reviewPrompt(brief: TaskBrief, evidence: string[], round: number): string {
    return [
        ...header(brief, `请按验收标准评审（第 ${round} 轮）。`),
        '',
        '## 验收标准（只有这些能判“没达到”）',
        ...criteriaLines(brief.acceptance),
        '',
        '## 执行者交的材料',
        ...evidence.map((line) => `- ${line}`),
        '',
        '## 要做的事',
        `1. 你在${brief.plainFolder ? '任务目录' : '合并好的分支目录'}里。逐条自己验证：跑“验证”一栏的命令、读代码和产出文件。不要只信执行者的说法。`,
        '2. 不要改任何文件，不要提交。',
        '3. 每条给结论：met（达到）、not_met（没达到）、unclear（说不清），evidence 写你看到的证据。',
        '4. 你自己想到的、验收标准里没有的问题，写进 suggestions，不能因此判 not_met。',
        ...(brief.userMessages?.some((line) => line.startsWith('验收时要改：'))
            ? ['5. 上面「验收时要改」的每一条，也检查做到没有。每条写一句进 suggestions，以「用户要改：」开头，说做到没有、证据在哪。']
            : []),
        `${brief.userMessages?.some((line) => line.startsWith('验收时要改：')) ? 6 : 5}. 调用 task_review_submit：task_id 填 "${brief.taskId}"。`
    ].join('\n')
}

export function fixPrompt(brief: TaskBrief, items: string[], worktree: string, subtaskId: string): string {
    return [
        ...header(brief, '有几条验收标准还没达到，请改好。'),
        '',
        '## 要改的',
        ...items.map((line) => `- ${line}`),
        '',
        '## 规则',
        brief.plainFolder
            ? `- 你在任务目录 ${worktree} 里，直接在这里改。它不是 git 仓库，不用提交。`
            : `- 你在合并好的分支目录 ${worktree} 里，直接在这里改，改完 git commit。`,
        ...hardRules(brief).slice(0, 1).map((rule) => `- ${rule}`),
        '',
        `做完调用 subtask_done：task_id 填 "${brief.taskId}"，subtask_id 填 "${subtaskId}"，summary 写改了什么、怎么验证的。`
    ].join('\n')
}

/**
 * After review the lead hands the result to the user: it alone decides what the user sees, in the user's own
 * writing rules. A new hand-over replaces the last one, so it says what changed since.
 */
export function deliverPrompt(brief: TaskBrief, input: {
    subtaskId: string
    results: string[]
    materials: string[]
    principles: string[]
    worktree: string | null
    previous: string | null
}): string {
    return [
        ...header(brief, '评审做完了。你是负责人，请写交给用户的交付说明。'),
        '',
        '## 验收标准和评审结论',
        ...input.results.map((line) => `- ${line}`),
        '',
        '## 各会话交的东西',
        ...input.materials.map((line) => `- ${line}`),
        ...(input.previous ? ['', '## 你上次交给用户的（这次要替换它）', input.previous] : []),
        '',
        '## 用户的原则（必须遵守）',
        ...(input.principles.length ? input.principles.map((line) => `- ${line}`) : ['- 结论先行；一句话只说一件事，句子短；不复述过程。']),
        '',
        '## 要做的事',
        `1. 读上面的材料。要核对时，只读${input.worktree ? `结果目录 ${input.worktree} 里的` : '相关'}文件，不改文件，不提交。`,
        `2. 写交付说明（markdown）。用户在手机上看，「${DELIVERY_DETAILS}」以上的部分要一屏看完：不超过 ${DELIVERY_LIMITS.main} 字，链接不算；超了 Matemind 会退回。用户只看这一份，你对它负责：`,
        `   - 第一行：一句话结论，不超过 ${DELIVERY_LIMITS.conclusion} 字，不加 # 或 **。`,
        `   - 「## 要你做的事」：编号，最多 ${DELIVERY_LIMITS.todo} 条，每条一句，写做什么，不写为什么；没有就写「没有。」`,
        '   - 「## 风险」：最多 2 条，每条一句；没有就不写这一节。',
        '   - 「## 交付物」：给公网链接（报告、截图），一行一个，写成 [是什么](链接)，不贴裸链接。不给 localhost 或本机路径以外的内网地址。',
        `   - 「${DELIVERY_DETAILS}」（放最后，Matemind 会折叠，不超过 ${DELIVERY_LIMITS.details} 字）：${brief.userMessages?.some((line) => line.startsWith('验收时要改：')) ? '「### 按你的意见改了」每条一句：改了什么，在哪看；' : ''}「### 关键数字」最多 3 条，只放影响用户决定的；要你做的事的理由也放这里。`,
        '   - 只写结论和用户要用的东西，不写过程，不贴执行会话的原话。',
        `3. 调用 subtask_done：task_id 填 "${brief.taskId}"，subtask_id 填 "${input.subtaskId}"，summary 填交付说明全文。`,
        '4. 提交后停下。'
    ].join('\n')
}

export function remindPrompt(taskId: string, subtask: TaskSubtask): string {
    return [
        `${WORK_MARKER} 任务 ${taskId}：你还在做子任务「${subtask.title}」吗？`,
        `做完了请调用 subtask_done（subtask_id 填 "${subtask.id}"）。卡住了请调用 task_decision_ask，说清卡在哪、有哪些办法。`
    ].join('\n')
}

export function userMessagePrompt(taskId: string, text: string): string {
    return `${WORK_MARKER} 任务 ${taskId}：用户在任务里说：「${text}」。和你的工作有关就照顾到，然后继续；不用回复。`
}

/** The user talks to the lead on the task page; the lead answers there and keeps the task moving. */
export function leadUserMessagePrompt(taskId: string, text: string, state: string[]): string {
    return [
        `${WORK_MARKER} 任务 ${taskId}：你是这个任务的负责人。用户在任务页跟你说：「${text}」`,
        '',
        '## 子任务现在的状态',
        ...state.map((line) => `- ${line}`),
        '',
        '直接回复用户：结论先行，句子短。要用户拍板的事用 task_decision_ask 问。不要自己改代码；子任务由执行会话做。'
    ].join('\n')
}

export function askBackPrompt(taskId: string, question: string, text: string): string {
    return [
        `${WORK_MARKER} 任务 ${taskId}：你问用户「${question}」，用户没选，反问了：「${text}」`,
        '1. 先查清楚再回答，只读，不做依赖这个决定的事。',
        '2. 调用 task_decision_ask 重新问一次：context 第一句直接回答用户的反问；问题和选项按需要改。新问题会替换旧的。',
        '3. 问完停下，等用户选。'
    ].join('\n')
}

/** To the lead: the user answered at the report, and Matemind opened a change round that does it. */
export function answerHandedPrompt(taskId: string, question: string, label: string): string {
    return `${WORK_MARKER} 任务 ${taskId}：「${question}」用户选了：${label}。Matemind 已按这个开了一轮返工，返工会话去做；你不用动手，也不用再开返工。`
}

export function answerPrompt(taskId: string, question: string, label: string, by: 'user' | 'precedent' | 'employee'): string {
    const who = by === 'user' ? '用户选了' : by === 'employee' ? '员工主会话定了' : '按用户以前的同类选择'
    return `${WORK_MARKER} 任务 ${taskId}：「${question}」${who}：${label}。按这个继续。`
}
