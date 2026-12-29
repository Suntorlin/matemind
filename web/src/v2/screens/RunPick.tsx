import { useEffect, useState } from 'react'
import { AGENT_LABEL, agentOfModel, modelName, resolveModel, type RunWith } from '@matemind/protocol/v2'
import { RunMenu } from '../kit'
import { useAccounts } from './whereRuns'
import { EFFORTS, useModels, useWhere } from './employeeSetup'

const effortOf = (e?: string | null) => (e ? EFFORTS.find((x) => x.value === e)?.label ?? e : '')

/** True a while after the page opened, or at once when asked: what only an open menu shows does not stand in the way of the page itself. */
function useQuiet(): [boolean, () => void] {
    const [quiet, setQuiet] = useState(false)
    useEffect(() => { const t = setTimeout(() => setQuiet(true), 2_500); return () => clearTimeout(t) }, [])
    return [quiet, () => setQuiet(true)]
}

/** 「Opus 5.6，思考很高」. '' = nothing is set. */
export const runWords = (w?: RunWith | null) => [w?.model ? modelName(w.model) : '', w?.effort ? `思考${effortOf(w.effort)}` : '', w?.account ? `账号 ${w.account.split('@')[0]}` : ''].filter(Boolean).join('，')

/**
 * What one thing runs with: its model and how long it thinks. An icon while nothing is set, so it is out of the way; its words
 * once it is. accounts: the Claude account it starts on can be picked too; not where the session runs already. as: what it runs with when nothing is set here, said on the page of an item.
 */
export function RunPick(props: { value?: RunWith | null; onPick: (w: RunWith) => void; as?: string; look?: 'val' | 'pill'; accounts?: boolean }) {
    // What is picked counts when the menu closes: a look at the other tabs on the page of an item must not change its model three times.
    const [draft, setDraft] = useState<RunWith | null>(null), had = props.value ?? {}, w = draft ?? had, models = useModels('跟员工走'), [quiet, now] = useQuiet(), accounts = useAccounts(!!props.accounts && quiet)
    const put = (more: RunWith) => setDraft({ model: w.model ?? null, effort: w.effort ?? null, ...(w.account || had.account ? { account: w.account ?? null } : {}), ...more })
    const done = () => {
        // The accounts are those of Claude: with a model of somebody else there is none to keep.
        const d = draft?.account && (agentOfModel(draft.model) ?? 'claude') !== 'claude' ? { ...draft, account: null } : draft
        if (d && ((d.model ?? null) !== (resolveModel(had.model) ?? null) || (d.effort ?? null) !== (had.effort ?? null) || (d.account ?? null) !== (had.account ?? null))) props.onPick(d)
        setDraft(null)
    }
    return <RunMenu onOpen={now} onClose={done} words={runWords(w) || props.as || ''} look={props.look} model={resolveModel(w.model) ?? ''} models={models} where={useWhere()} onModel={(v) => put({ model: v || null })}
        effort={w.effort ?? ''} efforts={EFFORTS} onEffort={(v) => put({ effort: (v || null) as RunWith['effort'] })}
        accounts={props.accounts ? { tab: AGENT_LABEL.claude, list: accounts, value: w.account ?? '', onPick: (v) => put({ account: v || null }) } : undefined} />
}
