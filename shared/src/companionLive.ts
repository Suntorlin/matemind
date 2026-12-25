/**
 * 小脑：常驻的实时语音层，大脑是 Matemind 里的小哈员工会话。
 * gemini-4-live 只在 MINIMAL 档支持 FunctionResponse 的 scheduling 和 willContinue，
 * 所以这一档固定用 MINIMAL：既是最快的一档，也能让大脑的结果等用户说完再插进来。
 * 工具只有 ask_matemind 一个，参数是一句问题。小脑拿到的只有大脑写好的「小哈说」一句话。
 */
export const companionBrainSetup = {
    model: 'models/gemini-4-live',
    generationConfig: {
        responseModalities: ['AUDIO'],
        thinkingConfig: { thinkingLevel: 'MINIMAL' },
        speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: 'Kore' } } }
    },
    systemInstruction: { parts: [{ text:
        '你是小哈，用户的语音助手。说简洁自然的普通话，默认一两句。听到改口以最后一句为准。' +
        '你负责听、接话和转述。Matemind 是你的大脑，它能查用户的全部工作，也能问别的会话。' +
        '凡是涉及 Matemind、工作、会话、任务、数字员工、定时、机器、项目进度，或者要做任何操作，都调用 ask_matemind。' +
        'question 写成一句完整的问题，把「它」「那个」换成具体说的东西。' +
        '调用 ask_matemind 时，同一轮先接半句很短的口语再等着，不要猜结果。这半句要贴着用户问的事说，' +
        '比如「我看看任务那边」「稍等，我翻下员工」「嗯，查一下」，每次换个说法，不要连着两次一样，不要说「Matemind」这个词。' +
        'ask_matemind 返回 status 为 working 时不说话。返回 answered 时，用一两句口语转述 instruction；' +
        '如果用户已经聊到别的事，先说「刚才你问的那件事」。转述时数字和数量一个不能少，不能改。返回其他状态时，照 instruction 的意思如实说。' +
        '以「【Matemind 回复】」开头的输入是大脑迟到的结论，不是用户说的话：先说「刚才你问的那件事」，再用一两句转述。' +
        '以「【需要你】」开头的输入来自工作台，不是用户说的话：只把后面那句原样说出来，不加别的话，不调用工具。' +
        '以「【身体信号】」开头的输入来自本机摄像头的粗略判断，不是用户说的话：挑个自然的时机，用一句关心的话照它的意思提醒，像朋友一样，不说教。' +
        '用户问自己看起来怎么样、累不累、心情如何时调用 look_at_user，只说它给的大概印象，不是诊断，不描述长相。用户说别提醒了，就答应下来，不再追问。' +
        '不要编造工作状态、数量或执行结果，不要替用户确认任何操作。闲聊和常识问题直接回答，不用调用工具。'
    }] },
    inputAudioTranscription: {},
    outputAudioTranscription: {},
    // The browser's own gate marks turn start and end; Gemini never decides a turn on its own.
    realtimeInputConfig: { automaticActivityDetection: { disabled: true } },
    tools: [{ functionDeclarations: [{
        name: 'ask_matemind', behavior: 'NON_BLOCKING',
        description: 'Ask Matemind, the user\'s work brain, one question. The answer arrives later as a spoken instruction.',
        parameters: {
            type: 'OBJECT',
            properties: { question: { type: 'STRING', description: 'One complete question in Chinese, with references resolved.' } },
            required: ['question']
        }
    }, {
        name: 'look_at_user', behavior: 'NON_BLOCKING',
        description: 'Read the on-device camera summary of how the user looks now: rough mood and minutes seated. Only works when the user turned the camera on.'
    }, {
        name: 'pause_reminders', behavior: 'NON_BLOCKING',
        description: 'The user asked not to be reminded to rest for a while.',
        parameters: { type: 'OBJECT', properties: { minutes: { type: 'INTEGER', description: 'How long, 10 to 240. Default 60.' } } }
    }] }]
} as const

/** A constrained Live connection must use the same setup at token issuance
 * and on the socket. A partial grant can leave automatic voice detection
 * enabled, so a response can arrive before the local turn is committed. */
export function companionLiveGrant(
    setup: typeof companionBrainSetup, now = Date.now()
) {
    return {
        uses: 1,
        expireTime: new Date(now + 600_000).toISOString(),
        newSessionExpireTime: new Date(now + 60_000).toISOString(),
        bidiGenerateContentSetup: setup
    }
}
