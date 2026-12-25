import { describe, expect, test } from 'bun:test'
import { scrub, stepsOf } from './steps'

// Fake secrets, put together at run time so that the secret scan of the repo does not take them for real ones.
const fake = (...p: string[]) => p.join('')

let at = 0
const row = (type: string, ...content: object[]) => ({ created_at: ++at, content: JSON.stringify({ role: 'agent', content: { type: 'output', data: { type, message: { content } } } }) })
const use = (id: string, name: string, input: object) => ({ type: 'tool_use', id, name, input })

describe('stepsOf', () => {
    test('what it did, what it was about, and what runs now; no housekeeping, and no command in full', () => {
        const got = stepsOf([
            row('assistant', { type: 'thinking', thinking: '' }), row('assistant', { type: 'thinking', thinking: '' }),
            row('assistant', use('1', 'ToolSearch', { query: 'x' })), row('assistant', use('2', 'mcp__matemind__change_title', { title: 't' })),
            row('assistant', use('3', 'WebSearch', { query: 'MacBook  Neo review' })), row('user', { type: 'tool_result', tool_use_id: '3' }),
            row('assistant', { type: 'text', text: '先看两家评测。' }),
            row('assistant', use('4', 'WebFetch', { url: 'https://www.techradar.com/a/b?token=1' })),
            row('assistant', use('5', 'Bash', { command: 'curl -H "Authorization: Bearer sk-secret" https://x', description: '查一下接口' })),
            row('assistant', use('6', 'Bash', { command: '/usr/bin/env TOKEN=abc run' })),
            row('assistant', use('7', 'Read', { file_path: '/Users/me/private/plan.md' })),
            { created_at: ++at, content: 'not json' },
        ])
        expect(got.map((s) => [s.tool, s.about, s.done])).toEqual([
            ['think', null, true], ['WebSearch', 'MacBook Neo review', true], ['say', '先看两家评测。', true], ['WebFetch', 'techradar.com', false],
            ['Bash', '查一下接口', false], ['Bash', 'run', false], ['Read', 'plan.md', false],
        ])
        expect(JSON.stringify(got)).not.toMatch(/secret|abc|token|private/)
    })

    test('no secret comes out: a token in a command, a key in a query string, an Authorization header, the content of .env', () => {
        const got = stepsOf([
            row('assistant', use('a', 'Bash', { command: 'GITHUB_TOKEN=ghp_abcdefghijklmnop gh pr list' })),
            row('assistant', use('b', 'Bash', { command: `sudo -E env API_${'KEY'}=${fake('sk-', 'live-123456789')} /opt/bin/deploy --tok${'en'}=zz9` })),
            row('assistant', use('c', 'Bash', { command: `curl -H "Author${'ization'}: Bea${'rer'} ${fake('sk-ant-', 'oat01-XYZXYZXYZ')}" https://api.x.com`, description: 'curl with Authorization: Bearer sk-ant-oat01-XYZXYZXYZ' })),
            row('assistant', use('d', 'WebFetch', { url: 'https://api.example.com/v1/token/eyJhbGciOiJIUzI1NiJ9.abcdefghij.klmnopqrst?key=AIzaSyQQQQ&access_token=TTT' })),
            row('assistant', use('e', 'Read', { file_path: '/repo/web/.env.local' })),
            row('assistant', use('f', 'Write', { file_path: '/repo/.env', content: 'OPENAI_API_KEY=sk-proj-ENVENVENV\nDB_PASSWORD=hunter2' })),
            row('assistant', use('g', 'Grep', { pattern: 'password=hunter2' })),
            row('assistant', use('h', 'mcp__x__tool', { text: 'use token: tkn_SECRETSECRET and https://h.io/p?secret=1' })),
            row('assistant', { type: 'text', text: '令牌是 sk-ant-oat01-ABCDEFGHIJKL，Authorization: Basic dXNlcjpwYXNz，看 https://a.com/x?key=K1' }),
            row('user', { type: 'tool_result', tool_use_id: 'a', is_error: true, content: 'error: bad credentials ghp_abcdefghijklmnop' }),
        ])
        expect(got.map((s) => s.about)).toEqual(['gh', 'deploy', 'curl with …', 'api.example.com', '.env.local', '.env', '…', 'use … and h.io', '令牌是 …，…，看 a.com'])
        expect(JSON.stringify(got)).not.toMatch(/ghp_|sk-|XYZ|eyJ|AIza|TTT|ENV|hunter|tkn_|SECRET|dXNl|K1|zz9|bad credentials/)
    })

    test('scrub keeps plain words', () => {
        expect(scrub('MacBook Neo review 2026')).toBe('MacBook Neo review 2026')
        expect(scrub('查一下 v2 接口')).toBe('查一下 v2 接口')
    })
})
