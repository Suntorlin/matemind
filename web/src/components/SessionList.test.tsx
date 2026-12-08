import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { I18nProvider } from '@/lib/i18n-context'
import type { SessionSummary } from '@/types/api'
import { SessionFeed, SessionList } from './SessionList'

function renderWithProviders(ui: React.ReactElement) {
    const queryClient = new QueryClient({
        defaultOptions: {
            queries: { retry: false },
            mutations: { retry: false },
        }
    })

    return render(
        <QueryClientProvider client={queryClient}>
            <I18nProvider>
                <div style={{ height: 800 }}>
                    {ui}
                </div>
            </I18nProvider>
        </QueryClientProvider>
    )
}

function createSession(overrides: Partial<SessionSummary> = {}): SessionSummary {
    return {
        id: 'session-1',
        createdAt: Date.now(),
        active: false,
        thinking: false,
        activeAt: Date.now(),
        updatedAt: Date.now(),
        metadata: {
            path: '/workspace/project-a',
            machineId: 'machine-1'
        },
        todoProgress: null,
        pendingRequestsCount: 0,
        ...overrides
    }
}

describe('SessionList project quick-create action', () => {
    afterEach(() => {
        cleanup()
    })

    it('shows quick archive action on hover and archives on the first click', async () => {
        const archiveSession = vi.fn(async () => {})
        const api = {
            archiveSession,
            getProjectOfflineSettings: vi.fn(async () => ({ directories: [] })),
            updateProjectOfflineSettings: vi.fn(async ({ directories }: { directories: string[] }) => ({ directories }))
        }

        renderWithProviders(
            <SessionList
                sessions={[createSession({ active: true, metadata: { path: '/workspace/project-a', name: 'Demo Session', machineId: 'machine-1' } })]}
                onSelect={vi.fn()}
                onNewSession={vi.fn()}
                onRefresh={vi.fn()}
                isLoading={false}
                renderHeader={false}
                api={api as any}
            />
        )

        const sessionRow = screen.getByRole('button', { name: /demo session/i })
        fireEvent.mouseEnter(sessionRow.parentElement as HTMLElement)

        const archiveButton = screen.getByRole('button', { name: 'Archive' })
        fireEvent.click(archiveButton)

        await waitFor(() => {
            expect(archiveSession).toHaveBeenCalledWith('session-1')
        })
    })

    it('does not show quick archive action when disabled in settings', () => {
        localStorage.setItem('matemind:sessionQuickArchive', '0')

        renderWithProviders(
            <SessionList
                sessions={[createSession({ active: true, metadata: { path: '/workspace/project-a', name: 'Demo Session', machineId: 'machine-1' } })]}
                onSelect={vi.fn()}
                onNewSession={vi.fn()}
                onRefresh={vi.fn()}
                isLoading={false}
                renderHeader={false}
                api={null}
            />
        )

        const sessionRow = screen.getByRole('button', { name: /demo session/i })
        fireEvent.mouseEnter(sessionRow.parentElement as HTMLElement)

        expect(screen.queryByRole('button', { name: 'Archive' })).not.toBeInTheDocument()
    })

    beforeEach(() => {
        localStorage.clear()
        localStorage.setItem('matemind-lang', 'en')
        Object.defineProperty(window, 'matchMedia', {
            writable: true,
            value: vi.fn().mockImplementation((query: string) => ({
                matches: false,
                media: query,
                onchange: null,
                addListener: vi.fn(),
                removeListener: vi.fn(),
                addEventListener: vi.fn(),
                removeEventListener: vi.fn(),
                dispatchEvent: vi.fn(),
            }))
        })
    })

    it('passes project directory and machineId when clicking group-level +', () => {
        const onNewSession = vi.fn()
        renderWithProviders(
            <SessionList
                sessions={[createSession()]}
                onSelect={vi.fn()}
                onNewSession={onNewSession}
                onRefresh={vi.fn()}
                isLoading={false}
                renderHeader={false}
                api={null}
            />
        )

        fireEvent.click(screen.getByRole('button', { name: 'New session in this project' }))

        expect(onNewSession).toHaveBeenCalledTimes(1)
        expect(onNewSession).toHaveBeenCalledWith({
            directory: '/workspace/project-a',
            machineId: 'machine-1'
        })
    })

    it('uses quick create callback on group-level + when enabled in settings', () => {
        localStorage.setItem('matemind:projectQuickCreate', '1')
        const onNewSession = vi.fn()
        const onQuickCreateInProject = vi.fn()

        renderWithProviders(
            <SessionList
                sessions={[createSession()]}
                onSelect={vi.fn()}
                onNewSession={onNewSession}
                onQuickCreateInProject={onQuickCreateInProject}
                onRefresh={vi.fn()}
                isLoading={false}
                renderHeader={false}
                api={null}
            />
        )

        const createButton = screen.getByRole('button', { name: 'New session in this project' })
        fireEvent.mouseDown(createButton, { button: 0 })
        fireEvent.mouseUp(createButton, { button: 0 })

        expect(onQuickCreateInProject).toHaveBeenCalledTimes(1)
        expect(onQuickCreateInProject).toHaveBeenCalledWith({
            directory: '/workspace/project-a',
            machineId: 'machine-1'
        })
        expect(onNewSession).not.toHaveBeenCalled()
    })

    it('opens detailed create on right click of project + when quick create is enabled', () => {
        localStorage.setItem('matemind:projectQuickCreate', '1')
        const onNewSession = vi.fn()
        const onQuickCreateInProject = vi.fn()

        renderWithProviders(
            <SessionList
                sessions={[createSession()]}
                onSelect={vi.fn()}
                onNewSession={onNewSession}
                onQuickCreateInProject={onQuickCreateInProject}
                onRefresh={vi.fn()}
                isLoading={false}
                renderHeader={false}
                api={null}
            />
        )

        fireEvent.contextMenu(screen.getByRole('button', { name: 'New session in this project' }))

        expect(onNewSession).toHaveBeenCalledTimes(1)
        expect(onNewSession).toHaveBeenCalledWith({
            directory: '/workspace/project-a',
            machineId: 'machine-1'
        })
        expect(onQuickCreateInProject).not.toHaveBeenCalled()
    })

    it('hides verbose metadata row in compact mode', () => {
        renderWithProviders(
            <SessionList
                sessions={[createSession()]}
                onSelect={vi.fn()}
                onNewSession={vi.fn()}
                onRefresh={vi.fn()}
                isLoading={false}
                renderHeader={false}
                api={null}
                density="compact"
            />
        )

        expect(screen.queryByText(/mode:/i)).not.toBeInTheDocument()
    })

    it('does not render group-level + for the Other group', () => {
        const view = renderWithProviders(
            <SessionList
                sessions={[
                    createSession({
                        id: 'session-other',
                        metadata: null
                    })
                ]}
                onSelect={vi.fn()}
                onNewSession={vi.fn()}
                onRefresh={vi.fn()}
                isLoading={false}
                renderHeader={false}
                api={null}
            />
        )

        expect(view.queryByRole('button', { name: 'New session in this project' })).not.toBeInTheDocument()
    })

    it('auto-collapses offline sessions and reveals them on demand', () => {
        renderWithProviders(
            <SessionList
                sessions={[
                    createSession({
                        id: 'online-1',
                        active: true,
                        metadata: {
                            path: '/repo/demo',
                            name: 'Online Session',
                            flavor: 'codex'
                        }
                    }),
                    createSession({
                        id: 'offline-1',
                        active: false,
                        metadata: {
                            path: '/repo/demo',
                            name: 'Offline Session',
                            flavor: 'codex'
                        }
                    })
                ]}
                onSelect={vi.fn()}
                onNewSession={vi.fn()}
                onRefresh={vi.fn()}
                isLoading={false}
                renderHeader={false}
                api={null}
            />
        )

        expect(screen.getByText('Online Session')).toBeInTheDocument()
        expect(screen.queryByText('Offline Session')).not.toBeInTheDocument()

        const offlineToggle = screen
            .getAllByRole('button', { name: /offline/i })
            .find((button) => button.hasAttribute('aria-expanded'))

        expect(offlineToggle).toBeDefined()
        if (!offlineToggle) {
            throw new Error('offline section toggle not found')
        }
        expect(offlineToggle).toHaveAttribute('aria-expanded', 'false')

        fireEvent.click(offlineToggle)

        expect(offlineToggle).toHaveAttribute('aria-expanded', 'true')
    })


    it('can mark project offline and pull it back by creating a new session', () => {
        const onNewSession = vi.fn()
        renderWithProviders(
            <SessionList
                sessions={[
                    createSession({
                        id: 'online-project',
                        active: true,
                        metadata: {
                            path: '/repo/active-project',
                            name: 'Active Project Session',
                            machineId: 'machine-1',
                            flavor: 'codex'
                        }
                    })
                ]}
                onSelect={vi.fn()}
                onNewSession={onNewSession}
                onRefresh={vi.fn()}
                isLoading={false}
                renderHeader={false}
                api={null}
            />
        )

        const groupTitle = screen.getByTitle('/repo/active-project')
        const groupRowToggle = groupTitle.closest('button')
        expect(groupRowToggle).toBeTruthy()
        if (!groupRowToggle) {
            throw new Error('group row toggle not found')
        }

        fireEvent.contextMenu(groupRowToggle)
        fireEvent.click(screen.getByRole('menuitem', { name: 'Mark project offline' }))
        expect(screen.getByRole('button', { name: /offline projects/i })).toBeInTheDocument()

        fireEvent.click(screen.getByRole('button', { name: 'New session in this project' }))
        expect(onNewSession).toHaveBeenCalledWith({
            directory: '/repo/active-project',
            machineId: 'machine-1'
        })
    })

    it('keeps project offline preference across initial empty loading state', () => {
        localStorage.setItem('matemind:sessionsProjectOffline', JSON.stringify(['/repo/persisted']))

        const first = renderWithProviders(
            <SessionList
                sessions={[]}
                onSelect={vi.fn()}
                onNewSession={vi.fn()}
                onRefresh={vi.fn()}
                isLoading={true}
                renderHeader={false}
                api={null}
            />
        )

        first.unmount()

        renderWithProviders(
            <SessionList
                sessions={[
                    createSession({
                        id: 'persisted-project',
                        active: true,
                        metadata: {
                            path: '/repo/persisted',
                            name: 'Persisted Project',
                            machineId: 'machine-1',
                            flavor: 'codex'
                        }
                    })
                ]}
                onSelect={vi.fn()}
                onNewSession={vi.fn()}
                onRefresh={vi.fn()}
                isLoading={false}
                renderHeader={false}
                api={null}
            />
        )

        expect(screen.getByRole('button', { name: /offline projects/i })).toBeInTheDocument()
    })
})

