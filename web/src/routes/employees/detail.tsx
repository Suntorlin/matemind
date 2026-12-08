import { useState, type ReactNode } from 'react'
import { useNavigate, useParams } from '@tanstack/react-router'
import { LoadingState } from '@/components/LoadingState'
import { formatRelativeTime } from '@/components/SessionList'
import { getMachineTitle } from '@/components/NewSession/MachineSelector'
import { SessionParams } from '@/components/NewSession/SessionParams'
import { DesktopPaneHeader } from '@/components/mobile/DesktopPaneHeader'
import { Orb } from '@/components/mobile/SessionAvatar'
import { SubPageHeader } from '@/components/mobile/SubPageHeader'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Chip } from '@/components/ui/Chip'
import { ConfirmDialog } from '@/components/ui/ConfirmDialog'
import { EmptyState } from '@/components/ui/EmptyState'
import { FeedRow } from '@/components/ui/FeedRow'
import { FitText } from '@/components/ui/FitText'
import { ListGroup, ListRow } from '@/components/ui/ListRow'
import { AutoTextarea } from '@/components/ui/AutoTextarea'
import { Switch } from '@/components/ui/Switch'
import { TextField } from '@/components/ui/TextField'
import { useEmployeeActions } from '@/hooks/mutations/useEmployeeActions'
import { useEmployee, useEmployeeIdentity, useEmployeeMemory, useEmployeeMetrics, useEmployeeReviews, useEmployeeSessions } from '@/hooks/queries/useEmployees'
import { useMachines } from '@/hooks/queries/useMachines'
import { useIsMobileLayout } from '@/hooks/useIsMobileLayout'
import { useAppContext } from '@/lib/app-context'
import { apiErrorText } from '@/lib/schedules'
import { useTranslation } from '@/lib/use-translation'
import type { Employee, EmployeeIssue, EmployeeMetrics, EmployeeSessionView } from '@/types/api'
import { useCloneSettings } from './useCloneSettings'

/** A label on the left, its value on the right; long values (paths) wrap under the label. */
function InfoRow(props: { label: string; value: ReactNode; long?: boolean }) {
    if (props.long) {
        return <ListRow wrap title={props.label} subtitle={<span className="break-all">{props.value}</span>} />
    }
    const trailing = typeof props.value === 'string'
        ? <FitText kind="value" text={props.value} className="max-w-[55vw] text-right sm:max-w-sm" />
        : <span className="block max-w-[55vw] text-right sm:max-w-sm">{props.value}</span>
    return <ListRow title={props.label} trailing={trailing} />
}

const SECTIONS = ['overview', 'identity', 'memory', 'performance', 'sessions'] as const
type Section = typeof SECTIONS[number]

/** 概览: the switch, the settings and the delete; the other sections live in their own components below. */
function OverviewSection(props: {
    employee: Employee
    openIssues: EmployeeIssue[]
    machineName: string
    updatePending: boolean
    onToggle: (active: boolean) => void
    onDelete: () => void
}) {
    const { t, locale } = useTranslation()
    const { employee, openIssues } = props
    return (
        <>
            <ListGroup>
                <ListRow
                    title={t('employees.detail.active')}
                    // The switch already says on / off; only a status the switch cannot show gets a subtitle (Spaces 12).
                    subtitle={employee.status === 'active' || employee.status === 'paused' ? undefined : t(`employees.status.${employee.status}`)}
                    trailing={(
                        <Switch
                            checked={employee.status === 'active'}
                            disabled={props.updatePending || employee.status === 'retired'}
                            onCheckedChange={props.onToggle}
                            ariaLabel={t('employees.detail.active')}
                        />
                    )}
                />
            </ListGroup>

            <ListGroup title={t('employees.detail.settings')}>
                <InfoRow label={t('newSession.machine')} value={props.machineName} />
                <InfoRow label={t('employees.form.directory')} value={employee.directory} long />
                <InfoRow label={t('employees.form.agent')} value={<span className="capitalize">{employee.agent}</span>} />
                <InfoRow label={t('employees.detail.home')} value={employee.homePath} long />
                <InfoRow label={t('employees.detail.timezone')} value={employee.timezone} />
            </ListGroup>

            <ListGroup title={t('employees.detail.issues', { n: openIssues.length })}>
                {openIssues.length === 0 ? (
                    <ListRow title={t('employees.detail.noIssues')} />
                ) : openIssues.map((issue) => (
                    <ListRow
                        key={issue.id}
                        wrap
                        title={issue.text}
                        subtitle={t('employees.detail.issueMeta', {
                            when: new Date(issue.firstSeen).toLocaleDateString(locale),
                            n: issue.seenCount
                        })}
                    />
                ))}
            </ListGroup>

            <ListGroup>
                <ListRow
                    title={<span className="text-[var(--social-danger)]">{t('employees.detail.delete')}</span>}
                    onClick={props.onDelete}
                />
            </ListGroup>
        </>
    )
}

