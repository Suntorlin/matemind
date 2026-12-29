import { inEnglish } from '@/i18n/runtime'
import { useState, type ReactNode } from 'react'
import { PROTOCOL_VERSION } from '@matemind/protocol'
import { getFontScaleOptions, useFontScale, type FontScale } from '@/hooks/useFontScale'
import { useEnterBehavior } from '@/hooks/useEnterBehavior'
import { useImageUploadCompression, type ImageUploadCompressionLevel, type ImageUploadCompressionTargetSize } from '@/hooks/useImageUploadCompression'
import { usePushNotifications } from '@/hooks/usePushNotifications'
import { useAppearance } from '@/hooks/useTheme'
import { LANGUAGES } from '@/lib/languages'
import { clearPersistedQueries } from '@/lib/query-cache-persist'
import { useTranslation, type Locale } from '@/lib/use-translation'
import { useMe } from '../api/hooks'
import { A, BarHead, Body, Button, dictationLang, P, Page, Pick, Row, Rows, Section, Segments, setDictationLang, SetFrame, SetLine, Sheet, TextButton, toast, useOptionalApi, usePhone } from '../kit'
import { AccountSettings } from './SettingsAccounts'
import { BackupSettings } from './SettingsBackup'
import { DataSettings } from './SettingsData'
import { MachineSettings } from './SettingsMachines'
import { WorkSettings } from './SettingsWork'

/** The groups. The key is in the address (/me/settings?g=machines), so a link opens one of them. */
const GROUPS: { key: string; label: string; show: () => ReactNode }[] = [
    { key: 'general', label: '通用', show: () => <General /> },
    { key: 'accounts', label: '账号', show: () => <AccountSettings /> },
    { key: 'machines', label: '机器', show: () => <MachineSettings /> },
    { key: 'work', label: '员工开工', show: () => <WorkSettings /> },
    { key: 'data', label: '用量和报告', show: () => <DataSettings /> },
    { key: 'backup', label: '备份', show: () => <BackupSettings /> },
    { key: 'about', label: '关于', show: () => <About /> },
]

/** 设置. Desktop: the groups stay on the left. Phone: the groups are the first page and each one is a page of its own. */
export function SettingsPage(props: { group?: string }) {
    const phone = usePhone(), open = GROUPS.find((g) => g.key === props.group) ?? (phone ? null : GROUPS[0]!)
    return (
        <Page nav="me" title={open ? `设置，${open.label}` : '设置'} detail>
            <Body>
                <BarHead back={phone && open ? { label: '设置' } : { label: '我' }} title={phone && open ? open.label : '设置'} />
                {open ? <SetFrame groups={phone ? undefined : GROUPS.map((g) => ({ to: P.settingsOf(g.key), label: g.label, current: g === open }))}><div key={open.key}>{open.show()}</div></SetFrame>
                    : <Rows label="设置分组">{GROUPS.map((g) => <Row key={g.key} title={g.label} to={P.settingsOf(g.key)} end="›" />)}</Rows>}
            </Body>
        </Page>
    )
}

const LOOKS = [{ value: 'light', label: '浅色' }, { value: 'dark', label: '深色' }, { value: 'system', label: '跟随系统' }] as const
const KEYS = [{ value: 'send', label: '发送' }, { value: 'newline', label: '换行' }] as const
const SQUEEZE = [{ value: 'off', label: '不压缩' }, { value: 'light', label: '轻一点' }, { value: 'balanced', label: '适中' }, { value: 'aggressive', label: '压到最小' }]
const SIZES = [{ value: 'auto', label: '自动' }, { value: '500kb', label: '500 KB' }, { value: '1mb', label: '1 MB' }, { value: '2mb', label: '2 MB' }, { value: '5mb', label: '5 MB' }]
const TONGUES = [{ value: 'zh-CN', label: '简体中文' }, { value: 'en', label: 'English' }]
const inWords = new Intl.DisplayNames([inEnglish() ? 'en' : 'zh-CN'], { type: 'language' })
const rank = (code: string) => { const i = ['zh-CN', 'zh-TW', 'en-US'].indexOf(code); return i < 0 ? 9 : i }
const SPOKEN = LANGUAGES.flatMap((l) => (l.code ? [{ value: l.code, label: l.code === 'zh-CN' ? '普通话' : inWords.of(l.code) ?? l.nativeName, sub: l.nativeName }] : []))
    // The common ones first, then as they are in the list.
    .sort((a, b) => rank(a.value) - rank(b.value))

