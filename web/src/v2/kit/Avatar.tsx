import { inTwo } from '@/i18n/runtime'
import { useMemo } from 'react'
import { TEXTURES } from '../textures'
import { TEXTURES_ORDER, type AgentState, type Employee, type Texture } from '../api/model'
import { goneStaff } from '../api/gone'
import { useEmployees } from '../api/hooks'

export function useEmployeeMap(): Map<string, Employee> {
    const { data } = useEmployees()
    return useMemo(() => new Map((data ?? []).map((e) => [e.id, e])), [data])
}

/** An employee's name; 「你」 when there is no employee. */
export function useEmployeeName(id: string | null | undefined): string {
    const map = useEmployeeMap()
    return id ? map.get(id)?.name ?? goneStaff.get(id) ?? inTwo('员工', 'the employee') : '你'
}

function textureOf(id: string): Texture {
    let h = 0
    for (const c of id) h = (h * 31 + c.charCodeAt(0)) >>> 0
    return TEXTURES_ORDER[h % TEXTURES_ORDER.length]
}

export type AvatarSize = 24 | 28 | 36 | 44 | 52 | 88

/** An employee's face. The eyes tell the state: wait looks at you, busy half shut, done calm, stuck ringed, off two small dots. No id = you. */
export function Avatar(props: { id: string | null; state?: AgentState; size?: AvatarSize }) {
    const e = useEmployeeMap().get(props.id ?? '')
    const texture = props.id ? e?.texture ?? textureOf(props.id) : 'iris'
    const size = props.size ?? 36
    return (
        <span className={`m-av${size === 36 ? '' : ` m-av--${size}`}`} data-s={props.id ? props.state ?? e?.state ?? 'off' : undefined} role="img" aria-label={props.id ? e?.name ?? goneStaff.get(props.id) ?? inTwo('员工', 'the employee') : '你'} style={{ backgroundImage: `url(${TEXTURES[`${texture}:`]})` }}><i /></span>
    )
}

/** 小哈: a terminal, not an orb. */
export function Xiaoha(props: { size?: 24 | 28 | 36 | 56 }) {
    const size = props.size ?? 36
    return <span className={`m-xh${size === 36 ? '' : ` m-xh--${size}`}`} role="img" aria-label="小哈" />
}
