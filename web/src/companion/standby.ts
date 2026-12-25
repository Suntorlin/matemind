/**
 * 收起待命：浮层收起后通话不断。这里是纯函数，组件只负责画。
 * - faceOf：对话面和悬浮物的脸，按通话状态选一种。
 * - nextBubble：悬浮物上方的气泡。用户开口出现，小哈说完后停几秒自动收起。
 */

export type Face = 'off' | 'standby' | 'hearing' | 'thinking' | 'speaking' | 'asleep'

export type CallView = {
    calling?: boolean
    asleep?: boolean
    stage: string
    voicing: boolean
    transcript: string
    /** The last answer on screen, with the question it answers. */
    turn?: { question: string; answer: { text: string } }
    brain?: readonly unknown[]
}

export function faceOf(s: CallView): Face {
    if (s.asleep) return 'asleep'
    if (!s.calling) return 'off'
    if (s.stage === 'listening') return 'hearing'
    if (s.voicing || s.stage === 'speaking') return 'speaking'
    if (s.stage !== 'idle' || s.brain?.length) return 'thinking'
    return 'standby'
}

export type Bubble = {
    /** What the user said, grey on top. */
    question: string
    /** 小哈's answer, below. Empty while it is still thinking. */
    answer: string
    /** When the bubble hides by itself (ms). Set once 小哈 has finished speaking. */
    closeAt?: number
}

/** How long a finished answer stays up. */
export const BUBBLE_HOLD_MS = 4000

/** One step of the standby bubble. `now` is Date.now(); call it on every state change and on a timer. */
export function nextBubble(prev: Bubble | undefined, s: CallView, now: number, hold = BUBBLE_HOLD_MS): Bubble | undefined {
    if (!s.calling) return undefined
    // The user is talking: show the live caption, drop the last answer.
    if (s.stage === 'listening') return s.transcript ? { question: s.transcript, answer: '' } : prev && !prev.answer ? prev : undefined
    const answer = s.turn?.answer.text.trim() ?? ''
    const talking = s.voicing || s.stage === 'speaking'
    if (answer && talking) return { question: s.turn?.question.trim() || prev?.question || '', answer }
    // Heard, now thinking.
    if (s.stage !== 'idle' && s.transcript) return { question: s.transcript, answer: prev?.question === s.transcript ? prev.answer : '' }
    if (!prev) return undefined
    if (prev.closeAt !== undefined) return now >= prev.closeAt ? undefined : prev
    // Finished speaking (or the sentence was dropped): keep it a few seconds, then hide.
    if (s.stage === 'idle' && !talking) return { ...prev, closeAt: now + hold }
    return prev
}
