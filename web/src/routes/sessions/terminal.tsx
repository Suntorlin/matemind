import { StatusText } from '@/components/ui/StatusText'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { PointerEvent, ReactNode } from 'react'
import { useParams } from '@tanstack/react-router'
import type { Terminal } from '@xterm/xterm'
import { useAppContext } from '@/lib/app-context'
import { useAppGoBack } from '@/hooks/useAppGoBack'
import { useSession } from '@/hooks/queries/useSession'
import { useTerminalSocket } from '@/hooks/useTerminalSocket'
import { useLongPress } from '@/hooks/useLongPress'
import { useTranslation } from '@/lib/use-translation'
import { TerminalView } from '@/components/Terminal/TerminalView'
import { LoadingState } from '@/components/LoadingState'
import { Button } from '@/components/ui/button'
import { DIALOG_INPUT_CLASS } from '@/components/RenameSessionDialog'
import { SubPageHeader } from '@/components/mobile/SubPageHeader'
import {
    Dialog,
    DialogContent,
    DialogDescription,
    DialogHeader,
    DialogTitle
} from '@/components/ui/dialog'
function ConnectionIndicator(props: { status: 'idle' | 'connecting' | 'connected' | 'error' }) {
    const { t } = useTranslation()
    const isConnected = props.status === 'connected'
    const isConnecting = props.status === 'connecting'
    const label = isConnected ? t('terminal.status.connected') : isConnecting ? t('terminal.status.connecting') : t('terminal.status.offline')
    // A status word, not a bare coloured dot (Spaces 2.2): connected = positive, connecting = caution, offline = secondary.
    return (
        <div className="flex items-center text-footnote" role="status">
            {isConnected ? (
                <StatusText tone="positive">{label}</StatusText>
            ) : isConnecting ? (
                <StatusText tone="caution">{label}</StatusText>
            ) : (
                <span className="text-[var(--social-fg-muted)]">{label}</span>
            )}
        </div>
    )
}

type QuickInput = {
    label: string
    sequence?: string
    descriptionKey: string
    modifier?: 'ctrl' | 'alt'
    popup?: {
        label: string
        sequence: string
        descriptionKey: string
    }
}

type ModifierState = {
    ctrl: boolean
    alt: boolean
}

function applyModifierState(sequence: string, state: ModifierState): string {
    let modified = sequence
    if (state.alt) {
        modified = `\u001b${modified}`
    }
    if (state.ctrl && modified.length === 1) {
        const code = modified.toUpperCase().charCodeAt(0)
        if (code >= 64 && code <= 95) {
            modified = String.fromCharCode(code - 64)
        }
    }
    return modified
}

function shouldResetModifiers(sequence: string, state: ModifierState): boolean {
    if (!sequence) {
        return false
    }
    return state.ctrl || state.alt
}

const QUICK_INPUT_ROWS: QuickInput[][] = [
    [
        { label: 'Esc', sequence: '\u001b', descriptionKey: 'terminal.key.escape' },
        {
            label: '/',
            sequence: '/',
            descriptionKey: 'terminal.key.slash',
            popup: { label: '?', sequence: '?', descriptionKey: 'terminal.key.question' },
        },
        {
            label: '-',
            sequence: '-',
            descriptionKey: 'terminal.key.hyphen',
            popup: { label: '|', sequence: '|', descriptionKey: 'terminal.key.pipe' },
        },
        { label: 'Home', sequence: '\u001b[H', descriptionKey: 'terminal.key.home' },
        { label: '↑', sequence: '\u001b[A', descriptionKey: 'terminal.key.arrowUp' },
        { label: 'End', sequence: '\u001b[F', descriptionKey: 'terminal.key.end' },
        { label: 'PgUp', sequence: '\u001b[5~', descriptionKey: 'terminal.key.pageUp' },
    ],
    [
        { label: 'Tab', sequence: '\t', descriptionKey: 'terminal.key.tab' },
        { label: 'Ctrl', descriptionKey: 'terminal.key.control', modifier: 'ctrl' },
        { label: 'Alt', descriptionKey: 'terminal.key.alternate', modifier: 'alt' },
        { label: '←', sequence: '\u001b[D', descriptionKey: 'terminal.key.arrowLeft' },
        { label: '↓', sequence: '\u001b[B', descriptionKey: 'terminal.key.arrowDown' },
        { label: '→', sequence: '\u001b[C', descriptionKey: 'terminal.key.arrowRight' },
        { label: 'PgDn', sequence: '\u001b[6~', descriptionKey: 'terminal.key.pageDown' },
    ],
]

