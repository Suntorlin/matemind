import { inTwo } from '@/i18n/runtime'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import type { ApiClient } from '@/api/client'
import { useGitStatusFiles } from '@/hooks/queries/useGitStatusFiles'
import { useSession } from '@/hooks/queries/useSession'
import { useSessionDirectory } from '@/hooks/queries/useSessionDirectory'
import { useSessionFileSearch } from '@/hooks/queries/useSessionFileSearch'
import { useSessionFileDownload } from '@/hooks/useSessionFileDownload'
import { useTerminalSocket } from '@/hooks/useTerminalSocket'
import { normalizePreviewUrlInput } from '@/lib/preview-url'
import { queryKeys } from '@/lib/query-keys'
import { bytesOf, diffLanguageOf, fileNameOf, folderOf, imageMimeOf, isBinary, isOutsideFolder, languageOf, MAX_COPYABLE_FILE_BYTES, plainReason } from '@/lib/sessionFiles'
import { KEY_ROWS, withHeld, type Held } from '@/lib/terminalKeys'
import { decodeBase64 } from '@/lib/utils'
import type { GitFileStatus, Session } from '@/types/api'
import { AddressBar, BarHead, Blank, Button, CodeText, DiffText, Empty, Fail, Field, IconButton, IconClock, IconCopy, IconDownload, IconFolder, IconOut, IconReload, KeyPad, LineCount, Loading, P, Page, PageBox, PageFrame, Pick, Picture, Row, Rows, SearchBox, Section, Segments, Sheet, TerminalBox, TerminalScreen, TextButton, ToolFrame, ToolPart, TreeNote, TreeRow, toast, useGo, useOptionalApi, useOptionalLogin, usePhone, type TerminalHandle } from '../kit'

const TABS = [{ value: 'terminal', label: '终端' }, { value: 'files', label: '文件' }, { value: 'changes', label: '改动' }, { value: 'preview', label: '预览' }] as const
type Tab = (typeof TABS)[number]['value']
const BACK = { to: P.runtime, label: '上一页' }

/** 终端和文件: where one employee works. The terminal, the files, what changed, and a page he made. ?f= is one file. */
export function ToolsPage(props: { id: string; tab?: string; file?: string; staged?: boolean }) {
    const { id, file } = props, api = useOptionalApi(), tab: Tab = TABS.find((t) => t.value === props.tab)?.value ?? 'terminal'
    return (
        <Page nav="items" title="终端和文件" detail fixed>
            {api ? <Tools api={api} id={id} tab={tab} file={file} staged={!!props.staged} /> : <ToolFrame head={<BarHead back={BACK} title="终端和文件" />}><Empty title="登录后才能用" /></ToolFrame>}
        </Page>
    )
}

function Tools(props: { api: ApiClient; id: string; tab: Tab; file?: string; staged: boolean }) {
    const { api, id, tab, file } = props, go = useGo(), qc = useQueryClient(), { session, error, notFound, refetch } = useSession(api, id)
    // Once open, the terminal goes on behind the other parts.
    const [opened, setOpened] = useState(tab === 'terminal')
    useEffect(() => { if (tab === 'terminal') setOpened(true) }, [tab])
    const again = () => { for (const key of [queryKeys.gitStatus(id), ['session-files', id], ['session-directory', id]]) void qc.invalidateQueries({ queryKey: key }) }
    const missing = <Missing gone={notFound} error={error} onRetry={() => void refetch()} />
    return (
        <>
            <ToolFrame hidden={file !== undefined} head={
                <BarHead back={BACK} title="终端和文件" note={session?.metadata?.path} end={tab === 'files' || tab === 'changes' ? <IconButton label="重新读" onClick={again}><IconReload /></IconButton> : undefined}>
                    <Segments label="看什么" value={tab} options={[...TABS]} onPick={(t) => go(P.tools(id, t), true)} />
                </BarHead>
            }>
                {!session ? missing : (
                    <>
                        {opened ? <ToolPart fill hidden={tab !== 'terminal'}><Terminal session={session} /></ToolPart> : null}
                        {/* The list stays as it was behind an open file: folders open, words in the search. */}
                        {tab === 'files' ? <ToolPart><Files api={api} session={session} /></ToolPart> : null}
                        {tab === 'changes' ? <ToolPart><Changes api={api} session={session} /></ToolPart> : null}
                        {tab === 'preview' ? <ToolPart fill><Preview api={api} session={session} /></ToolPart> : null}
                    </>
                )}
            </ToolFrame>
            {file === undefined ? null : session ? <OneFile key={`${file}:${props.staged}`} api={api} session={session} path={file} staged={tab === 'changes' ? props.staged : undefined} back={P.tools(id, tab)} />
                : <ToolFrame head={<BarHead back={{ to: P.tools(id, tab), label: '文件列表' }} title={fileNameOf(file)} />}>{missing}</ToolFrame>}
        </>
    )
}