/** 记忆: the MEMORY.md snapshot, the employee's own memory rows, and the file actions. */
/** One identity file: the title row carries the save button, the hint lives in its hover tooltip. */
function IdentityEditor(props: { label: string; hint: string; value: string; busy: boolean; onSave: (content: string) => void }) {
    const { t } = useTranslation()
    const [draft, setDraft] = useState(props.value)
    const dirty = draft !== props.value
    return (
        <ListGroup
            title={(
                <span className="flex w-full items-center justify-between">
                    <span title={props.hint} className="cursor-help">{props.label}</span>
                    <Button size="xs" variant="secondary" disabled={props.busy || !dirty} onClick={() => props.onSave(draft)}>
                        {t('employees.detail.identitySave')}
                    </Button>
                </span>
            )}
        >
            <AutoTextarea
                minRows={4}
                maxRows={18}
                className="w-full resize-none bg-transparent px-4 py-3 text-footnote leading-5 text-[var(--social-fg)] outline-none"
                value={draft}
                onChange={(event) => setDraft(event.target.value)}
            />
        </ListGroup>
    )
}

function IdentitySection(props: { employee: Employee; onNotice: (text: string) => void; onError: (err: unknown) => void }) {
    const { api } = useAppContext()
    const { t } = useTranslation()
    const { identity, isLoading, error, refetch } = useEmployeeIdentity(api, props.employee.id)
    const [saving, setSaving] = useState(false)

    const save = async (file: 'soul' | 'agents', content: string) => {
        if (!api) return
        setSaving(true)
        try {
            await api.saveEmployeeIdentity(props.employee.id, file, content)
            await refetch()
            props.onNotice(t('employees.detail.identitySaved'))
        } catch (cause) {
            props.onError(cause)
        } finally {
            setSaving(false)
        }
    }

    if (isLoading) return <LoadingState className="flex w-full justify-center py-10" />
    if (error || !identity) return <EmptyState variant="inline" title={t('employees.detail.identityLoadFailed')} subtitle={error ?? undefined} />
    return (
        <>
            <IdentityEditor label="SOUL.md" hint={t('employees.detail.soulHint')} value={identity.soul} busy={saving} onSave={(content) => void save('soul', content)} />
            <IdentityEditor label="AGENTS.md" hint={t('employees.detail.agentsHint')} value={identity.agents} busy={saving} onSave={(content) => void save('agents', content)} />
        </>
    )
}

function MemorySection(props: {
    employee: Employee
    busy: boolean
    onGenerate: () => void
    onSync: () => void
    onMaintain: () => void
}) {
    const { api } = useAppContext()
    const { t, locale } = useTranslation()
    const { view, memories, isLoading, error } = useEmployeeMemory(api, props.employee.id)

    const active = memories.filter((memory) => memory.status !== 'archived')

    return (
        <>
            <ListGroup title={t('employees.detail.memory')}>
                <div className="flex flex-wrap gap-2 px-3 py-3">
                    <Button variant="secondary" disabled={props.busy} onClick={props.onGenerate}>{t('employees.detail.generateMemory')}</Button>
                    <Button variant="secondary" disabled={props.busy} onClick={props.onSync}>{t('employees.detail.syncMemory')}</Button>
                    <Button variant="secondary" disabled={props.busy} onClick={props.onMaintain}>{t('employees.detail.maintain')}</Button>
                </div>
            </ListGroup>

            {isLoading ? (
                <LoadingState className="flex w-full justify-center py-10" />
            ) : error ? (
                <EmptyState variant="inline" title={t('employees.detail.memoryLoadFailed')} subtitle={error} />
            ) : (
                <>
                    <ListGroup title={t('employees.detail.memoryView')}>
                        {view ? (
                            <div className="px-4 py-3">
                                <p className="pb-2 text-caption text-[var(--social-fg-muted)]">
                                    {t('employees.detail.memoryViewAt', { when: new Date(view.generatedAt).toLocaleString(locale) })}
                                </p>
                                <pre className="max-h-[50vh] overflow-auto whitespace-pre-wrap break-words rounded-xl bg-[var(--social-muted)] p-3 text-footnote leading-5 text-[var(--social-fg)]">
                                    {view.content}
                                </pre>
                            </div>
                        ) : (
                            <ListRow title={t('employees.detail.memoryViewEmpty')} />
                        )}
                    </ListGroup>

                    <ListGroup title={t('employees.detail.memories', { n: active.length })}>
                        {active.length === 0 ? (
                            <ListRow title={t('employees.detail.noMemories')} />
                        ) : active.map((memory) => (
                            <ListRow
                                key={memory.id}
                                wrap
                                title={memory.text}
                                subtitle={[
                                    t(`memoryPage.level.${memory.level}`),
                                    memory.pinned ? t('employees.detail.memoryPinned') : null,
                                    new Date(memory.updatedAt).toLocaleDateString(locale)
                                ].filter(Boolean).join(' · ')}
                            />
                        ))}
                    </ListGroup>
                </>
            )}
        </>
    )
}