describe('SessionFeed snoozed section', () => {
    afterEach(() => {
        cleanup()
    })

    it('folds snoozed sessions between the running and the offline ones', () => {
        const until = Date.now() + 60_000
        renderWithProviders(
            <SessionFeed
                sessions={[
                    createSession({ id: 'live', active: true, metadata: { path: '/w/a', name: 'Live Session', machineId: 'm' } }),
                    createSession({ id: 'old', metadata: { path: '/w/a', name: 'Old Session', machineId: 'm' } })
                ]}
                snoozedSessions={[
                    createSession({ id: 'later', active: true, metadata: { path: '/w/a', name: 'Later Session', machineId: 'm', tags: [`snooze:${until}`] } })
                ]}
                onSelect={vi.fn()}
                api={null}
            />
        )

        const sections = screen.getAllByRole('button', { expanded: false }).map((button) => button.textContent)
        expect(sections).toEqual(['Snoozed(1)', 'Offline(1)'])
        expect(screen.queryByText('Later Session')).not.toBeInTheDocument()

        fireEvent.click(screen.getByRole('button', { name: /snoozed/i }))
        expect(screen.getByText('Later Session')).toBeInTheDocument()
    })
})

describe('SessionFeed compliance light', () => {
    afterEach(() => {
        cleanup()
    })

    it('shows the shield only for a red light; yellow stays in the info sheet', () => {
        renderWithProviders(
            <SessionFeed
                sessions={[
                    createSession({ id: 'red', active: true, metadata: { path: '/w/a', name: 'Red Session', machineId: 'm' }, guard: { status: 'alert', reason: 'x', updatedAt: 1 } }),
                    createSession({ id: 'yellow', active: true, metadata: { path: '/w/a', name: 'Yellow Session', machineId: 'm' }, guard: { status: 'warn', reason: 'y', updatedAt: 1 } })
                ]}
                snoozedSessions={[]}
                onSelect={vi.fn()}
                api={null}
            />
        )

        expect(screen.getAllByRole('img', { name: 'Repeat violation' })).toHaveLength(1)
        expect(screen.queryByRole('img', { name: 'Rule broken' })).toBeNull()
    })
})

