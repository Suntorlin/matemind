import { join } from 'node:path'
import { createPreview, previewHub, previewLogin, readVoiceKey, readVoiceTrial } from '../../hub/src/companion/preview'
import { BrainDesk, hubBrainPort } from '../../hub/src/companion/brain'

/**
 * 小哈语音页的私有服务：只有一个房间，Gemini Live 是小脑，Matemind 里的小哈员工会话是大脑。
 * No identity, API keys or hostnames are built into the site.
 */
function need(key: string) {
    const value = process.env[key]
    if (!value) throw Error('Missing preview setting: ' + key)
    return value
}

const port = Number(need('VOICE_PREVIEW_PORT'))
const hubPort = Number(need('VOICE_HUB_PORT'))
const credential = need('VOICE_HUB_SETTINGS')
const origin = need('VOICE_ORIGIN')
if ((!/^https:\/\/[a-z0-9.-]+$/.test(origin) && origin !== 'http://127.0.0.1:' + port) ||
    !Number.isSafeInteger(port) || !Number.isSafeInteger(hubPort) || port === hubPort) throw Error('Invalid preview ports or origin')
if (process.env.VOICE_GEMINI_TRIAL_FILE && process.env.VOICE_GEMINI_KEY_FILE) throw Error('Set either a trial file or a key file, not both')

const site = need('VOICE_SITE')
if (!await Bun.file(join(site, 'companion.html')).exists()) throw Error('Missing companion build')

const hub = previewHub(hubPort, async () => {
    const settings = await Bun.file(credential).json()
    if (typeof settings.cliApiToken !== 'string' || !settings.cliApiToken) throw Error('Sign in first')
    return settings.cliApiToken
})
const proxy = createPreview({
    origin, site,
    login: previewLogin(need('VOICE_ACCESS_ISSUER'), need('VOICE_ACCESS_AUDIENCE'), need('VOICE_OWNER')),
    // A paid, long-lived key (VOICE_GEMINI_KEY_FILE) or a free trial that ends within 24 hours.
    trial: await readVoiceKey(process.env.VOICE_GEMINI_KEY_FILE) ?? await readVoiceTrial(process.env.VOICE_GEMINI_TRIAL_FILE),
    brain: new BrainDesk(hubBrainPort(need('VOICE_BRAIN_EMPLOYEE'), hub))
})
Bun.serve({ hostname: '127.0.0.1', port, maxRequestBodySize: 64 * 1024, idleTimeout: 35, fetch: proxy })
console.log('Voice preview ready')
