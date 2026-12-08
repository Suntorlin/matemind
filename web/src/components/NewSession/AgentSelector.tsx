import type { AgentType } from './types'
import { SegmentedControl } from '@/components/ui/FormControls'
import { useTranslation } from '@/lib/use-translation'
import { Section } from './Section'

const AGENT_NAMES: Record<AgentType, string> = {
    claude: 'Claude',
    codex: 'Codex',
    cursor: 'Cursor',
    gemini: 'Gemini',
    opencode: 'OpenCode'
}

const AGENTS: ReadonlyArray<{ value: AgentType; label: string }> = (['claude', 'codex', 'cursor', 'gemini', 'opencode'] as const)
    .map((agent) => ({ value: agent, label: AGENT_NAMES[agent] }))

/** One agent of several: a segmented control (a choice, not a filter); it scrolls sideways when the names do not fit. */
export function AgentSelector(props: {
    agent: AgentType
    isDisabled: boolean
    onAgentChange: (value: AgentType) => void
}) {
    const { t } = useTranslation()

    return (
        <Section title={t('newSession.agent')}>
            <SegmentedControl
                label={t('newSession.agent')}
                value={props.agent}
                options={AGENTS}
                disabled={props.isDisabled}
                scrollable
                onChange={props.onAgentChange}
            />
        </Section>
    )
}