function General() {
    const { appearance, setAppearance } = useAppearance(), { fontScale, setFontScale } = useFontScale(), { locale, setLocale } = useTranslation()
    const { enterBehavior, setEnterBehavior } = useEnterBehavior(), [spoken, setSpoken] = useState(dictationLang), img = useImageUploadCompression()
    const squeeze = (v: string) => { img.setImageUploadCompressionEnabled(v !== 'off'); if (v !== 'off') img.setImageUploadCompressionLevel(v as ImageUploadCompressionLevel) }
    return (
        <>
            <Section title="显示">
                <Rows label="显示">
                    <SetLine title="外观"><Segments label="外观" value={appearance} options={[...LOOKS]} onPick={setAppearance} /></SetLine>
                    <SetLine title="字号"><Pick label="字号" value={String(fontScale)} options={getFontScaleOptions().map((o) => ({ value: String(o.value), label: o.label }))} onPick={(v) => setFontScale(Number(v) as FontScale)} /></SetLine>
                    <SetLine title="语言" note="员工写的内容不变"><Pick label="语言" value={locale} options={TONGUES} onPick={(v) => setLocale(v as Locale)} /></SetLine>
                </Rows>
            </Section>
            <Section title="输入">
                <Rows label="输入">
                    <SetLine title="按回车键" note={enterBehavior === 'send' ? 'Shift 加回车是换行' : 'Shift 加回车是发送'}><Segments label="按回车键" value={enterBehavior} options={[...KEYS]} onPick={setEnterBehavior} /></SetLine>
                    <SetLine title="说话用的语言"><Pick label="说话用的语言" find="找一种语言" value={spoken} options={SPOKEN} onPick={(v) => { setDictationLang(v); setSpoken(v) }} /></SetLine>
                    <SetLine title="上传图片时"><Pick label="上传图片时" value={img.imageUploadCompressionEnabled ? img.imageUploadCompressionLevel : 'off'} options={SQUEEZE} onPick={squeeze} /></SetLine>
                    {img.imageUploadCompressionEnabled ? <SetLine title="每张图不超过"><Pick label="每张图不超过" value={img.imageUploadCompressionTargetSize} options={SIZES} onPick={(v) => img.setImageUploadCompressionTargetSize(v as ImageUploadCompressionTargetSize)} /></SetLine> : null}
                </Rows>
            </Section>
            <Section title="这台设备"><Rows label="这台设备"><Notices /><SignOut /></Rows></Section>
        </>
    )
}

/**
 * Push on this device. It shows what is true now and turns it on. There is no switch to turn it off:
 * the app subscribes again at the next start as long as the browser allows it, so off would not last.
 */
function Notices() {
    const push = usePushNotifications(useOptionalApi())
    const [busy, setBusy] = useState(false)
    const turnOn = async () => {
        setBusy(true)
        try {
            const ok = (push.permission === 'granted' || await push.requestPermission()) && await push.subscribe()
            toast(ok ? '打开了，急的事会通知到这台设备' : '没打开。看看浏览器有没有拦住通知')
        } finally { setBusy(false) }
    }
    const state = !push.isSupported ? '这个浏览器收不了通知'
        : push.permission === 'denied' ? '浏览器拦住了，去网站设置里放开'
            : push.isSubscribed ? '开着，要关去网站设置里关' : '没开'
    const can = push.isSupported && push.permission !== 'denied' && !push.isSubscribed
    return <SetLine title="通知" note={state}>{can ? <TextButton onClick={() => void turnOn()} disabled={busy}>打开</TextButton> : null}</SetLine>
}

function SignOut() {
    const name = useMe().data?.name, [leaving, setLeaving] = useState(false)
    return (
        <>
            <SetLine title="登录" note={name}><TextButton onClick={() => setLeaving(true)}>退出登录</TextButton></SetLine>
            {leaving ? <Leave onClose={() => setLeaving(false)} /> : null}
        </>
    )
}

/** Words that are only on this device: drafts, notes on reports, changes that wait. The next user must not see them. */
const stored = (which: RegExp) => Array.from({ length: localStorage.length }, (_, i) => localStorage.key(i) ?? '').filter((k) => which.test(k))
const drafts = () => stored(/^matemind[.:]/)

/** Sign out on this device: no more push here, then the stored token, the cached login and the cached pages go. */
function Leave(props: { onClose: () => void }) {
    const push = usePushNotifications(useOptionalApi())
    const [busy, setBusy] = useState(false)
    const leave = async () => {
        setBusy(true)
        if (push.isSubscribed) await push.unsubscribe()
        for (const k of [...stored(/^matemind_(access_token|auth_cache)::/), ...drafts()]) localStorage.removeItem(k)
        sessionStorage.clear()
        clearPersistedQueries()
        // Answers the app kept for a slow network.
        if ('caches' in window) await Promise.all((await caches.keys()).filter((k) => k.startsWith('api-')).map((k) => caches.delete(k))).catch(() => undefined)
        window.location.href = P.home
    }
    return (
        <Sheet title="退出这台设备上的登录？" onClose={props.onClose} foot={<><Button kind="ghost" onClick={props.onClose}>不退了</Button><Button kind="primary" busy={busy} onClick={() => void leave()}>退出</Button></>}>
            <p>员工接着做事。再登录要重新输一次访问令牌。{drafts().length ? '这台设备上还没发、还没存的字会清掉。' : ''}</p>
        </Sheet>
    )
}

function About() {
    return (
        <Rows label="关于">
            <SetLine title="版本">{__APP_VERSION__}</SetLine>
            <SetLine title="协议版本">{PROTOCOL_VERSION}</SetLine>
            <SetLine title="网站"><A className="m-link" to="https://matemind.run">matemind.run ›</A></SetLine>
        </Rows>
    )
}
