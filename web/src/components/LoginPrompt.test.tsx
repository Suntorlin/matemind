import { afterEach, describe, it, expect, vi, beforeEach } from 'vitest'
import { cleanup, render, screen, fireEvent } from '@testing-library/react'
import { I18nProvider } from '@/lib/i18n-context'
import { LoginPrompt, NoAnswer } from './LoginPrompt'

function renderWithProviders(ui: React.ReactElement) {
    return render(
        <I18nProvider>
            {ui}
        </I18nProvider>
    )
}

describe('LoginPrompt', () => {
    afterEach(cleanup)
    beforeEach(() => {
        vi.clearAllMocks()
        const localStorageMock = {
            getItem: vi.fn(() => 'en'),
            setItem: vi.fn(),
            removeItem: vi.fn(),
        }
        Object.defineProperty(window, 'localStorage', { value: localStorageMock })
    })

    it('is Matemind, with one field; no server and no help of another product', () => {
        vi.mocked(window.localStorage.getItem).mockReturnValue('zh-CN')
        const { container } = renderWithProviders(<LoginPrompt baseUrl="https://a.example" serverUrl={null} setServerUrl={vi.fn()} clearServerUrl={vi.fn()} onLogin={vi.fn()} />)
        expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Matemind')
        expect(container.textContent).not.toMatch(/Hub|Vibe|帮助/i)
        expect(container.querySelector('a')).toBeNull()
    })

    it('says in Chinese why it did not work, without codes', async () => {
        vi.mocked(window.localStorage.getItem).mockReturnValue('zh-CN')
        const answers: [() => Promise<Response>, string][] = [
            [async () => new Response('{"error":"Invalid access token"}', { status: 401 }), '令牌不对，检查一下再输'],
            [async () => { throw new TypeError('Failed to fetch') }, '连不上服务器'],
            [async () => new Response('<html>', { status: 502 }), '连不上服务器'],
            [async () => new Response('{}', { status: 400 }), '没登录上，再试一次'],
        ]
        renderWithProviders(<LoginPrompt baseUrl="https://a.example" serverUrl={null} setServerUrl={vi.fn()} clearServerUrl={vi.fn()} onLogin={vi.fn()} />)
        for (const [answer, said] of answers) {
            vi.stubGlobal('fetch', vi.fn(answer))
            fireEvent.change(screen.getByPlaceholderText('访问令牌'), { target: { value: `t${said}` } })
            fireEvent.click(screen.getByRole('button', { name: '登录' }))
            expect((await screen.findByRole('alert')).textContent).toBe(said)
        }
        vi.unstubAllGlobals()
    })

    it('a server that does not answer: the reason and a button', () => {
        vi.mocked(window.localStorage.getItem).mockReturnValue('zh-CN')
        const retry = vi.fn()
        renderWithProviders(<NoAnswer fault="server" busy={false} onRetry={retry} />)
        expect(screen.getByRole('heading').textContent).toBe('连不上服务器')
        fireEvent.click(screen.getByRole('button', { name: '重试' }))
        expect(retry).toHaveBeenCalledTimes(1)
    })

    it('does not clear first hub URL edit when hub URL required', async () => {
        renderWithProviders(
            <LoginPrompt
                baseUrl="https://app.example.com"
                serverUrl={null}
                setServerUrl={vi.fn((value: string) => ({ ok: true as const, value }))}
                clearServerUrl={vi.fn()}
                requireServerUrl={true}
                onLogin={vi.fn()}
            />
        )

        fireEvent.change(screen.getByPlaceholderText('Access token'), { target: { value: 'token' } })
        fireEvent.click(screen.getByRole('button', { name: 'Sign in' }))

        const hubInput = await screen.findByPlaceholderText('https://matemind.example.com')
        expect(screen.getByText('Hub URL required. Please set it before signing in.')).toBeInTheDocument()

        fireEvent.change(hubInput, { target: { value: 'https://hub.example.com' } })

        expect(hubInput).toHaveValue('https://hub.example.com')
        expect(screen.queryByText('Hub URL required. Please set it before signing in.')).not.toBeInTheDocument()
    })
})
