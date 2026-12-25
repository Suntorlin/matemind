import { useCallback, useId, useState, type FormEvent, type ReactNode } from 'react'
import { ApiClient } from '@/api/client'
import type { ServerUrlResult } from '@/hooks/useServerUrl'
import { loginFault, type LoginFault } from '@/lib/login-fault'
import { useTranslation } from '@/lib/use-translation'
import { Button, Gate, TextButton } from '@/v2/kit'

type LoginPromptProps = {
    illustration?: ReactNode
    mode?: 'login' | 'bind'
    onLogin?: (token: string) => void
    onBind?: (token: string) => Promise<void>
    baseUrl: string
    serverUrl: string | null
    setServerUrl: (input: string) => ServerUrlResult
    clearServerUrl: () => void
    requireServerUrl?: boolean
    /** Why the login that was there does not count any more. */
    fault?: LoginFault | null
}

/** 登录: the name and one field. The address of the server shows only where the app has none of its own, or was given another. */
export function LoginPrompt(props: LoginPromptProps) {
    const { t } = useTranslation(), id = useId(), bind = props.mode === 'bind'
    const [accessToken, setAccessToken] = useState(''), [busy, setBusy] = useState(false), [error, setError] = useState<string | null>(null)
    const [server, setServer] = useState(props.serverUrl ?? ''), [serverError, setServerError] = useState<string | null>(null), [openServer, setOpenServer] = useState(false)
    const canSetServer = !bind && (!!props.requireServerUrl || !!props.serverUrl), askServer = canSetServer && openServer

    const submit = useCallback(async (e: FormEvent) => {
        e.preventDefault()
        const token = accessToken.trim()
        if (!token) return setError(t('login.error.enterToken'))
        if (!bind && props.requireServerUrl && !props.serverUrl) { setServerError(t('login.server.required')); return setOpenServer(true) }
        setBusy(true); setError(null)
        try {
            if (bind) {
                if (!props.onBind) return setError(t('login.error.bindingUnavailable'))
                await props.onBind(token)
            } else {
                if (!props.onLogin) return setError(t('login.error.loginUnavailable'))
                // Tried here first, so a wrong token stays on this page with its reason.
                await new ApiClient('', { baseUrl: props.baseUrl }).authenticate({ accessToken: token })
                props.onLogin(token)
            }
        } catch (x) {
            setError(t(`login.error.${loginFault(x)}`))
        } finally {
            setBusy(false)
        }
    }, [accessToken, bind, props, t])

    const saveServer = () => {
        const r = props.setServerUrl(server)
        if (!r.ok) return setServerError(t('login.server.bad'))
        setServerError(null); setServer(r.value); setOpenServer(false)
    }

    const said = error ?? (props.fault ? t(`login.error.${props.fault}`) : null)
    return (
        <Gate title={bind ? t('login.bind.title') : t('login.title')} picture={props.illustration}>
            <form className="m-gate__form" onSubmit={(e) => void submit(e)}>
                <label className="m-field"><span className="m-sr">{t('login.placeholder')}</span>
                    <input type="password" value={accessToken} onChange={(e) => { setAccessToken(e.target.value); setError(null) }} placeholder={t('login.placeholder')} autoComplete="current-password" autoFocus disabled={busy} aria-invalid={said ? true : undefined} aria-describedby={said ? `${id}-said` : undefined} />
                </label>
                {said ? <p id={`${id}-said`} className="m-gate__said" role="alert">{said}</p> : null}
                <Button submit block kind="primary" busy={busy} disabled={!accessToken.trim()}>{busy ? t(bind ? 'login.bind.submitting' : 'login.submitting') : t(bind ? 'login.bind.submit' : 'login.submit')}</Button>
            </form>
            {askServer ? (
                <form className="m-gate__form" onSubmit={(e) => { e.preventDefault(); saveServer() }}>
                    <label className="m-field"><span className="m-note">{t('login.server.origin')}</span><input type="url" value={server} onChange={(e) => { setServer(e.target.value); setServerError(null) }} placeholder={t('login.server.placeholder')} aria-invalid={serverError ? true : undefined} /></label>
                    {serverError ? <p className="m-gate__said" role="alert">{serverError}</p> : null}
                    <Button submit block>{t('login.server.save')}</Button>
                    {props.serverUrl ? <TextButton onClick={() => { props.clearServerUrl(); setServer(''); setServerError(null); setOpenServer(false) }}>{t('login.server.useSameOrigin')}</TextButton> : null}
                </form>
            ) : canSetServer ? <TextButton onClick={() => setOpenServer(true)}>{t('login.server.change')}</TextButton> : null}
        </Gate>
    )
}

/** The server did not answer at the start. The login is kept; useAuth goes on trying, and the button tries now. */
export function NoAnswer(props: { fault: LoginFault; busy: boolean; onRetry: () => void }) {
    const { t } = useTranslation()
    return (
        <Gate title={t(`login.error.${props.fault}`)}>
            <p className="m-soft m-gate__text" role="status">{t('login.noAnswer')}</p>
            <Button block kind="primary" busy={props.busy} onClick={props.onRetry}>{t('login.retry')}</Button>
        </Gate>
    )
}
