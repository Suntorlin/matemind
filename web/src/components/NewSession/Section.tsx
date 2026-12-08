import type { ReactNode } from 'react'

/** Section label (footnote, sentence case, on the card edge) over a block of the form: the same title the grouped lists use. */
export function Section(props: { title: ReactNode; children: ReactNode }) {
    return (
        <section className="flex flex-col gap-2">
            <h3 className="text-footnote text-[var(--social-fg-muted)]">{props.title}</h3>
            {props.children}
        </section>
    )
}
