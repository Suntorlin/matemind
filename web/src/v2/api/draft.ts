// i18n: raw file
import type { Employee, ScheduleDraft } from './model'

const DAY = '日一二三四五六'

/**
 * Read one sentence like "每天早上 8 点，让推广策划把昨天的数据发我" into who, when and where.
 * Rules only; anything it cannot read keeps the default (every day 08:00, inbox).
 */
export function draftFromSentence(text: string, employees: Employee[]): ScheduleDraft {
    const who = employees.find((e) => text.includes(e.name)) ?? null
    const m = text.match(/(\d{1,2})\s*[点:：](\s*(\d{1,2})\s*分?|半)?/)
    let hour = m ? Number(m[1]) : 8
    const minute = m?.[2] === '半' ? 30 : m?.[3] ? Number(m[3]) : 0
    if (/(下午|晚上|每晚|傍晚)/.test(text) && hour < 12) hour += 12
    const hh = `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`
    const weekly = text.match(/每(?:周|星期)([一二三四五六日天])/)
    const workdays = /工作日/.test(text)
    const dow = weekly ? (weekly[1] === '天' ? 0 : DAY.indexOf(weekly[1])) : null
    const cron = `${minute} ${hour} * * ${workdays ? '1-5' : dow !== null ? dow : '*'}`
    const task = text.replace(/^.*?让[^，,把出看发整跑汇查做写]*/, '').replace(/^[，,\s]+/, '').trim()
    return {
        text,
        employeeId: who?.id ?? null,
        whoLine: who ? `${who.name}：${task || '照这句话做'}` : `还没认出是谁。在句子里写员工的名字`,
        whoSub: who ? `它管 ${who.domains}` : `可以写：${employees.slice(0, 3).map((e) => e.name).join('、')}`,
        whenLine: workdays ? `工作日 ${hh}` : dow !== null ? `每周${DAY[dow]} ${hh}` : `每天 ${hh}`,
        whenSub: workdays ? `第一次是下一个工作日 ${hh}` : dow !== null ? `第一次是下周${DAY[dow]} ${hh}` : `第一次是明天 ${hh}，周末也做`,
        whereLine: '收件箱',
        whereSub: '结果放进收件箱的「交付了」',
        cron,
    }
}
