import { useEffect, useRef, useState, type MouseEvent, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { DndContext, MouseSensor, TouchSensor, closestCenter, useSensor, useSensors, type CollisionDetection, type DragEndEvent } from '@dnd-kit/core'
import { SortableContext, rectSortingStrategy, useSortable } from '@dnd-kit/sortable'
import { CSS } from '@dnd-kit/utilities'
import { IconMore, IconPin } from '../Icons'
import { Menu } from '../Overlays'
import { Desk, Wall, type DeskProps } from './items'

/** The parts of a small window one under the other, 16 apart. */
export function Form(props: { children: ReactNode }) {
    return <div className="m-form">{props.children}</div>
}

export type DeskAct = { label: string; icon?: ReactNode; run: () => void }
/** One desk of a wall the user arranges. zone: a desk moves among the desks of its own zone only; 'fixed' = it does not move. */
export type DeskOf = DeskProps & { id: string; zone: 'pinned' | 'rest' | 'fixed'; acts: DeskAct[] }
type At = { id: string; left: number; top: number; width: number; height: number }

const ZONES = ['pinned', 'rest', 'fixed'] as const
type Sorted = { containerId: DeskOf['zone']; items: string[] }
const sorted = (x?: { data: { current?: Record<string, unknown> } }) => x?.data.current?.sortable as Sorted | undefined
/** The nearest desk. In another zone: a desk stays in its own, so it goes to the first or the last place there, on that side. */
const nearest: CollisionDetection = (args) => {
    const hits = closestCenter(args), own = sorted(args.active), hit = sorted(args.droppableContainers.find((c) => c.id === hits[0]?.id))
    if (!own || !hit || hit.containerId === own.containerId) return hits
    return [{ id: own.items.at(ZONES.indexOf(hit.containerId) < ZONES.indexOf(own.containerId) ? 0 : -1)! }]
}

/**
 * 工位墙 the user arranges. The mouse drags a desk after 4 px, a finger after a hold of 220 ms (as the list of sessions did),
 * so a click or a tap still opens it. The menu of a desk: right click, a hold without a move, or 「更多」 after the link
 * (for the keyboard; it also shows under the mouse). Give the desks in order, zone by zone. onMove: put `id` where `to` stands.
 */
export function StaffWall(props: { label: string; desks: DeskOf[]; onMove: (id: string, to: string) => void }) {
    const { desks } = props, [menu, setMenu] = useState<At | null>(null), [lifted, setLifted] = useState(false)
    const spot = useRef<HTMLSpanElement>(null), finger = useRef(false), stopClick = useRef<(() => void) | null>(null)
    const sensors = useSensors(useSensor(MouseSensor, { activationConstraint: { distance: 4 } }), useSensor(TouchSensor, { activationConstraint: { delay: 220, tolerance: 8 } }))
    const nameOf = (id: unknown) => desks.find((d) => d.id === id)?.name ?? ''
    const open = desks.find((d) => d.id === menu?.id)
    const openAt = (id: string, r: Omit<At, 'id'>) => setMenu({ id, left: r.left, top: r.top, width: r.width, height: r.height })

    // A drag ends with a click on the link under it. dnd-kit hides that click from React, so the browser itself would follow the link.
    const start = () => {
        stopClick.current?.()
        const no = (e: Event) => { e.preventDefault(); e.stopPropagation() }
        window.addEventListener('click', no, true)
        stopClick.current = () => { window.removeEventListener('click', no, true); stopClick.current = null }
        setMenu(null); setLifted(true)
    }
    const stop = () => { const off = stopClick.current; setTimeout(() => off?.(), 60); setLifted(false) }
    useEffect(() => () => stopClick.current?.(), [])
    const end = (e: DragEndEvent) => {
        stop()
        const id = String(e.active.id)
        if (e.over && e.over.id !== e.active.id) props.onMove(id, String(e.over.id))
        else if (finger.current && Math.hypot(e.delta.x, e.delta.y) < 8 && e.active.rect.current.initial) openAt(id, e.active.rect.current.initial)
    }
    const context = (e: MouseEvent) => {
        const id = (e.target as HTMLElement).closest<HTMLElement>('[data-desk]')?.dataset.desk
        if (!id) return
        e.preventDefault()
        // A finger that holds also sends this one, in the middle of the drag. A key sends it with no place of the mouse.
        if (lifted || finger.current) return
        const key = e.clientX === 0 && e.clientY === 0
        openAt(id, key ? (e.target as HTMLElement).getBoundingClientRect() : { left: e.clientX, top: e.clientY, width: 0, height: 0 })
    }
    return (
        <div className="m-staffwall" onContextMenu={context} onPointerDownCapture={(e) => { finger.current = e.pointerType === 'touch' }} onKeyDownCapture={() => { finger.current = false }}>
            <DndContext sensors={sensors} collisionDetection={nearest} onDragStart={start} onDragEnd={end} onDragCancel={stop} accessibility={{ screenReaderInstructions: { draggable: '' }, announcements: {
                onDragStart: ({ active }) => `拿起了${nameOf(active.id)}`, onDragOver: ({ over }) => (over ? `到了${nameOf(over.id)}的位置` : undefined), onDragEnd: ({ active }) => `放下了${nameOf(active.id)}`, onDragCancel: ({ active }) => `${nameOf(active.id)}没有动`,
            } }}>
                <Wall label={props.label}>
                    {ZONES.map((zone) => {
                        const list = desks.filter((d) => d.zone === zone)
                        return <SortableContext key={zone} id={zone} items={list} strategy={rectSortingStrategy}>{list.map((d) => <OneDesk key={d.id} desk={d} open={menu?.id === d.id} onMore={(r) => openAt(d.id, r)} />)}</SortableContext>
                    })}
                </Wall>
            </DndContext>
            {menu && open ? (
                <>
                    {/* Outside the page: the page is zoomed by 字号, and this place was measured in the window. */}
                    {createPortal(<span ref={spot} className="m-staffwall__at" style={{ left: menu.left, top: menu.top, width: menu.width, height: menu.height }} />, document.body)}
                    <Menu key={`${menu.id} ${menu.left} ${menu.top}`} trigger={spot} label={open.name} onClose={() => setMenu(null)}>
                        <div role="menu" aria-label={open.name}>{open.acts.map((a) => <button key={a.label} type="button" role="menuitem" className="m-menu__item m-act" onClick={() => { setMenu(null); a.run() }}>{a.icon}<span className="m-menu__b">{a.label}</span></button>)}</div>
                    </Menu>
                </>
            ) : null}
        </div>
    )
}

function OneDesk(props: { desk: DeskOf; open: boolean; onMore: (r: DOMRect) => void }) {
    const { id, zone, acts: _, ...desk } = props.desk
    const { setNodeRef, listeners, transform, transition, isDragging } = useSortable({ id, disabled: zone === 'fixed' })
    return (
        <Desk {...desk} mark={zone === 'pinned' ? <IconPin className="m-desk__pin" role="img" aria-hidden={false} aria-label="置顶" /> : null}
            li={{ ...listeners, ref: setNodeRef, className: 'm-desk--can', 'data-desk': id, 'data-lifted': isDragging || undefined, style: { transform: CSS.Translate.toString(transform), transition } } as DeskLi}
            more={<button type="button" className="m-desk__more" aria-label={`${desk.name}，更多`} aria-haspopup="menu" aria-expanded={props.open} onClick={(e) => props.onMore(e.currentTarget.getBoundingClientRect())}><IconMore /></button>} />
    )
}
type DeskLi = Parameters<typeof Desk>[0]['li']