/** One metric line: the label left, the numbers right. */
function MetricRow(props: { label: string; value: string }) {
    return <ListRow title={props.label} trailing={<span className="text-right text-[var(--social-fg-muted)]">{props.value}</span>} />
}

function metricRows(metrics: EmployeeMetrics, t: (key: string, params?: Record<string, string | number>) => string): Array<{ label: string; value: string }> {
    return [
        { label: t('employees.detail.metric.runs'), value: t('employees.detail.metric.runsValue', { ok: metrics.scheduledRuns.succeeded, total: metrics.scheduledRuns.total }) },
        { label: t('employees.detail.metric.loops'), value: t('employees.detail.metric.loopsValue', { ok: metrics.reviews.accepted, total: metrics.reviews.closed }) },
        { label: t('employees.detail.metric.decisions'), value: t('employees.detail.metric.decisionsValue', { auto: metrics.decisions.byPrecedent, total: metrics.decisions.answered }) },
        { label: t('employees.detail.metric.guard'), value: t('employees.detail.metric.guardValue', { warn: metrics.guard.warnings, alert: metrics.guard.alerts }) },
        { label: t('employees.detail.metric.issues'), value: t('employees.detail.metric.issuesValue', { opened: metrics.issues.opened, closed: metrics.issues.closed, open: metrics.issues.open }) },
        { label: t('employees.detail.metric.corrections'), value: t('employees.detail.metric.correctionsValue', { n: metrics.corrections.count }) }
    ]
}

/** The 1-5 chips, the comment and the submit of one unscored review. */
function ReviewScoreForm(props: { pending: boolean; onSubmit: (score: number, comment: string) => void }) {
    const { t } = useTranslation()
    const [score, setScore] = useState<number | null>(null)
    const [comment, setComment] = useState('')
    const needsComment = score !== null && score <= 2 && !comment.trim()
    return (
        <div className="flex flex-col gap-2 px-4 pb-3">
            <div className="flex gap-2">
                {[1, 2, 3, 4, 5].map((value) => (
                    <Chip key={value} selected={score === value} onClick={() => setScore(value)}>{String(value)}</Chip>
                ))}
            </div>
            <TextField
                value={comment}
                placeholder={t('employees.detail.reviewCommentPlaceholder')}
                onChange={(event) => setComment(event.target.value)}
            />
            <Button
                className="self-start"
                disabled={props.pending || score === null || needsComment}
                onClick={() => { if (score !== null) props.onSubmit(score, comment.trim()) }}
            >
                {t('employees.detail.reviewSubmit')}
            </Button>
        </div>
    )
}