function QuickKeyButton(props: {
    input: QuickInput
    disabled: boolean
    isActive: boolean
    onPress: (sequence: string) => void
    onToggleModifier: (modifier: 'ctrl' | 'alt') => void
}) {
    const { input, disabled, isActive, onPress, onToggleModifier } = props
    const { t } = useTranslation()
    const description = t(input.descriptionKey)
    const modifier = input.modifier
    const popupSequence = input.popup?.sequence
    const popupDescription = input.popup ? t(input.popup.descriptionKey) : undefined
    const hasPopup = Boolean(popupSequence)
    const longPressDisabled = disabled || Boolean(modifier) || !hasPopup

    const handleClick = useCallback(() => {
        if (modifier) {
            onToggleModifier(modifier)
            return
        }
        onPress(input.sequence ?? '')
    }, [modifier, onToggleModifier, onPress, input.sequence])

    const handlePointerDown = useCallback((event: PointerEvent<HTMLButtonElement>) => {
        if (event.pointerType === 'touch') {
            event.preventDefault()
        }
    }, [])

    const longPressHandlers = useLongPress({
        onLongPress: () => {
            if (popupSequence && !modifier) {
                onPress(popupSequence)
            }
        },
        onClick: handleClick,
        disabled: longPressDisabled,
    })

    return (
        <button
            type="button"
            {...longPressHandlers}
            onPointerDown={handlePointerDown}
            disabled={disabled}
            aria-pressed={modifier ? isActive : undefined}
            className={`min-h-11 flex-1 border-l border-[var(--social-border)] px-2 py-2 text-footnote text-[var(--social-fg)] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--social-primary)] focus-visible:ring-inset disabled:cursor-not-allowed disabled:opacity-50 disabled:hover:bg-transparent first:border-l-0 active:bg-[var(--social-hover)] sm:px-3 ${
                isActive ? 'bg-[var(--social-fg)] text-[var(--social-surface)]' : 'hover:bg-[var(--social-hover)]'
            }`}
            aria-label={description}
            title={popupDescription ? t('terminal.key.longPress', { key: description, popup: popupDescription }) : description}
        >
            {input.label}
        </button>
    )
}

export default function TerminalPage() {
    const { sessionId } = useParams({ from: '/sessions/$sessionId/terminal' })
    return <TerminalPanel sessionId={sessionId} />
}

