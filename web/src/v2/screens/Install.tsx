import { useState } from 'react'
import { usePWAInstall } from '@/hooks/usePWAInstall'
import { Button, ControlRow, IconButton, IconX, Rows, Sheet } from '../kit'

/** 放到主屏幕: a line of the page. It lay over the page before, right on the box of 收件箱. */
export function InstallLine() {
    const { canInstall, canInstallIOS, promptInstall, dismissInstall } = usePWAInstall(), [how, setHow] = useState(false)
    if (!canInstall && !canInstallIOS) return null
    return (
        <>
            <Rows label="放到主屏幕"><ControlRow title="放到主屏幕" note="打开更快，像一个 App" onOpen={() => (canInstallIOS ? setHow(true) : void promptInstall())} end={<IconButton label="不用了" onClick={dismissInstall}><IconX /></IconButton>} /></Rows>
            {how ? (
                <Sheet title="放到主屏幕" onClose={() => setHow(false)} foot={<Button kind="primary" onClick={() => setHow(false)}>知道了</Button>}>
                    <ol className="m-doc"><li>点浏览器的「分享」按钮</li><li>往下找，点「添加到主屏幕」</li><li>点右上角的「添加」</li></ol>
                </Sheet>
            ) : null}
        </>
    )
}