/** 绩效: the last 7 days' numbers and the weekly reviews with their scores. */
function PerformanceSection(props: { employee: Employee; onError: (err: unknown) => void }) {
    const { api } = useAppContext()
    const { t, locale } = useTranslation()
    const { metrics, isLoading: metricsLoading, error: metricsError } = useEmployeeMetrics(api, props.employee.id)
    const { reviews, isLoading: reviewsLoading, error: reviewsError } = useEmployeeReviews(api, props.employee.id)
    const { generateReview, scoreReview } = useEmployeeActions(api)

    const day = (value: number) => new Date(value).toLocaleDateString(locale)

    return (
        <>
            <ListGroup title={t('employees.detail.metrics')}>
                {metricsLoading ? (
                    <LoadingState className="flex w-full justify-center py-6" />
                ) : metricsError || !metrics ? (
                    <ListRow title={t('employees.detail.metricsFailed')} subtitle={metricsError ?? undefined} />
                ) : (
                    metricRows(metrics, t).map((row) => <MetricRow key={row.label} label={row.label} value={row.value} />)
                )}
            </ListGroup>

            <ListGroup title={t('employees.detail.reviews', { n: reviews.length })}>
                <div className="px-3 py-3">
                    <Button
                        variant="secondary"
                        disabled={generateReview.isPending}
                        onClick={() => generateReview.mutate(props.employee.id, { onError: props.onError })}
                    >
                        {generateReview.isPending ? t('employees.detail.generatingReview') : t('employees.detail.generateReview')}
                    </Button>
                </div>
                {reviewsLoading ? (
                    <LoadingState className="flex w-full justify-center py-6" />
                ) : reviewsError ? (
                    <ListRow title={t('employees.detail.reviewsFailed')} subtitle={reviewsError} />
                ) : reviews.length === 0 ? (
                    <ListRow title={t('employees.detail.noReviews')} />
                ) : reviews.map((review) => (
                    <div key={review.id}>
                        <ListRow
                            wrap
                            title={t('employees.detail.reviewPeriod', { from: day(review.periodStart), to: day(review.periodEnd) })}
                            subtitle={review.score !== null
                                ? [t('employees.detail.reviewScored', { score: review.score }), review.comment].filter(Boolean).join(' · ')
                                : t('employees.detail.reviewUnscored')}
                            trailing={review.score !== null ? <Badge>{`${review.score} / 5`}</Badge> : null}
                        />
                        {review.lesson ? (
                            <p className="px-4 pb-2 text-footnote text-[var(--social-danger)]">
                                {t('employees.detail.reviewLesson')}: {review.lesson}
                            </p>
                        ) : null}
                        {review.score === null ? (
                            <ReviewScoreForm
                                pending={scoreReview.isPending}
                                onSubmit={(score, comment) => scoreReview.mutate(
                                    { id: props.employee.id, reviewId: review.id, score, ...(comment ? { comment } : {}) },
                                    { onError: props.onError }
                                )}
                            />
                        ) : null}
                    </div>
                ))}
            </ListGroup>
        </>
    )
}

/** Who sent a clone or task session its job, in the user's words. */
function spawnedByLabel(view: EmployeeSessionView, sessions: EmployeeSessionView[], t: ReturnType<typeof useTranslation>['t']): string | null {
    if (!view.spawnedBy) return null
    if (view.spawnedBy === 'user') return t('employees.detail.spawnedBy.user')
    if (view.spawnedBy.startsWith('task:')) return t('employees.detail.spawnedBy.task')
    const sender = sessions.find((item) => item.sessionId === view.spawnedBy)
    return sender?.role === 'main' ? t('employees.detail.spawnedBy.main') : t('employees.detail.spawnedBy.session', { id: view.spawnedBy.slice(0, 8) })
}

/** 会话: the main session, the clones, task sessions and scheduled runs, live ones first; each with its job and result. */
function SessionsSection(props: { employee: Employee }) {
    const { api } = useAppContext()
    const { t } = useTranslation()
    const navigate = useNavigate()
    const { sessions, groupId, isLoading } = useEmployeeSessions(api, props.employee.id)

    return (
        <>
            {groupId ? (
                <ListGroup>
                    <ListRow
                        title={t('employees.detail.workGroup')}
                        subtitle={t('employees.detail.workGroupHint')}
                        onClick={() => navigate({ to: '/groups/$groupId', params: { groupId } })}
                    />
                </ListGroup>
            ) : null}
            <ListGroup title={t('employees.detail.sessions', { n: sessions.length })}>
                {isLoading ? (
                    <LoadingState className="flex w-full justify-center py-6" />
                ) : sessions.length === 0 ? (
                    <ListRow title={t('employees.detail.noSessions')} />
                ) : sessions.map((view) => {
                    const sender = spawnedByLabel(view, sessions, t)
                    const subtitle = view.result
                        ? t('employees.detail.sessionResult', { text: view.result })
                        : view.task ? `${sender ? `${sender} · ` : ''}${view.task}` : undefined
                    return (
                        <FeedRow
                            key={view.sessionId}
                            title={view.title}
                            aside={formatRelativeTime(view.resultAt ?? view.createdAt, t) ?? undefined}
                            status={(
                                <>
                                    <Badge variant={view.role === 'main' ? 'info' : view.role === 'clone' ? 'success' : 'default'}>
                                        {t(`employees.detail.role.${view.role}`)}
                                    </Badge>
                                    {view.active ? <span className="h-2 w-2 shrink-0 rounded-full bg-[var(--social-success,#34c759)]" aria-label={t('employees.detail.sessionActive')} /> : null}
                                </>
                            )}
                            subtitle={subtitle}
                            onClick={() => navigate({ to: '/sessions/$sessionId', params: { sessionId: view.sessionId } })}
                        />
                    )
                })}
            </ListGroup>
        </>
    )
}