/** Full page (phones, direct URL) or, with `dockActions`, a side panel next to the chat. */
export function TerminalPanel(props: { sessionId: string; dockActions?: ReactNode }) {
    const { t } = useTranslation()
    const { sessionId, dockActions } = props
    const { api, token, baseUrl } = useAppContext()
    const goBack = useAppGoBack()
    const { session } = useSession(api, sessionId)
    const terminalId = useMemo(() => {
        if (typeof crypto?.randomUUID === 'function') {
            return crypto.randomUUID()
        }
        return `${Date.now()}-${Math.random().toString(16).slice(2)}`
    }, [sessionId])
    const terminalRef = useRef<Terminal | null>(null)
    const inputDisposableRef = useRef<{ dispose: () => void } | null>(null)
    const connectOnceRef = useRef(false)
    const lastSizeRef = useRef<{ cols: number; rows: number } | null>(null)
    const modifierStateRef = useRef<ModifierState>({ ctrl: false, alt: false })
    const [exitInfo, setExitInfo] = useState<{ code: number | null; signal: string | null } | null>(null)
    const [ctrlActive, setCtrlActive] = useState(false)
    const [altActive, setAltActive] = useState(false)
    const [pasteDialogOpen, setPasteDialogOpen] = useState(false)
    const [manualPasteText, setManualPasteText] = useState('')
    const hasValidSize = useCallback((cols: number, rows: number) => cols > 0 && rows > 0, [])

    const {
        state: terminalState,
        connect,
        write,
        resize,
        disconnect,
        onOutput,
        onExit,
    } = useTerminalSocket({
        token,
        sessionId,
        terminalId,
        baseUrl
    })

    useEffect(() => {
        onOutput((data) => {
            terminalRef.current?.write(data)
        })
    }, [onOutput])

    useEffect(() => {
        onExit((code, signal) => {
            setExitInfo({ code, signal })
            terminalRef.current?.write(`\r\n[process exited${code !== null ? ` with code ${code}` : ''}]`)
            connectOnceRef.current = false
        })
    }, [onExit])

    useEffect(() => {
        modifierStateRef.current = { ctrl: ctrlActive, alt: altActive }
    }, [ctrlActive, altActive])

    const resetModifiers = useCallback(() => {
        setCtrlActive(false)
        setAltActive(false)
    }, [])

    const dispatchSequence = useCallback(
        (sequence: string, modifierState: ModifierState) => {
            write(applyModifierState(sequence, modifierState))
            if (shouldResetModifiers(sequence, modifierState)) {
                resetModifiers()
            }
        },
        [write, resetModifiers]
    )

    const handleTerminalMount = useCallback(
        (terminal: Terminal) => {
            terminalRef.current = terminal
            inputDisposableRef.current?.dispose()
            inputDisposableRef.current = terminal.onData((data) => {
                const modifierState = modifierStateRef.current
                dispatchSequence(data, modifierState)
            })
        },
        [dispatchSequence]
    )

    const handleResize = useCallback(
        (cols: number, rows: number) => {
            if (!hasValidSize(cols, rows)) {
                return
            }
            lastSizeRef.current = { cols, rows }
            if (!session?.active) {
                return
            }
            if (!connectOnceRef.current) {
                connectOnceRef.current = true
                connect(cols, rows)
            } else {
                resize(cols, rows)
            }
        },
        [session?.active, connect, resize, hasValidSize]
    )

    useEffect(() => {
        if (!session?.active || !token) {
            return
        }
        if (connectOnceRef.current) {
            return
        }
        const size = lastSizeRef.current
        if (!size) {
            return
        }
        if (!hasValidSize(size.cols, size.rows)) {
            return
        }
        connectOnceRef.current = true
        connect(size.cols, size.rows)
    }, [session?.active, token, connect, hasValidSize])

    useEffect(() => {
        connectOnceRef.current = false
        setExitInfo(null)
        disconnect()
    }, [sessionId, disconnect])

    useEffect(() => {
        return () => {
            inputDisposableRef.current?.dispose()
            connectOnceRef.current = false
            disconnect()
        }
    }, [disconnect])

    useEffect(() => {
        if (session?.active === false) {
            disconnect()
            connectOnceRef.current = false
        }
    }, [session?.active, disconnect])

    useEffect(() => {
        if (terminalState.status === 'error') {
            connectOnceRef.current = false
            return
        }
        if (terminalState.status === 'connecting' || terminalState.status === 'connected') {
            setExitInfo(null)
        }
    }, [terminalState.status])

    const quickInputDisabled = !session?.active || terminalState.status !== 'connected'
    const writePlainInput = useCallback((text: string) => {
        if (!text || quickInputDisabled) {
            return false
        }
        write(text)
        resetModifiers()
        terminalRef.current?.focus()
        return true
    }, [quickInputDisabled, write, resetModifiers])

    const handlePasteAction = useCallback(async () => {
        if (quickInputDisabled) {
            return
        }
        const readClipboard = navigator.clipboard?.readText
        if (readClipboard) {
            try {
                const clipboardText = await readClipboard.call(navigator.clipboard)
                if (!clipboardText) {
                    return
                }
                if (writePlainInput(clipboardText)) {
                    return
                }
            } catch {
                // Fall through to manual paste modal.
            }
        }
        setManualPasteText('')
        setPasteDialogOpen(true)
    }, [quickInputDisabled, writePlainInput])

    const handleManualPasteSubmit = useCallback(() => {
        if (!manualPasteText.trim()) {
            return
        }
        if (writePlainInput(manualPasteText)) {
            setPasteDialogOpen(false)
            setManualPasteText('')
        }
    }, [manualPasteText, writePlainInput])

    const handleQuickInput = useCallback(
        (sequence: string) => {
            if (quickInputDisabled) {
                return
            }
            const modifierState = { ctrl: ctrlActive, alt: altActive }
            dispatchSequence(sequence, modifierState)
            terminalRef.current?.focus()
        },
        [quickInputDisabled, ctrlActive, altActive, dispatchSequence]
    )

    const handleModifierToggle = useCallback(
        (modifier: 'ctrl' | 'alt') => {
            if (quickInputDisabled) {
                return
            }
            if (modifier === 'ctrl') {
                setCtrlActive((value) => !value)
                setAltActive(false)
            } else {
                setAltActive((value) => !value)
                setCtrlActive(false)
            }
            terminalRef.current?.focus()
        },
        [quickInputDisabled]
    )

    if (!session) {
        return (
            <div className="flex h-full items-center justify-center">
                <LoadingState label={t('loading.session')} className="text-footnote" />
            </div>
        )
    }

    const subtitle = session.metadata?.path ?? sessionId
    const status = terminalState.status
    const errorMessage = terminalState.status === 'error' ? terminalState.error : null

    return (
        <div className="flex h-full flex-col">
            <SubPageHeader
                title={t('terminal.title')}
                subtitle={subtitle}
                subtitleKind="id"
                onBack={dockActions ? undefined : goBack}
                actions={(
                    <>
                        <ConnectionIndicator status={status} />
                        {dockActions}
                    </>
                )}
            />

            {session.active ? null : (
                <div className="px-3 pt-3">
                    <div className="mx-auto w-full max-w-content rounded-xl bg-[var(--social-hover)] p-3 text-footnote text-[var(--social-fg-muted)]">
                        {t('terminal.inactive')}
                    </div>
                </div>
            )}

            {errorMessage ? (
                <div className="mx-auto w-full max-w-content px-3 pt-3">
                    <div className="rounded-xl border border-[var(--app-badge-error-border)] bg-[var(--app-badge-error-bg)] p-3 text-xs text-[var(--app-badge-error-text)]">
                        {errorMessage}
                    </div>
                </div>
            ) : null}

            {exitInfo ? (
                <div className="mx-auto w-full max-w-content px-3 pt-3">
                    <div className="rounded-xl border border-[var(--social-border)] bg-[var(--social-hover)] p-3 text-xs text-[var(--social-fg-muted)]">
                        {exitInfo.code !== null ? t('terminal.exitedWithCode', { code: exitInfo.code }) : t('terminal.exited')}
                        {exitInfo.signal ? ` (${exitInfo.signal})` : ''}
                    </div>
                </div>
            ) : null}

            <div className="flex-1 overflow-hidden bg-[var(--social-surface)]">
                <div className="mx-auto h-full w-full max-w-content p-3">
                    <TerminalView onMount={handleTerminalMount} onResize={handleResize} className="h-full w-full" />
                </div>
            </div>

            <div className="bg-[var(--social-surface)] border-t border-[var(--social-border)] pb-[env(safe-area-inset-bottom)]">
                <div className="mx-auto w-full max-w-content px-3">
                    <div className="flex flex-col gap-2 py-2">
                        <Button
                            variant="secondary"
                            onClick={() => {
                                void handlePasteAction()
                            }}
                            disabled={quickInputDisabled}
                            className="w-full"
                        >
                            {t('button.paste')}
                        </Button>
                        {QUICK_INPUT_ROWS.map((row, rowIndex) => (
                            <div
                                key={`terminal-quick-row-${rowIndex}`}
                                className="flex items-stretch overflow-hidden rounded-2xl bg-[var(--social-muted)]"
                            >
                                {row.map((input) => {
                                    const modifier = input.modifier
                                    const isCtrl = modifier === 'ctrl'
                                    const isAlt = modifier === 'alt'
                                    const isActive = (isCtrl && ctrlActive) || (isAlt && altActive)
                                    return (
                                        <QuickKeyButton
                                            key={input.label}
                                            input={input}
                                            disabled={quickInputDisabled}
                                            isActive={isActive}
                                            onPress={handleQuickInput}
                                            onToggleModifier={handleModifierToggle}
                                        />
                                    )
                                })}
                            </div>
                        ))}
                    </div>
                </div>
            </div>

            <Dialog
                open={pasteDialogOpen}
                onOpenChange={(open) => {
                    setPasteDialogOpen(open)
                    if (!open) {
                        setManualPasteText('')
                    }
                }}
            >
                <DialogContent className="max-w-md">
                    <DialogHeader>
                        <DialogTitle>{t('terminal.paste.fallbackTitle')}</DialogTitle>
                        <DialogDescription>
                            {t('terminal.paste.fallbackDescription')}
                        </DialogDescription>
                    </DialogHeader>
                    <textarea
                        value={manualPasteText}
                        onChange={(event) => setManualPasteText(event.target.value)}
                        placeholder={t('terminal.paste.placeholder')}
                        className={`mt-2 min-h-32 resize-y ${DIALOG_INPUT_CLASS}`}
                        autoCapitalize="none"
                        autoCorrect="off"
                    />
                    <div className="mt-3 flex justify-end gap-2">
                        <Button
                            type="button"
                            variant="secondary"
                            onClick={() => {
                                setPasteDialogOpen(false)
                                setManualPasteText('')
                            }}
                        >
                            {t('button.cancel')}
                        </Button>
                        <Button
                            type="button"
                            onClick={handleManualPasteSubmit}
                            disabled={!manualPasteText.trim()}
                        >
                            {t('button.paste')}
                        </Button>
                    </div>
                </DialogContent>
            </Dialog>
        </div>
    )
}
