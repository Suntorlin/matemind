import type { Plugin } from 'vite'
import { createHash } from 'node:crypto'
import { copyFile, mkdir, readFile, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

/**
 * 「看着我」 runs MediaPipe on the device. Both the main app and the voice preview copy the runtime
 * and the model into <out>/assets/face, so the page loads them from its own site.
 */
// The on-device face model for 「看着我」. Pinned by hash; the file stays out of the repository.
const FACE_MODEL = {
    url: 'https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task',
    sha256: '64184e229b263107bc2b804c6625db1341ff2bb731874b0bcc2fe6544e0bc9ff'
}

async function faceModel(): Promise<Buffer> {
    const cached = process.env.COMPANION_FACE_MODEL ?? join(homedir(), '.cache/matemind-companion/face_landmarker.task')
    let data = await readFile(cached).catch(() => undefined)
    if (!data) {
        const response = await fetch(FACE_MODEL.url)
        if (!response.ok) throw Error('Face model download failed: ' + response.status)
        data = Buffer.from(await response.arrayBuffer())
        await mkdir(join(cached, '..'), { recursive: true })
        await writeFile(cached, data)
    }
    if (createHash('sha256').update(data).digest('hex') !== FACE_MODEL.sha256) throw Error('Face model hash mismatch: ' + cached)
    return data
}

/** Serve the MediaPipe runtime and model from this site: no third-party request at run time. */
export function faceAssets(out: string): Plugin {
    return {
        name: 'companion-face-assets',
        apply: 'build',
        async closeBundle() {
            const dir = join(out, 'assets/face')
            await mkdir(dir, { recursive: true })
            const wasm = resolve(dirname(fileURLToPath(import.meta.url)), 'node_modules/@mediapipe/tasks-vision/wasm')
            for (const file of ['vision_wasm_internal.js', 'vision_wasm_internal.wasm']) await copyFile(join(wasm, file), join(dir, file))
            await writeFile(join(dir, 'face_landmarker.task'), await faceModel())
        }
    }
}

