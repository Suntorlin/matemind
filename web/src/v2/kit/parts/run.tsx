import { inTwo } from '@/i18n/runtime'
import { useRef, useState } from 'react'
import { Button, IconButton, type Choice } from '../Controls'
import { IconBrain, IconCheck, IconDown } from '../Icons'
import { usePhone } from '../media'
import { Menu, Sheet } from '../Overlays'
import { Segments } from './me'

/** 模型和思考: an icon, or its words once something is set. Opens the models with what each is good for, by who makes them, and how long to think. */
export function RunMenu(props: { words: string; look?: 'val' | 'pill'; model: string; models: Choice[]; onModel: (v: string) => void; effort: string; efforts: Choice[]; onEffort: (v: string) => void; onOpen?: () => void; onClose?: () => void; /** By tab: where those can be used. */ where?: Record<string, string>; /** Whose quota it uses, on the tab these belong to. The first one is the usual one. */ accounts?: { tab: string; list: Choice[]; value: string; onPick: (v: string) => void } }) {
    const phone = usePhone(), [open, setOpen] = useState(false), btn = useRef<HTMLSpanElement>(null), [all, setAll] = useState(false), [who, setWho] = useState(false)
    const tabs = [...new Set(props.models.flatMap((m) => (m.tab ? [m.tab] : [])))], [picked, setPicked] = useState(''), tab = picked || props.models.find((m) => m.value === props.model)?.tab || tabs[0] || ''
    const here = tabs.length > 1 ? props.models.filter((m) => m.tab === tab) : props.models, older = (m: Choice) => m.group === '更早的版本'
    const list = here.filter((m) => all || !older(m) || m.value === props.model), more = here.length - list.length, where = props.where?.[tab]
    const close = () => { setOpen(false); setAll(false); setWho(false); setPicked(''); props.onClose?.() }
    /** Another tab is another choice: its first model is taken with it (Claude: the default), so nobody leaves with a tab open and nothing picked. */
    const turn = (t: string) => { setPicked(t); setAll(false); const first = props.models.find((m) => m.tab === t); if (first && t !== tab) props.onModel(first.value) }
    const own = props.accounts && props.accounts.list.length > 2 && (tabs.length < 2 || tab === props.accounts.tab) ? props.accounts : null, now = own?.list.find((a) => a.value === own.value) ?? own?.list[0]
    const inside = (
        <>
            {tabs.length > 1 ? <div className="m-runpick__t"><Segments label="用哪家的" value={tab} options={tabs.map((t) => ({ value: t, label: t }))} onPick={turn} />{where ? <span className="m-note">{where}</span> : null}</div> : null}
            <div role="listbox" aria-label="模型">{list.map((m) => (
                <button key={m.value} type="button" role="option" aria-selected={props.model === m.value} data-autofocus={props.model === m.value ? '' : undefined} className="m-menu__item" onClick={() => props.onModel(m.value)}>
                    <span className="m-menu__b">{m.label}</span>{m.end ? <span className="m-note">{m.end}</span> : null}{props.model === m.value ? <IconCheck /> : null}
                </button>
            ))}{more ? <button type="button" className="m-menu__item m-soft" onClick={() => setAll(true)}><span className="m-menu__b">更早的版本</span><span className="m-note">{more} {inTwo('个', 'more')}</span></button> : null}</div>
            <div className="m-runpick__e"><span className="m-note">想多深。越高越慢，也越费额度</span><Segments label="思考" value={props.effort} options={props.efforts} onPick={props.onEffort} /></div>
            {own ? <div className="m-runpick__a">
                <button type="button" className="m-menu__item" aria-expanded={who} onClick={() => setWho(!who)}><span className="m-menu__b">账号</span><span className="m-note m-clamp1">{now?.label}</span><IconDown className={who ? 'm-chev m-chev--up' : 'm-chev'} /></button>
                {who ? <div role="listbox" aria-label="账号">{own.list.map((a) => (
                    <button key={a.value} type="button" role="option" aria-selected={a === now} className="m-menu__item" onClick={() => { own.onPick(a.value); setWho(false) }}><span className="m-menu__b">{a.label}</span>{a.end ? <span className="m-note">{a.end}</span> : null}{a === now ? <IconCheck /> : null}</button>
                ))}</div> : null}
            </div> : null}
        </>
    )
    return (
        <span ref={btn} className="m-runpick">
            {props.words ? <button type="button" className={props.look === 'val' ? 'm-val' : 'm-pill'} aria-haspopup="dialog" aria-expanded={open} aria-label={`模型和思考：${props.words}`} onClick={() => { if (open) close(); else { props.onOpen?.(); setOpen(true) } }}><span className="m-clamp1">{props.words}</span><IconDown className="m-chev" /></button>
                : <IconButton label="模型和思考" onClick={() => { if (open) close(); else { props.onOpen?.(); setOpen(true) } }}><IconBrain /></IconButton>}
            {!open ? null : phone ? <Sheet title="模型和思考" onClose={close} foot={<Button kind="primary" onClick={close}>好了</Button>}><div className="m-runpick__s">{inside}</div></Sheet>
                : <Menu trigger={btn} label="模型和思考" onClose={close}>{inside}</Menu>}
        </span>
    )
}
