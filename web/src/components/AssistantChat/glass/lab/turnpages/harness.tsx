/**
 * The real TurnPages (一问一页) with made-up turns and no hub, for Playwright (run-first-swipe.mjs).
 * Query: ?glass=1 turns 液态玻璃翻页 on; ?busyMs=N&busyFor=M blocks the main thread N ms at a time, over
 * the first M ms after load, the way a page that is still loading does (default: no blocking).
 */
import '@/index.css'
import { createRoot } from 'react-dom/client'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { I18nProvider } from '@/lib/i18n-context'
import { TurnPages } from '@/components/AssistantChat/TurnPages'
import { GLASS_FLIP_STORAGE_KEY } from '@/hooks/useGlassFlipPreference'
import type { ConversationTurn, Session } from '@/types/api'

const params = new URLSearchParams(location.search)
localStorage.setItem(GLASS_FLIP_STORAGE_KEY, params.get('glass') === '1' ? 'on' : 'off')

const now = Date.now()
const turns: ConversationTurn[] = Array.from({ length: 6 }, (_, i) => ({
    id: `turn-${i}`,
    sessionId: 'harness',
    turnIndex: i,
    status: 'closed',
    userMessageId: null,
    userSeq: null,
    agentStartSeq: null,
    agentEndSeq: null,
    messageCount: 2,
    userPreview: `第 ${i + 1} 个问题：液态玻璃翻页的手势测试页`,
    assistantPreview: Array.from({ length: 30 }, (_, k) => `第 ${i + 1} 页第 ${k + 1} 段。这里是回答正文，用来撑出一页内容。`).join('\n\n'),
    createdAt: now - (6 - i) * 60_000,
    updatedAt: now - (6 - i) * 60_000,
}))
const session = { id: 'harness', active: false, thinking: false, metadata: { path: '/tmp' } } as unknown as Session

function App() {
    return (
        <div style={{ height: '100vh', display: 'flex', flexDirection: 'column' }}>
            <TurnPages
                turns={turns}
                isLoading={false}
                hasMore={false}
                isLoadingMore={false}
                onLoadMoreTurns={() => {}}
                listOpen={false}
                onListOpenChange={() => {}}
                api={null}
                session={session}
                thinking={false}
                onSendNotes={() => true}
            />
        </div>
    )
}

createRoot(document.getElementById('root')!).render(
    <I18nProvider>
        <QueryClientProvider client={new QueryClient()}>
            <App />
        </QueryClientProvider>
    </I18nProvider>,
)

const busyMs = Number(params.get('busyMs') ?? 0)
const busyFor = Number(params.get('busyFor') ?? 0)
if (busyMs > 0) {
    const start = performance.now()
    const timer = window.setInterval(() => {
        if (performance.now() - start > busyFor) { window.clearInterval(timer); return }
        const until = performance.now() + busyMs
        while (performance.now() < until) { /* a long task */ }
    }, 30)
}
