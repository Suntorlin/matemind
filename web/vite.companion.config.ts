import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import { resolve } from 'node:path'
import { faceAssets } from './vite.face'

const out = resolve(__dirname, 'dist/voice')

// An isolated voice entry: no service worker, general login, terminal or background sync.
export default defineConfig({
    plugins: [react(), faceAssets(out)],
    resolve: { alias: { '@': resolve(__dirname, 'src') } },
    define: { __APP_VERSION__: JSON.stringify('voice') },
    build: {
        outDir: out,
        assetsInlineLimit: 0,
        rollupOptions: { input: resolve(__dirname, 'companion.html') }
    }
})