export default function EmployeeDetailPage() {
    const { api } = useAppContext()
    const { t } = useTranslation()
    const navigate = useNavigate()
    const { employeeId } = useParams({ from: '/employees/$employeeId' })
    const { employee, openIssues, isLoading, error } = useEmployee(api, employeeId)
    const { machines } = useMachines(api, true)
    const { update, remove, wake, spawnClone, generateMemory, syncMemory, maintain } = useEmployeeActions(api)
    const [wakeText, setWakeText] = useState('')
    const clone = useCloneSettings(api, employee)
    const [deleteOpen, setDeleteOpen] = useState(false)
    const [notice, setNotice] = useState<string | null>(null)
    const [section, setSection] = useState<Section>('overview')

    const goBack = () => navigate({ to: '/employees' })
    const isMobile = useIsMobileLayout()

    if (!employee) {
        return (
            <div className="flex h-full min-h-0 flex-col bg-[var(--social-canvas)]">
                {isMobile ? <SubPageHeader title={t('employees.title')} onBack={goBack} /> : <DesktopPaneHeader title={t('employees.title')} />}
                <div className="min-h-0 flex-1 overflow-y-auto">
                    {isLoading ? (
                        <LoadingState className="flex w-full justify-center py-16" />
                    ) : (
                        <EmptyState
                            variant="page"
                            title={error ? t('employees.loadFailed') : t('employees.detail.notFound')}
                            subtitle={error ?? undefined}
                            action={{ label: t('employees.detail.backToList'), onClick: goBack }}
                        />
                    )}
                </div>
            </div>
        )
    }

    const name = `${employee.emoji ? `${employee.emoji} ` : ''}${employee.name}`
    const machine = machines.find((item) => item.id === employee.machineId)
    const machineName = machine ? getMachineTitle(machine) : employee.machineId.slice(0, 8)

    const report = (text: string) => setNotice(text)
    const fail = (err: unknown) => setNotice(`${t('employees.detail.actionFailed')}: ${apiErrorText(err)}`)

    const handleWake = () => {
        setNotice(null)
        wake.mutate({ id: employee.id, ...(wakeText.trim() ? { text: wakeText.trim() } : {}) }, {
            onSuccess: (result) => {
                setWakeText('')
                report(t(`employees.detail.wake.${result.outcome}`))
                navigate({ to: '/sessions/$sessionId', params: { sessionId: result.sessionId } })
            },
            onError: fail
        })
    }
    const handleClone = () => {
        const text = wakeText.trim()
        if (!text) return
        setNotice(null)
        spawnClone.mutate({ id: employee.id, text, ...clone.spawnSettings() }, {
            onSuccess: (result) => {
                setWakeText('')
                report(t(`employees.detail.clone.${result.outcome}`))
                navigate({ to: '/sessions/$sessionId', params: { sessionId: result.sessionId } })
            },
            onError: fail
        })
    }
    const handleToggle = (active: boolean) => {
        setNotice(null)
        update.mutate({ id: employee.id, patch: { status: active ? 'active' : 'paused' } }, { onError: fail })
    }

    const memoryBusy = generateMemory.isPending || syncMemory.isPending || maintain.isPending

    return (
        <div className="flex h-full min-h-0 flex-col bg-[var(--social-canvas)]">
            {isMobile ? (
                <SubPageHeader title={name} subtitle={employee.directory} onBack={goBack} />
            ) : (
                <DesktopPaneHeader avatar={<Orb seed={employee.id} size={36} muted={employee.status !== 'active'} />} title={name} subtitle={employee.directory} />
            )}
            <div className="min-h-0 flex-1 overflow-y-auto">
                <div className="mx-auto w-full max-w-content px-5 pb-10 pt-4">
                    <div className="flex flex-col gap-5">
                        <div className="flex flex-col gap-2">
                            <TextField
                                value={wakeText}
                                placeholder={t('employees.detail.wakePlaceholder')}
                                onChange={(event) => setWakeText(event.target.value)}
                            />
                            {api && clone.params ? (
                                <SessionParams
                                    title={t('employees.detail.cloneParams')}
                                    api={api}
                                    agent={clone.agent}
                                    machineId={employee.machineId}
                                    model={clone.params.model}
                                    customModel={clone.params.customModel}
                                    thinkEffort={clone.params.thinkEffort}
                                    serviceTier={clone.params.serviceTier}
                                    yoloMode={clone.params.yoloMode}
                                    alwaysYolo={clone.alwaysYolo}
                                    claudeAccount={clone.params.claudeAccount}
                                    isDisabled={spawnClone.isPending}
                                    onModelChange={clone.edit('model')}
                                    onCustomModelChange={clone.edit('customModel')}
                                    onThinkEffortChange={clone.edit('thinkEffort')}
                                    onServiceTierChange={clone.edit('serviceTier')}
                                    onYoloChange={clone.edit('yoloMode')}
                                    onClaudeAccountChange={clone.edit('claudeAccount')}
                                />
                            ) : null}
                            {/* Three buttons do not fit 358px: the row wraps instead of running off the edge (Spaces 16). */}
                            <div className="flex flex-wrap gap-2">
                                <Button className="flex-1 sm:flex-none" onClick={handleWake} disabled={wake.isPending || employee.status !== 'active'}>
                                    {wake.isPending ? t('employees.detail.waking') : t('employees.detail.wakeNow')}
                                </Button>
                                <Button
                                    variant="secondary"
                                    className="flex-1 sm:flex-none"
                                    onClick={handleClone}
                                    disabled={spawnClone.isPending || employee.status !== 'active' || !wakeText.trim()}
                                    title={t('employees.detail.cloneHint')}
                                >
                                    {spawnClone.isPending ? t('employees.detail.cloning') : t('employees.detail.cloneNow')}
                                </Button>
                                {employee.mainSessionId ? (
                                    <Button variant="secondary" onClick={() => navigate({ to: '/sessions/$sessionId', params: { sessionId: employee.mainSessionId! } })}>
                                        {t('employees.detail.openMainSession')}
                                    </Button>
                                ) : null}
                            </div>
                            {notice ? <p role="status" className="px-1 text-footnote text-[var(--social-fg-muted)]">{notice}</p> : null}
                        </div>

                        <div className="flex flex-wrap gap-x-2 gap-y-3" role="tablist" aria-label={t('employees.title')}>
                            {SECTIONS.map((key) => (
                                <Chip key={key} role="tab" aria-selected={section === key} selected={section === key} onClick={() => setSection(key)}>
                                    {t(`employees.detail.section.${key}`)}
                                </Chip>
                            ))}
                        </div>

                        {section === 'overview' ? (
                            <OverviewSection
                                employee={employee}
                                openIssues={openIssues}
                                machineName={machineName}
                                updatePending={update.isPending}
                                onToggle={handleToggle}
                                onDelete={() => setDeleteOpen(true)}
                            />
                        ) : section === 'identity' ? (
                            <IdentitySection employee={employee} onNotice={report} onError={fail} />
                        ) : section === 'memory' ? (
                            <MemorySection
                                employee={employee}
                                busy={memoryBusy}
                                onGenerate={() => {
                                    setNotice(null)
                                    generateMemory.mutate(employee.id, { onSuccess: () => report(t('employees.detail.memoryGenerated')), onError: fail })
                                }}
                                onSync={() => {
                                    setNotice(null)
                                    syncMemory.mutate(employee.id, { onSuccess: (result) => report(t('employees.detail.memorySynced', { state: result.state })), onError: fail })
                                }}
                                onMaintain={() => {
                                    setNotice(null)
                                    maintain.mutate(employee.id, { onSuccess: () => report(t('employees.detail.maintained')), onError: fail })
                                }}
                            />
                        ) : section === 'performance' ? (
                            <PerformanceSection employee={employee} onError={fail} />
                        ) : (
                            <SessionsSection employee={employee} />
                        )}
                    </div>
                </div>
            </div>
            <ConfirmDialog
                isOpen={deleteOpen}
                title={t('employees.detail.deleteTitle', { name: employee.name })}
                description={t('employees.detail.deleteBody')}
                confirmLabel={t('employees.detail.delete')}
                confirmingLabel={t('employees.detail.delete')}
                isPending={remove.isPending}
                destructive
                onConfirm={async () => {
                    await remove.mutateAsync(employee.id)
                    goBack()
                }}
                onClose={() => setDeleteOpen(false)}
            />
        </div>
    )
}
