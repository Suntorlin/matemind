/**
 * 从本机摄像头的人脸系数推断「现在的状态」，并决定什么时候提醒休息。
 *
 * 输入是每帧的几个数（0–1）：有没有人脸、脸在画面里的位置、笑、皱眉、闭眼、张嘴。
 * 输出只有粗粒度的标签和数字：心情、连续坐了多久、闭眼比例、哈欠次数。
 * 画面本身不进这个模块，也不出浏览器。这些都是推测，不是诊断。
 */

export type FaceSample = {
    at: number
    present: boolean
    /** Face centre in the camera frame, -1 (user's left) … 1 (user's right), mirrored like a selfie. */
    x: number
    /** -1 (top) … 1 (bottom). */
    y: number
    smile: number
    frown: number
    /** Both eyes closed. */
    eyesClosed: number
    jawOpen: number
}

export type Mood = 'happy' | 'calm' | 'tense' | 'tired' | 'away'

export type Wellbeing = {
    mood: Mood
    present: boolean
    /** Minutes in front of the screen without a break of 3 minutes or more. */
    seatedMinutes: number
    /** Share of the last minute with both eyes closed. Normal blinking is about 0.03–0.08. */
    perclos: number
    blinksPerMinute: number
    /** Yawns in the last 10 minutes. */
    yawns: number
    gaze: { x: number; y: number }
}

export const WELLBEING_LIMITS = {
    /** A break this long starts a new sitting. */
    breakMs: 3 * 60_000,
    /** Away this long shows as away. */
    awayMs: 10_000,
    seatedRemindMinutes: 50,
    /** Fatigue reminders need at least this much sitting, so a bad first minute does not trigger them. */
    tiredRemindMinutes: 15,
    nightRemindMinutes: 20,
    /** Never remind more often than this. */
    gapMs: 20 * 60_000,
    perclosTired: 0.15,
    yawnsTired: 2,
    /** A mood must hold this long before it shows. */
    holdMs: 5_000
}

type Limits = typeof WELLBEING_LIMITS
const CLOSED = 0.6
const YAWN = 0.55
const YAWN_MS = 1_500

export class WellbeingTracker {
    private samples: FaceSample[] = []
    private sittingSince?: number
    private lastSeen?: number
    private closedSince?: number
    private blinks: number[] = []
    private yawnSince?: number
    private yawnCounted = false
    private yawnTimes: number[] = []
    private shown: Mood = 'calm'
    private candidate?: { mood: Mood; since: number }
    private lastReminder?: number
    private gaze = { x: 0, y: 0 }

    constructor(private readonly limits: Limits = WELLBEING_LIMITS) {}

    push(sample: FaceSample): Wellbeing {
        const t = sample.at
        this.samples.push(sample)
        while (this.samples.length && this.samples[0].at < t - 60_000) this.samples.shift()
        if (sample.present) {
            if (this.lastSeen === undefined || t - this.lastSeen >= this.limits.breakMs) this.sittingSince = t
            this.lastSeen = t
            // Smooth the gaze so the avatar's eyes do not jitter.
            this.gaze = { x: this.gaze.x * 0.7 + sample.x * 0.3, y: this.gaze.y * 0.7 + sample.y * 0.3 }
            this.track(sample)
        }
        this.blinks = this.blinks.filter(at => at > t - 60_000)
        this.yawnTimes = this.yawnTimes.filter(at => at > t - 10 * 60_000)
        this.settle(this.classify(t), t)
        return this.state(t)
    }

    private track(sample: FaceSample) {
        const t = sample.at
        if (sample.eyesClosed >= CLOSED) this.closedSince ??= t
        else if (this.closedSince !== undefined) {
            // A short closure is a blink; a long one counts only toward PERCLOS.
            if (t - this.closedSince < 400) this.blinks.push(t)
            this.closedSince = undefined
        }
        if (sample.jawOpen >= YAWN) {
            this.yawnSince ??= t
            if (!this.yawnCounted && t - this.yawnSince >= YAWN_MS) {
                this.yawnTimes.push(t)
                this.yawnCounted = true
            }
        } else {
            this.yawnSince = undefined
            this.yawnCounted = false
        }
    }

    private ratio(test: (s: FaceSample) => boolean, since: number) {
        const recent = this.samples.filter(s => s.present && s.at >= since)
        return recent.length < 5 ? 0 : recent.filter(test).length / recent.length
    }

    private perclos(t: number) { return this.ratio(s => s.eyesClosed >= CLOSED, t - 60_000) }

