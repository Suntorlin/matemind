import '@git-diff-view/react/styles/diff-view-pure.css'
import { useMemo } from 'react'
import { DiffModeEnum, DiffView } from '@git-diff-view/react'
import { useDiffViewMode } from '@/hooks/useDiffViewMode'
import { useTheme } from '@/hooks/useTheme'
import { usePhone } from './media'
import { Segments } from './parts/me'

const SIDES = [{ value: 'one', label: '一栏' }, { value: 'two', label: '左右对照' }] as const

/** The changes of one file. Loaded only when one opens (kit/parts/tools.tsx). A phone has room for one column only. */
export default function Diff(props: { path: string; language: string; before: string; after: string; diff: string }) {
    const { isDark } = useTheme(), phone = usePhone(), { diffViewMode, setDiffViewMode } = useDiffViewMode()
    const { path, language, before, after, diff } = props
    const data = useMemo(() => ({ oldFile: { fileName: path, fileLang: language, content: before }, newFile: { fileName: path, fileLang: language, content: after }, hunks: [diff] }), [path, language, before, after, diff])
    return (
        <div className="m-diff">
            {phone ? null : <Segments label="改动怎么排" value={diffViewMode === DiffModeEnum.SplitGitHub ? 'two' : 'one'} options={[...SIDES]} onPick={(v) => setDiffViewMode(v === 'two' ? DiffModeEnum.SplitGitHub : DiffModeEnum.Unified)} />}
            <DiffView data={data} diffViewMode={phone ? DiffModeEnum.Unified : diffViewMode} diffViewTheme={isDark ? 'dark' : 'light'} diffViewHighlight diffViewWrap diffViewFontSize={13} />
        </div>
    )
}