describe('Employee sub-sessions fold under the employee row', () => {
    beforeEach(() => {
        localStorage.clear()
        localStorage.setItem('matemind-lang', 'en')
    })
    afterEach(() => {
        cleanup()
    })

    const employee = {
        id: 'e1', namespace: 'default', name: 'Scout', emoji: '🧭', status: 'active', homePath: 'h', machineId: 'm',
        directory: '/w/app', agent: 'claude', model: null, permissionMode: null, accountGroup: null, timezone: 'UTC',
        mainSessionId: 'main', mainSessionStartedAt: 1, mainSessionCompactions: 0, dailyResetHour: 4, compactThreshold: 0.75,
        webhookSlug: null, createdAt: 1, updatedAt: 1
    }
    const sessions = () => [
        createSession({ id: 'main', active: true, metadata: { path: '/w/app', name: 'Scout', machineId: 'm', employeeId: 'e1' } }),
        createSession({ id: 'exec', active: true, metadata: { path: '/w/app-worktrees/task-1', name: '执行 · Plan API', machineId: 'm', employeeId: 'e1' } }),
        createSession({ id: 'review', active: true, pendingRequestsCount: 1, metadata: { path: '/w/app', name: '评审 · Pricing', machineId: 'm', employeeId: 'e1' } }),
        createSession({ id: 'mine', active: true, metadata: { path: '/w/app', name: 'My Own Chat', machineId: 'm' } })
    ]
    const api = () => ({
        getEmployees: vi.fn(async () => ({ employees: [employee] })),
        getTasks: vi.fn(async () => ({ tasks: [] })),
        getProjectOfflineSettings: vi.fn(async () => ({ directories: [] })),
        updateProjectOfflineSettings: vi.fn(async ({ directories }: { directories: string[] }) => ({ directories }))
    })

    it('feed: one row per employee, the waiting child bubbles up, the avatar badge unfolds the rest', async () => {
        const onSelect = vi.fn()
        renderWithProviders(<SessionFeed sessions={sessions()} snoozedSessions={[]} onSelect={onSelect} api={api() as any} />)

        const chip = await screen.findByRole('button', { name: /2 sub-sessions/ })
        expect(chip).toHaveAttribute('aria-expanded', 'false')
        expect(screen.queryByText(/sub-sessions/)).toBeNull()
        expect(screen.getByText('My Own Chat')).toBeInTheDocument()
        expect(screen.queryByText('执行 · Plan API')).not.toBeInTheDocument()
        // The child that waits on the user shows while folded.
        fireEvent.click(screen.getByRole('button', { name: /评审 · Pricing/ }))
        expect(onSelect).toHaveBeenCalledWith('review')

        onSelect.mockClear()
        fireEvent.mouseDown(chip)
        fireEvent.mouseUp(chip)
        fireEvent.click(chip)
        await waitFor(() => expect(screen.getByText('执行 · Plan API')).toBeInTheDocument())
        // Tapping the avatar unfolds; it does not open the main session.
        expect(onSelect).not.toHaveBeenCalled()
        expect(chip).toHaveAttribute('aria-expanded', 'true')
        expect(JSON.parse(localStorage.getItem('matemind.employeeFold.v1') ?? '{}')).toEqual({ e1: { expanded: true } })
    })

    it('feed: stopped sub-sessions leave the list; the unfolded family links to the employee page', async () => {
        const list = [
            ...sessions(),
            createSession({ id: 'old-clone', active: false, metadata: { path: '/w/app', name: '🧭 Scout · 旧分身', machineId: 'm', employeeId: 'e1', tags: ['employee-clone'] } }),
            createSession({ id: 'old-main', active: false, metadata: { path: '/w/app', name: 'Scout', machineId: 'm', employeeId: 'e1' } })
        ]
        localStorage.setItem('matemind.employeeFold.v1', JSON.stringify({ e1: { expanded: true } }))
        renderWithProviders(<SessionFeed sessions={list} snoozedSessions={[]} onSelect={vi.fn()} api={api() as any} />)

        await screen.findByRole('button', { name: /2 sub-sessions/ })
        expect(screen.getByRole('button', { name: /All history \(2\)/ })).toBeInTheDocument()
        expect(screen.queryByText('旧分身')).toBeNull()
    })

    it('project list: children in another folder fold under the employee row too', async () => {
        renderWithProviders(
            <SessionList
                sessions={sessions()}
                onSelect={vi.fn()}
                onNewSession={vi.fn()}
                onRefresh={vi.fn()}
                isLoading={false}
                renderHeader={false}
                api={api() as any}
                itemVariant="feed"
            />
        )
        await screen.findByRole('button', { name: /2 sub-sessions/ })
        expect(screen.queryByText('执行 · Plan API')).not.toBeInTheDocument()
        expect(screen.queryByText('sa-worktrees/task-1')).not.toBeInTheDocument()
    })
})
