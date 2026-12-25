import { describe, expect, it } from 'vitest'
import { agentsHere, codexLogin } from './agentsHere'

const CHATGPT = JSON.stringify({ auth_mode: 'chatgpt', OPENAI_API_KEY: null, tokens: { id_token: 'x' } })
const APIKEY = JSON.stringify({ auth_mode: 'apikey', OPENAI_API_KEY: 'k' })
const on = (paths: string[], env: NodeJS.ProcessEnv = {}, auth: string | null = CHATGPT) =>
    agentsHere({ PATH: '/bin:/opt/bin', ...env }, '/home/me', (p) => paths.includes(p), (p) => (p.endsWith('auth.json') ? auth : null))
describe('agentsHere', () => {
    it('needs the program and a login', () => {
        expect(on([])).toEqual(['claude'])
        expect(on(['/opt/bin/codex'])).toEqual(['claude'])
        expect(on(['/opt/bin/codex', '/home/me/.codex/auth.json'])).toEqual(['claude', 'codex'])
        expect(on(['/bin/agy', '/home/me/.gemini/antigravity-cli'])).toEqual(['claude', 'gemini'])
        expect(on(['/bin/gemini', '/home/me/.gemini/oauth_creds.json'])).toEqual(['claude', 'gemini'])
        expect(on(['/home/me/.gemini/oauth_creds.json', '/home/me/.codex/auth.json'])).toEqual(['claude'])
    })
    it('a login paid by use is not told as the agent', () => {
        // Codex signed in with an API key.
        expect(on(['/opt/bin/codex', '/home/me/.codex/auth.json'], {}, APIKEY)).toEqual(['claude', 'codex:paid'])
        expect(on(['/opt/bin/codex', '/home/me/.codex/auth.json'], {}, JSON.stringify({ OPENAI_API_KEY: 'k' }))).toEqual(['claude', 'codex:paid'])
        expect(on(['/opt/bin/codex', '/home/me/.codex/auth.json'], {}, 'not json')).toEqual(['claude'])
        // Gemini with a key in the environment and no OAuth login; with both, the key may win, so it is paid too.
        expect(on(['/bin/gemini'], { GEMINI_API_KEY: 'k' })).toEqual(['claude', 'gemini:paid'])
        expect(on(['/bin/gemini', '/home/me/.gemini/oauth_creds.json'], { GOOGLE_API_KEY: 'k' })).toEqual(['claude', 'gemini:paid'])
        // agy keeps its own login; a key in the environment does not matter to it.
        expect(on(['/bin/agy', '/home/me/.gemini/antigravity-cli'], { GEMINI_API_KEY: 'k' })).toEqual(['claude', 'gemini'])
    })
    it('only the Gemini program that will run counts (gemini installed, not signed in; agy signed in)', () => {
        // agy on the PATH runs, whatever gemini has.
        expect(on(['/bin/agy', '/bin/gemini', '/home/me/.gemini/antigravity-cli'])).toEqual(['claude', 'gemini'])
        expect(on(['/bin/agy', '/bin/gemini', '/home/me/.gemini/oauth_creds.json'])).toEqual(['claude'])
        // gemini alone: installed and not signed in = not told.
        expect(on(['/bin/gemini'])).toEqual(['claude'])
        // MATEMIND_GEMINI_CLI=gemini: the start takes gemini, so its login counts.
        expect(on(['/bin/agy', '/bin/gemini', '/home/me/.gemini/antigravity-cli'], { MATEMIND_GEMINI_CLI: 'gemini' })).toEqual(['claude'])
        expect(on(['/bin/agy', '/bin/gemini', '/home/me/.gemini/oauth_creds.json'], { MATEMIND_GEMINI_CLI: 'gemini' })).toEqual(['claude', 'gemini'])
    })
    it('codexLogin', () => {
        expect([codexLogin(CHATGPT), codexLogin(APIKEY), codexLogin(null), codexLogin('{}')]).toEqual(['subscription', 'paid', null, null])
    })
})
