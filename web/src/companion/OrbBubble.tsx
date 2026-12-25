import type { CSSProperties } from 'react'

/**
 * 悬浮物上方的一条气泡（设计稿 standby ② ③）：固定深色。
 * - 待命时：上面灰字是用户原话，下面是小哈的回答。
 * - 主动开口时（后续子任务）：label 写「小哈 · 有新消息」，actions 放「念给我听 / 打开 / 稍后」。
 * 只用 #070C0D、#62E6D3 和浅灰白文字；按钮点击区 44px。
 */

export type BubbleAction = { label: string; onClick: () => void; primary?: boolean }

const BG = '#070C0D', CY = '#62E6D3', INK = '#E6F0EE', I2 = 'rgba(230,240,238,.56)'

export function OrbBubble({ question, answer, label, actions, style, onDismiss }: {
    /** The user's words, grey, on top. */
    question?: string
    /** 小哈's line. */
    answer?: string
    /** A cyan heading such as 「小哈」 or 「小哈 · 有新消息」, shown above the answer. */
    label?: string
    actions?: BubbleAction[]
    /** Where it sits: the orb positions it just above itself. */
    style?: CSSProperties
    /** Tapping the bubble itself. */
    onDismiss?: () => void
}) {
    const heading = answer || actions?.length ? label : undefined
    return (
        <div role="status" aria-live="polite" data-orb-bubble
            className="xiaoha-bubble fixed z-[46] rounded-[18px] px-4 py-3 text-left"
            style={{ background: BG, color: INK, boxShadow: 'inset 0 0 0 0.5px rgba(230,240,238,.14), var(--shadow-float)', colorScheme: 'dark', ...style }}
            onClick={onDismiss}>
            {question ? <p className="break-words text-[14px] leading-snug" style={{ color: I2 }} data-orb-bubble-question>{question}</p> : null}
            {heading ? <p className={'text-[13px] leading-snug' + (question ? ' mt-2' : '')} style={{ color: CY }}>{heading}</p> : null}
            {answer ? <p className="mt-0.5 break-words text-[16px] leading-snug" data-orb-bubble-answer>{answer}</p> : null}
            {actions?.length ? (
                <div className="mt-3 flex flex-wrap gap-2">
                    {actions.map(a => (
                        <button key={a.label} type="button" className="h-11 rounded-full px-4 text-[15px]"
                            style={a.primary ? { background: CY, color: '#070C0D' } : { color: INK, boxShadow: 'inset 0 0 0 1px rgba(230,240,238,.16)' }}
                            onClick={e => { e.stopPropagation(); a.onClick() }}>
                            {a.label}
                        </button>
                    ))}
                </div>
            ) : null}
        </div>
    )
}