function Missing(props: { gone: boolean; error: Error | null; onRetry: () => void }) {
    if (props.gone) return <Blank title="找不到这里了" text="员工当时用的地方已经清掉了。" />
    return props.error ? <Fail what="没取到" error={props.error} onRetry={props.onRetry} /> : <Loading label="正在打开" />
}

/** A read that failed: nobody is there, or why in plain words. Never the text of the machine. */
function Unread(props: { what: string; error: string; session: Session; onRetry?: () => void }) {
    const why = plainReason(props.error)
    if (why.off || !props.session.active) return <Blank title={`员工没开着，${props.what}读不到`} text="他开工以后，这里就能看。" />
    return <Fail what={`${props.what}没读到`} error={new Error(why.text)} onRetry={props.onRetry} />
}

/* ------------------------------------------------------------------ 终端 */
function Terminal(props: { session: Session }) {
    const { session } = props, login = useOptionalLogin(), active = session.active
    const id = useMemo(() => crypto.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(16).slice(2)}`, [])
    const link = useTerminalSocket({ token: login?.token ?? '', baseUrl: login?.baseUrl ?? '', sessionId: session.id, terminalId: id }), { connect, disconnect, resize, write, onOutput, onExit } = link
    const screen = useRef<TerminalHandle | null>(null), size = useRef<{ cols: number; rows: number } | null>(null), asked = useRef(false), typed = useRef<{ dispose: () => void } | null>(null)
    const [ended, setEnded] = useState(false), [seen, setSeen] = useState(active), [held, setHeld] = useState<Held>(null), [pasting, setPasting] = useState(false)
    const holding = useRef<Held>(null)
    holding.current = held
    const on = link.state.status === 'connected'

    const start = useCallback(() => { const s = size.current; if (!s) return; asked.current = true; setEnded(false); connect(s.cols, s.rows) }, [connect])
    const send = useCallback((text: string) => { write(withHeld(text, holding.current)); if (holding.current) setHeld(null) }, [write])
    useEffect(() => { onOutput((data) => screen.current?.write(data)); onExit(() => { setEnded(true); screen.current?.write('\r\n') }) }, [onOutput, onExit])
    // The employee starts: the terminal opens by itself. He stops: it is closed on his side too.
    useEffect(() => { if (active) { setSeen(true); if (!asked.current) start() } else { asked.current = false; disconnect() } }, [active, start, disconnect])
    useEffect(() => () => { typed.current?.dispose(); asked.current = false; disconnect() }, [disconnect])

    const mount = (t: TerminalHandle) => { screen.current = t; typed.current?.dispose(); typed.current = t.onData(send) }
    const sized = (cols: number, rows: number) => {
        if (cols <= 0 || rows <= 0) return
        size.current = { cols, rows }
        if (!active) return
        if (asked.current) resize(cols, rows); else start()
    }
    const press = (text: string) => { if (!on) return; send(text); screen.current?.focus() }
    // Pasted words go in as they are, also when Ctrl is down.
    const put = (text: string) => { if (on && text) { write(text); setHeld(null); screen.current?.focus() } }
    const paste = async () => { try { put(await navigator.clipboard.readText()) } catch { setPasting(true) } }

    if (!seen) return <TerminalOff />
    const s = link.state, why = s.status === 'error' ? s.error : '', lost = /^Disconnected|error|timeout/i.test(why) && !/terminal/i.test(why)
    const reason = plainReason(why)
    const state = !active ? '员工没开着，终端关了' : ended ? '终端结束了' : on ? '连着' : s.status !== 'error' ? '正在连' : lost ? '断开了，正在重新连' : reason.off ? '员工没开着，终端打不开' : `终端没打开：${reason.text}`
    return (
        <>
            <TerminalBox state={state} end={active && (ended || (s.status === 'error' && !lost)) ? <TextButton onClick={start}>{ended ? '再开一个' : '再试一次'}</TextButton> : on ? <TextButton onClick={() => void paste()}>粘贴</TextButton> : null}
                keys={<KeyPad rows={KEY_ROWS} down={held} disabled={!on} onSend={press} onHold={(k) => { setHeld(held === k ? null : k); screen.current?.focus() }} />}>
                <TerminalScreen onMount={mount} onResize={sized} />
            </TerminalBox>
            {pasting ? <PasteBox onClose={() => setPasting(false)} onPaste={(t) => { setPasting(false); put(t) }} /> : null}
        </>
    )
}

const TerminalOff = () => <Blank title="员工没开着，终端打不开" text="他开工以后，这里会自己打开。" />

/** Some browsers do not let a page read what was copied: the user puts it in here. */
function PasteBox(props: { onPaste: (text: string) => void; onClose: () => void }) {
    const [text, setText] = useState('')
    return (
        <Sheet title="粘贴到终端" onClose={props.onClose} foot={<><Button kind="ghost" onClick={props.onClose}>取消</Button><Button kind="primary" disabled={!text} onClick={() => props.onPaste(text)}>放进去</Button></>}>
            <Field long label="浏览器不让直接读，先贴到这里" value={text} onChange={setText} />
        </Sheet>
    )
}

/* ------------------------------------------------------------------ 文件 */
function Files(props: { api: ApiClient; session: Session }) {
    const { api, session } = props, [find, setFind] = useState(''), [asked, setAsked] = useState('')
    // A search goes over the whole folder on the machine: it waits until the typing stops.
    useEffect(() => { const t = setTimeout(() => setAsked(find.trim()), 250); return () => clearTimeout(t) }, [find])
    const root = useSessionDirectory(api, session.id, '')
    if (root.error) return <Unread what="文件" error={root.error} session={session} onRetry={() => void root.refetch()} />
    return (
        <>
            <SearchBox value={find} onChange={setFind} placeholder="找文件" />
            {find.trim() ? <Found api={api} session={session} text={asked} waits={asked !== find.trim()} /> : <Folder api={api} session={session} path="" depth={0} />}
        </>
    )
}

function Found(props: { api: ApiClient; session: Session; text: string; waits: boolean }) {
    const { api, session, text } = props, q = useSessionFileSearch(api, session.id, text, { enabled: !!text })
    if (props.waits || q.isLoading) return <Loading label="正在找" />
    if (q.error) return <Unread what="文件" error={q.error} session={session} onRetry={() => void q.refetch()} />
    const files = q.files.filter((f) => f.fileType === 'file')
    if (!files.length) return <Empty title={`没有找到「${text}」`} />
    return <Rows label="找到的文件">{files.map((f) => <Row key={f.fullPath} title={f.fileName} note={f.filePath} to={P.tools(session.id, 'files', f.fullPath)} />)}</Rows>
}

/** What is in one folder. Each folder is read when it opens. */
function Folder(props: { api: ApiClient; session: Session; path: string; depth: number }) {
    const { api, session, path, depth } = props, q = useSessionDirectory(api, session.id, path), [open, setOpen] = useState<ReadonlySet<string>>(new Set())
    if (q.isLoading) return depth ? <TreeNote depth={depth}>正在读</TreeNote> : <Loading label="正在读文件" />
    if (q.error) { const why = plainReason(q.error); return <TreeNote depth={depth}>{why.off ? '员工没开着，读不到' : `没读到：${why.text}`}</TreeNote> }
    const at = (name: string) => (path ? `${path}/${name}` : name), flip = (name: string) => setOpen((o) => { const n = new Set(o); if (!n.delete(name)) n.add(name); return n })
    const folders = q.entries.filter((e) => e.type === 'directory'), files = q.entries.filter((e) => e.type === 'file')
    if (!folders.length && !files.length) return depth ? <TreeNote depth={depth}>空的</TreeNote> : <Empty title="这个文件夹是空的" />
    return (
        <ul aria-label={path || '文件'}>
            {folders.map((e) => <li key={e.name}><TreeRow name={e.name} depth={depth} open={open.has(e.name)} onClick={() => flip(e.name)} icon={<IconFolder />} />{open.has(e.name) ? <Folder api={api} session={session} path={at(e.name)} depth={depth + 1} /> : null}</li>)}
            {files.map((e) => <li key={e.name}><TreeRow name={e.name} depth={depth} to={P.tools(session.id, 'files', at(e.name))} /></li>)}
        </ul>
    )
}

/* ------------------------------------------------------------------ 改动 */
const KIND: Record<GitFileStatus['status'], string> = { modified: '改了', added: '新加', deleted: '删了', renamed: '改名', untracked: '新文件', conflicted: '有冲突' }

function Changes(props: { api: ApiClient; session: Session }) {
    const { api, session } = props, q = useGitStatusFiles(api, session.id), s = q.status
    if (q.isLoading) return <Loading label="正在读改动" />
    if (!s) return /not a git repository/i.test(q.error ?? '') ? <Blank title="没有改动可看" text="这个文件夹没有用 Git。" /> : <Unread what="改动" error={q.error ?? ''} session={session} onRetry={() => void q.refetch()} />
    const branches = s.repos.length ? s.repos.map((r) => (r.branch ? `${r.name} 在 ${r.branch}` : r.name)).join('，') : s.branch ? `分支 ${s.branch}` : ''
    if (!s.stagedFiles.length && !s.unstagedFiles.length) return <Blank title="没有改动" text={branches || '和上次提交的一样。'} />
    const list = (title: string, files: GitFileStatus[], staged: boolean) => (files.length ? (
        <Section title={title} note={files.length}>
            <Rows label={title}>{files.map((f) => <Row key={`${f.repo ?? ''}/${f.fullPath}`} title={f.fileName} note={[f.repo, f.filePath, f.oldPath ? `原来叫 ${f.oldPath}` : ''].filter(Boolean).join('，')} to={P.tools(session.id, 'changes', f.fullPath, staged)} end={<><LineCount added={f.linesAdded} removed={f.linesRemoved} />{KIND[f.status]}</>} />)}</Rows>
        </Section>
    ) : null)
    return (
        <>
            {branches || q.error ? <p className="m-note">{[branches, q.error ? '有几处没读全' : ''].filter(Boolean).join('，')}</p> : null}
            {list('没暂存的', s.unstagedFiles, false)}
            {list('已暂存，下次提交', s.stagedFiles, true)}
        </>
    )
}

/* -------------------------------------------------------------- 一个文件 */
const textOf = (content: string | undefined) => { const d = content ? decodeBase64(content) : { text: '', ok: true }; return d.ok ? d.text : '' }

/** One file. staged: from 改动, and which changes; undefined: from 文件, so the text comes first. */
function OneFile(props: { api: ApiClient; session: Session; path: string; staged?: boolean; back: string }) {
    const { api, session, path, staged } = props, id = session.id, git = !isOutsideFolder(path), [mode, setMode] = useState<'diff' | 'text' | null>(null)
    const diff = useQuery({ queryKey: queryKeys.gitFileDiff(id, path, staged), queryFn: () => api.getGitDiffFile(id, path, staged), enabled: git && staged !== undefined })
    const file = useQuery({ queryKey: queryKeys.sessionFile(id, path), queryFn: () => api.readSessionFile(id, path) })
    const patch = diff.data?.success ? diff.data.stdout ?? '' : ''
    const before = useQuery({ queryKey: ['git-file-snapshot', id, path, staged, 'old'], queryFn: () => api.readGitSnapshot(id, path, staged ? 'head' : 'index'), enabled: !!patch })
    const after = useQuery({ queryKey: ['git-file-snapshot', id, path, staged, 'new'], queryFn: () => api.readGitSnapshot(id, path, 'index'), enabled: !!patch && staged === true })
    const { download, isDownloading } = useSessionFileDownload(api, id, useCallback((e: Error) => { const why = plainReason(e.message); toast(`没下载成：${why.off ? '员工没开着' : why.text}`) }, []))
    const raw = file.data?.success ? file.data.content ?? '' : '', read = useMemo(() => (raw ? decodeBase64(raw) : { text: '', ok: true }), [raw])
    const mime = imageMimeOf(path), binary = !read.ok || isBinary(read.text), showDiff = !!patch && (mode ?? 'diff') === 'diff'
    const copy = (text: string, said: string) => void navigator.clipboard.writeText(text).then(() => toast(said), () => toast('没复制上，浏览器不让'))
    const canCopy = !!read.text && !binary && read.text.length <= MAX_COPYABLE_FILE_BYTES

    const body = () => {
        if (diff.isLoading || (showDiff && (before.isLoading || after.isLoading || (!staged && file.isLoading)))) return <Loading label="正在读改动" rows={10} />
        if (showDiff) return <DiffText path={path} language={diffLanguageOf(path)} before={textOf(before.data?.success ? before.data.content : undefined)} after={staged ? textOf(after.data?.success ? after.data.content : undefined) : read.text} diff={patch} />
        if (file.isLoading) return <Loading label="正在读文件" rows={10} />
        const bad = file.error ? file.error.message : file.data?.success === false ? file.data.error ?? '' : null
        if (bad !== null) return <Unread what="文件" error={bad} session={session} onRetry={() => void file.refetch()} />
        if (mime) return file.data?.truncated ? <Empty title="图片太大，下载后再看" /> : <Image base64={raw} mime={mime} name={fileNameOf(path)} />
        if (binary) return <Empty title="这不是文字，下载后再看" />
        return read.text ? <CodeText text={read.text} language={languageOf(path)} /> : <Empty title="这个文件是空的" />
    }
    return (
        <ToolFrame head={
            <BarHead back={{ to: props.back, label: '文件列表' }} title={fileNameOf(path)} note={folderOf(path)} end={<>
                {canCopy && !showDiff ? <IconButton label="复制全文" onClick={() => copy(read.text, '复制了全文')}><IconCopy /></IconButton> : null}
                <IconButton label="下载" disabled={isDownloading(path)} onClick={() => void download(path)}><IconDownload /></IconButton>
            </>}>{patch ? <Segments label="怎么看" value={showDiff ? 'diff' : 'text'} options={[{ value: 'diff', label: '改动' }, { value: 'text', label: '全文' }]} onPick={setMode} /> : null}</BarHead>
        }><ToolPart>{body()}</ToolPart></ToolFrame>
    )
}

function Image(props: { base64: string; mime: string; name: string }) {
    const [url, setUrl] = useState<string | null>(null)
    useEffect(() => {
        let u: string | null = null
        try { u = URL.createObjectURL(new Blob([bytesOf(props.base64)], { type: props.mime })) } catch { /* not a picture: the words below say so */ }
        setUrl(u)
        return () => { if (u) URL.revokeObjectURL(u) }
    }, [props.base64, props.mime])
    return url ? <Picture src={url} name={props.name} /> : <Empty title="这张图打不开" />
}

/* ------------------------------------------------------------------ 预览 */
const local = (url: string) => /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(?=[:/]|$)/.test(url)

/** A page the employee made, in the page. The address is kept with his work, so it is there the next time. */
function Preview(props: { api: ApiClient; session: Session }) {
    const { api, session } = props, phone = usePhone(), qc = useQueryClient(), saved = session.previewUrl ?? '', [typed, setTyped] = useState(saved), [bad, setBad] = useState(''), [n, setN] = useState(0)
    useEffect(() => setTyped(saved), [saved])
    const old = useQuery({ queryKey: queryKeys.previewUrlHistory, queryFn: () => api.getPreviewUrlHistory(20), staleTime: 30_000 }).data?.urls ?? []
    const save = useMutation({
        mutationFn: (url: string | null) => api.setSessionPreviewUrl(session.id, url),
        onSuccess: () => { setN((x) => x + 1); void qc.invalidateQueries({ queryKey: queryKeys.session(session.id) }); void qc.invalidateQueries({ queryKey: queryKeys.previewUrlHistory }) },
    })
    const shown = save.data && !save.isPending ? save.data.previewUrl : saved || null
    const open = (text: string) => { const r = normalizePreviewUrlInput(text); setBad(r.error ? (r.error === 'protocol' ? '网址只能用 http 或 https' : '网址写得不对') : ''); if (!r.error) { if (r.value) setTyped(r.value); save.mutate(r.value) } }
    // A page on https may not hold one on http, except from this computer: the browser shows nothing then.
    const barred = !!shown && location.protocol === 'https:' && shown.startsWith('http:') && !local(shown)
    return (
        <PageBox>
            <AddressBar value={typed} onChange={(v) => { setTyped(v); setBad('') }} onOpen={() => open(typed)}>
                {typed.trim() !== (shown ?? '') ? <Button small submit kind="primary" busy={save.isPending}>{typed.trim() ? inTwo('打开', 'Open') : '清掉'}</Button> : shown ? <IconButton label="重新打开" onClick={() => setN(n + 1)}><IconReload /></IconButton> : null}
                {shown ? <IconButton label="在新标签里打开" onClick={() => window.open(shown, '_blank', 'noopener')}><IconOut /></IconButton> : null}
                {old.length ? <Pick look="pill" label="以前打开过的" value="" icon={<IconClock />} show={phone ? '' : '以前的'} options={old.map((u) => ({ value: u, label: u.replace(/^https?:\/\//, '').replace(/\/$/, '') }))} onPick={open} /> : null}
            </AddressBar>
            {bad ? <Fail what="没打开" error={new Error(bad)} /> : save.isError ? <Fail what="网址没存上" error={save.error} onRetry={() => save.mutate(save.variables!)} /> : null}
            {!shown ? <Blank title="还没有网页" text="在上面填员工做好的网址，网页会显示在这里。" /> : barred ? <Blank title="这个网址在这里打不开" text="它不是 https，浏览器不让放进来。用右上角在新标签里打开。" /> : <PageFrame key={`${n}:${shown}`} src={shown} title="预览" />}
        </PageBox>
    )
}