    private classify(t: number): Mood {
        if (this.lastSeen === undefined || t - this.lastSeen >= this.limits.awayMs) return 'away'
        if (this.perclos(t) >= this.limits.perclosTired || this.yawnTimes.length >= this.limits.yawnsTired) return 'tired'
        if (this.ratio(s => s.smile >= 0.5, t - 30_000) >= 0.3) return 'happy'
        if (this.ratio(s => s.frown >= 0.4, t - 30_000) >= 0.35) return 'tense'
        return 'calm'
    }

    private settle(mood: Mood, t: number) {
        if (mood === this.shown) { this.candidate = undefined; return }
        if (this.candidate?.mood !== mood) this.candidate = { mood, since: t }
        else if (t - this.candidate.since >= this.limits.holdMs) {
            this.shown = mood
            this.candidate = undefined
        }
    }

    private seated(t: number) {
        if (this.sittingSince === undefined || this.lastSeen === undefined || t - this.lastSeen >= this.limits.breakMs) return 0
        return Math.floor((this.lastSeen - this.sittingSince) / 60_000)
    }

    state(t: number): Wellbeing {
        return {
            mood: this.shown,
            present: this.lastSeen !== undefined && t - this.lastSeen < this.limits.awayMs,
            seatedMinutes: this.seated(t),
            perclos: Math.round(this.perclos(t) * 100) / 100,
            blinksPerMinute: this.blinks.length,
            yawns: this.yawnTimes.length,
            gaze: { ...this.gaze }
        }
    }

    /**
     * A line for the cerebellum to turn into one gentle sentence, or nothing.
     * `hour` is the local hour, passed in so tests do not depend on the clock.
     */
    reminder(t: number, hour: number): string | undefined {
        if (this.lastReminder !== undefined && t - this.lastReminder < this.limits.gapMs) return
        const s = this.state(t)
        if (!s.present) return
        const evidence: string[] = []
        if (s.perclos >= this.limits.perclosTired) evidence.push('最近一分钟闭眼时间偏多')
        if (s.yawns >= this.limits.yawnsTired) evidence.push(`十分钟里打了 ${s.yawns} 个哈欠`)
        let line: string | undefined
        if (evidence.length && s.seatedMinutes >= this.limits.tiredRemindMinutes) {
            line = `已连续坐了 ${s.seatedMinutes} 分钟，${evidence.join('、')}，看起来有点累。用一句关心的话建议用户起来活动一下或闭眼休息几分钟。`
        } else if ((hour >= 23 || hour < 5) && s.seatedMinutes >= this.limits.nightRemindMinutes) {
            line = `现在是深夜，用户已连续坐了 ${s.seatedMinutes} 分钟。用一句温和的话提醒早点休息。`
        } else if (s.seatedMinutes >= this.limits.seatedRemindMinutes) {
            line = `用户已连续坐了 ${s.seatedMinutes} 分钟。用一句轻松的话提醒站起来走走、喝口水、看看远处。`
        }
        if (!line) return
        this.lastReminder = t
        return '【身体信号】' + line
    }

    /** The user asked to stop reminders for a while. */
    snooze(t: number, ms: number) { this.lastReminder = t + ms - this.limits.gapMs }
}

/** The face the avatar should make for the user's mood: mirror a smile, show concern for fatigue. */
export function empathy(mood: Mood | undefined): 'happy' | 'concerned' | 'neutral' {
    if (mood === 'happy') return 'happy'
    if (mood === 'tired' || mood === 'tense') return 'concerned'
    return 'neutral'
}

/** One line for the cerebellum when the user asks how they look. Never more detail than this. */
export function describe(w: Wellbeing | undefined): Record<string, string | number> {
    if (!w) return { status: 'camera_off', instruction: '摄像头没开。告诉用户打开「看着我」以后你才能看到状态。' }
    const mood = { happy: '看起来心情不错', calm: '看起来挺平静', tense: '看起来有点紧绷', tired: '看起来有点累', away: '现在不在镜头前' }[w.mood]
    // Under five minutes only means the camera just started looking, not that the user just moved.
    const sitting = w.seatedMinutes >= 5 ? `已连续坐了 ${w.seatedMinutes} 分钟` : '刚开始看，还不知道坐了多久'
    return {
        status: 'ok', mood, seatedMinutes: w.seatedMinutes, yawnsIn10Minutes: w.yawns,
        instruction: `${mood}，${sitting}。只说这个大概印象，不要说成诊断，不描述长相，不推测看不到的事。`
    }
}
