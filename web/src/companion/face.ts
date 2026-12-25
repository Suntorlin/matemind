import type { FaceLandmarker } from '@mediapipe/tasks-vision'
import { WellbeingTracker, type FaceSample, type Wellbeing } from './wellbeing'

/**
 * 「看着我」：前置摄像头 + 本机人脸模型（MediaPipe Face Landmarker，WASM）。
 * 每秒看 5 帧，只取 52 个表情系数里的几项和脸的位置。画面不上传、不保存、不显示给别人；
 * 关掉开关或挂断就释放摄像头。模型和运行库都从本站加载，不连第三方。
 */
export type FaceWatch = {
    /** Latest coarse state, or undefined before the first face. */
    state: () => Wellbeing | undefined
    tracker: WellbeingTracker
    /** The live camera stream, for an on-screen preview the user can see. */
    stream: MediaStream
    stop: () => void
}

const BASE = '/assets/face'
const EVERY_MS = 200

type Blend = { categoryName: string; score: number }

/** Turn one model result into the few numbers the tracker uses. Exported for tests. */
export function sample(at: number, faces: { x: number; y: number }[][] | undefined, blend: Blend[] | undefined): FaceSample {
    const points = faces?.[0]
    if (!points?.length || !blend) return { at, present: false, x: 0, y: 0, smile: 0, frown: 0, eyesClosed: 0, jawOpen: 0 }
    const score = (name: string) => blend.find(b => b.categoryName === name)?.score ?? 0
    const pair = (name: string) => (score(name + 'Left') + score(name + 'Right')) / 2
    let sx = 0, sy = 0
    for (const p of points) { sx += p.x; sy += p.y }
    const cx = sx / points.length, cy = sy / points.length
    return {
        at, present: true,
        // The front camera is mirrored: the user's left is the image's right.
        x: Math.max(-1, Math.min(1, (0.5 - cx) * 2)),
        y: Math.max(-1, Math.min(1, (cy - 0.5) * 2)),
        smile: pair('mouthSmile'),
        frown: Math.max(pair('browDown'), pair('mouthFrown')),
        eyesClosed: Math.min(score('eyeBlinkLeft'), score('eyeBlinkRight')),
        jawOpen: score('jawOpen')
    }
}

export async function watchFace(onChange: (w: Wellbeing) => void, signal: AbortSignal): Promise<FaceWatch> {
    const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: 'user', width: { ideal: 320 }, height: { ideal: 240 }, frameRate: { ideal: 15 } }, audio: false
    })
    let landmarker: FaceLandmarker | undefined
    let timer: ReturnType<typeof setInterval> | undefined
    let latest: Wellbeing | undefined
    const tracker = new WellbeingTracker()
    const video = document.createElement('video')
    const stop = () => {
        clearInterval(timer)
        timer = undefined
        stream.getTracks().forEach(track => track.stop())
        video.srcObject = null
        landmarker?.close()
        landmarker = undefined
    }
    signal.addEventListener('abort', stop, { once: true })
    try {
        video.muted = true
        video.playsInline = true
        video.srcObject = stream
        await video.play()
        const { FaceLandmarker, FilesetResolver } = await import('@mediapipe/tasks-vision')
        signal.throwIfAborted()
        const fileset = await FilesetResolver.forVisionTasks(BASE)
        landmarker = await FaceLandmarker.createFromOptions(fileset, {
            baseOptions: { modelAssetPath: BASE + '/face_landmarker.task', delegate: 'GPU' },
            runningMode: 'VIDEO', numFaces: 1, outputFaceBlendshapes: true
        })
        signal.throwIfAborted()
    } catch (error) {
        stop()
        throw error
    }
    let lastVideo = -1
    timer = setInterval(() => {
        if (!landmarker || video.readyState < 2 || video.currentTime === lastVideo) return
        lastVideo = video.currentTime
        const now = performance.now()
        try {
            const result = landmarker.detectForVideo(video, now)
            latest = tracker.push(sample(Date.now(), result.faceLandmarks, result.faceBlendshapes?.[0]?.categories))
            onChange(latest)
        } catch { /* A dropped frame is not a reason to stop watching. */ }
    }, EVERY_MS)
    return { state: () => latest, tracker, stream, stop }
}
