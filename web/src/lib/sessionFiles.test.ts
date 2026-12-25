import { describe, expect, it } from 'vitest'
import { diffLanguageOf, folderOf, imageMimeOf, isBinary, isOutsideFolder, languageOf, plainReason } from './sessionFiles'
import { withHeld } from './terminalKeys'

describe('files of a session', () => {
    it('knows a file by its name', () => {
        expect([languageOf('src/a.ts'), languageOf('Makefile'), diffLanguageOf('run.sh'), imageMimeOf('x/Y.PNG'), folderOf('a/b/c.ts')]).toEqual(['typescript', undefined, 'bash', 'image/png', 'a/b'])
    })
    it('text or not', () => {
        expect([isBinary('你好\n\tok'), isBinary('a\0b'), isBinary('\x01\x02\x03abc'), isBinary('')]).toEqual([false, true, true, false])
    })
    it('Git is asked only about what is in the folder', () => {
        expect(['src/a.ts', '../a', '/etc/hosts', 'C:\\a', 'a/../../b'].map(isOutsideFolder)).toEqual([false, true, true, true, true])
    })
    it('nothing the machine says reaches the page as it is', () => {
        for (const m of ['RPC handler not registered: s1:bash', 'RPC socket disconnected: x', 'CLI is not connected for this session.', 'Session is inactive or unavailable.']) expect(plainReason(m)).toEqual({ off: true })
        for (const m of ['fatal: not a git repository', 'ENOENT: no such file', 'Command timed out', 'File larger than 5 bytes', 'Something odd', 'Too many terminals open (max 4).', 'Invalid token']) expect((plainReason(m) as { text: string }).text).not.toMatch(/[a-z]{4,}/)
    })
})

describe('keys that are held', () => {
    it('Ctrl and c is 0x03, Alt puts an Esc in front, a word stays a word', () => {
        expect([withHeld('c', 'ctrl'), withHeld('b', 'alt'), withHeld('ls', 'ctrl'), withHeld('c', null)]).toEqual(['\x03', '\x1bb', 'ls', 'c'])
    })
})
