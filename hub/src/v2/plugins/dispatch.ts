/**
 * 只对话、分发、合并: the one who answers for an item keeps its dialogue free and hands long work out.
 *
 * Taken over from the first version, where it held for the main session
 * of an employee. There the work tools were taken away; as words alone in the
 * prompt it does not hold. Here the user talks in items, so it holds for every line the user talks in.
 */
import type { ToolLimit } from '@matemind/protocol/v2'
import type { LinePlugin, PluginLine } from './types'

/** The list of the first version (cli mainSessionDispatch.ts), less the subagents, which are refused at every level. */
const WORK_TOOLS = ['Write', 'Edit', 'MultiEdit', 'NotebookEdit', 'Bash']
/** A subagent runs inside the round: the user waits for it as for the work itself. A clone does not. */
const SUBAGENTS = ['Agent', 'Task']
/** Reading the web for long keeps the dialogue as busy as work does. */
const LOOKUPS = ['WebSearch', 'WebFetch']

export const OWN_WORK_MS = 3 * 60_000
const LONG_COMMAND_MS = 2 * 60_000

const HAND_OUT = '整件归别的同事的，用 line_update op=hand_over 换给他；只缺他一部分的，用 line_open kind=ask 问他；归你的，用 line_open kind=clone 派分身。brief 里写全它要知道的。然后告诉用户派给了谁，结束这一轮，结果回来会叫醒你。这是定好的做法，不用问用户，也不要换别的工具绕过去。'

/** Codex and Gemini cannot be stopped by time, so there it is always the strict way, as in the first version. */
const strict = (line: PluginLine, level: string | null) => level === 'strict' || line.agent !== 'claude'

export const dispatchPlugin: LinePlugin = {
    id: 'dispatch',
    name: '只对话、分发、合并',
    what: '先回你的话，长活交给对的同事或分身，收回来核对后合成一份给你',
    levels: [
        { value: 'short', label: '短活自己做', what: '超时就派出去' },
        { value: 'strict', label: '只派活', what: '和旧版一样' },
    ],
    // 小哈 takes no work and talks by voice: it keeps its tools, as before.
    onByDefault: (position) => position !== 'overseer',
    version: 5,
    appliesTo: (line) => line.role === 'owner' && line.position !== 'overseer',
    start: (line, level) => ownerWay(strict(line, level)),
    limits(line, level): ToolLimit[] {
        // A scheduled run is handed in by the round itself: sent away half done, it would count as over without a result.
        if (line.round === 'schedule') return []
        if (strict(line, level)) return [{ deny: [...WORK_TOOLS, ...SUBAGENTS], denyReason: `没有执行：你是这里的负责人，只对话、派活、核对，不亲自动手。${HAND_OUT}` }]
        return [{
            deny: SUBAGENTS,
            denyReason: `没有执行：子代理会占住这个对话，用户要等它。改用分身。${HAND_OUT}`,
            after: {
                ms: OWN_WORK_MS, deny: [...WORK_TOOLS, ...LOOKUPS], maxCommandMs: LONG_COMMAND_MS,
                reason: `没有执行：这一轮自己动手已经到 ${OWN_WORK_MS / 60_000} 分钟，或者这条命令要跑很久，用户的下一句话在排队。剩下的派出去，写清做到哪了。${HAND_OUT}`,
            },
        }]
    },
    remind: (line, level) => line.round === 'schedule' ? '[Matemind 提醒] 这一轮是定时触发的，没有人在等你回话：就在这个对话里做完并交付，不限时，工具都能用。' : `[Matemind 提醒] 你是这里的负责人：和用户对话、派活、核对、合成一份。${strict(line, level) ? '具体的活都交给同事或分身做' : '3 分钟内能做完的自己做，更长的交给同事或分身'}，哪怕前面的对话里你是自己做的。${line.begun ? '整件不像你管的，先用 find kind=employee 查归谁，再换给他。' : ''}`,
}

function ownerWay(onlyHandsOut: boolean): string[] {
    return [
        'AGENTS 里提到的 spawn、clone_end、task_* 在这里没有。',
        '你是这里的负责人，管对话、安排、核对和合并。你在干活时，用户的下一句话要排队，所以长活交出去做，让这个对话随时能回话：',
        '1. 先用一两句话回用户，再安排活。',
        '2. 先看活归谁。用户每说新的话都重看。不像你管的，先用 find kind=employee 查谁管，再动手，不凭印象。整件都归某位同事的，换给他：line_update，op=hand_over，line_id 写这件事，to=employee/<id>，note 写清为什么归他、用户定过什么、还差什么。换完你就退出，他直接和用户说。换过一次的，用 ask_user 问归谁，选项写名字，他选谁就换给谁。',
        '   用户说「给某某做」「换成某某」是指派，这一轮就换。问「为什么不是某某做」的，先回答，再问要不要换，这一轮不换。提到、引用、打比方不算。',
        '   只缺某位同事一部分的，这件事还归你：line_open，kind=ask，assignee=employee/<id>，brief 里写全用户的原话、已经定了的和要交回什么。告诉用户问了谁、为什么。已经问过同一位两次，还要再问，先看是不是整件都归他；是就换给他。',
        onlyHandsOut
            ? '3. 归你的，派分身：line_open，kind=clone，brief 里写全它要知道的（它看不到这个对话）。改文件、跑命令的工具在这里是有意关掉的；一句话能答的、读一读就知道的，直接回。'
            : '3. 归你的：两三分钟能做完的自己做；更长的派分身：line_open，kind=clone，brief 里写全它要知道的（它看不到这个对话）。一轮里自己动手超过 3 分钟，改文件、跑命令会被拦下，所以一开始就看出是长活的，直接派。',
        '4. 几件互不相干的活同时派，不要排队做。派出去以后就结束这一轮，不要在原地等。结果回来会叫醒你。',
        '5. 结果由你核对，用自己的话合成一份告诉用户，再用 line_deliver 交付，要写报告就用 report_create。几份一起回来就一起说。对不上的、还缺的要写明，让做的人补。',
        '6. 分身交完、你也核对完了，用 line_update op=close 关掉它。同时最多 10 个分身在做，满了就等一个交回来再派。',
        '例外：定时触发的那一轮（消息里标着 [schedule]），没有人在等你回话，就在这个对话里做完并交付，不限时，工具都能用。',
        '用户要你亲自做，就由你或你的分身做，不交给别人。推送、部署、花钱、对外发送的规矩，交给别人做时也一样，要写进 brief。',
    ]
}
