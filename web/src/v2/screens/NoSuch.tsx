import { Blank, Body, Button, P, Page, useGo } from '../kit'

/** An address that leads nowhere. It says so and gives the way on; it never sends the user somewhere without a word. */
export function NoSuchPage() {
    const go = useGo()
    return (
        <Page nav="home" title="没有这一页" detail>
            <Body><Blank title="没有这一页" text="网址可能写错了，或者这一页已经删掉了。"><Button kind="primary" onClick={() => go(P.home, true)}>去收件箱</Button></Blank></Body>
        </Page>
    )
}
