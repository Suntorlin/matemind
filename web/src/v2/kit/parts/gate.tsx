import type { ReactNode } from 'react'

/** The page before the pages: login, and a server that does not answer. The mark, one line, one thing to do. */
export function Gate(props: { title: string; picture?: ReactNode; children: ReactNode }) {
    return (
        <div className="m-app m-gate">
            <main className="m-gate__in">
                {props.picture ?? <img className="m-gate__mark" src="/icon.svg?v=3" alt="" width={56} height={56} />}
                <h1 className="m-title">{props.title}</h1>
                {props.children}
            </main>
        </div>
    )
}
