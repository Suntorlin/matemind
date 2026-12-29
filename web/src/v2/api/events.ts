import { inTwo } from '@/i18n/runtime'
import type { V2Response } from '@matemind/protocol/v2'

/*
 * 「最近动静」: one short label and one sentence per event.
 * Checked
 * against a real hub. Payloads hold ids, never text: line titles and rule names come from the caller.
 */

export type OpsEventV2 = V2Response<'opsEvents'>['items'][number]
export type EventNames = { line: (id: string | null) => string; rule: (key: string) => string }

/** They only tell the pages to read again. What the user did on a list, or a card that closed, is no news here. */
export const ONLY_HINTS: ReadonlySet<string> = new Set(['item_marked', 'item_grouped', 'ask_marked', 'inbox_changed', 'line_edited', 'schedule_changed'])

export const EVENT_LABEL: Record<string, string> = {
    line_opened: '开线', line_status: '状态', line_paused: inTwo('暂停', 'Paused'), line_resumed: '继续', enqueued: '排队', round_claimed: '开轮',
    round_end: '收轮', round_uncertain: '没回执', delivered: '交付', rebound: '重绑', spawn: '分身', heal: '自愈', rule_hit: '规则',
    user_message: '你说', user_decision: '你定', memory_written: '记忆', memory_recalled: '召回', inbox_item: '收件箱', job_run: '后台',
    account_state: '账号', machine_state: '机器', tool_call: '工具', approval_wait: '等批准',
}

/** A background job in words; an unknown one is just 后台任务 (no raw ids on screen). */

