import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import { VitePWA } from 'vite-plugin-pwa'
import { resolve } from 'node:path'
import { createRequire } from 'node:module'
import { faceAssets } from './vite.face'
import { pagesInEnglish } from './i18n/plugin'

const require = createRequire(import.meta.url)
const base = process.env.VITE_BASE_URL || '/'
const hubTarget = process.env.VITE_HUB_PROXY || 'http://127.0.0.1:3006'

export default defineConfig({
    define: {
        __APP_VERSION__: JSON.stringify(require('../cli/package.json').version),
    },
    server: {
        host: true,
        proxy: {
            '/api': {
                target: hubTarget,
                changeOrigin: true
            },
            '/socket.io': {
                target: hubTarget,
                ws: true
            },
            // Report share pages: the app shows them in frames (turn pages, the gallery reader).
            '/share': {
                target: hubTarget,
                changeOrigin: true
            }
        }
    },
    plugins: [
        // 「看着我」 in the brain room: the on-device face runtime and model, served from /assets/face.
        faceAssets(resolve(__dirname, 'dist')),
        pagesInEnglish(resolve(__dirname, 'src')),
        react(),
        VitePWA({
            // main.tsx registers sw.js itself, so that a reload can wait for the user (lib/app-update.ts).
            registerType: 'prompt',
            injectRegister: null,
            includeAssets: ['favicon.ico', 'apple-touch-icon-180x180.png', 'mask-icon.svg'],
            strategies: 'injectManifest',
            srcDir: 'src',
            filename: 'sw.ts',
            manifest: {
                id: base,
                name: 'Matemind',
                short_name: 'Matemind',
                description: '把事情交代给你的 AI 员工，看结果，做决定',
                lang: 'zh-CN',
                categories: ['productivity', 'business'],
                shortcuts: [
                    { name: '交代一件事', short_name: '交代', url: base, icons: [{ src: 'pwa-192x192.png?v=3', sizes: '192x192', type: 'image/png' }] }
                ],
                theme_color: '#ffffff',
                background_color: '#ffffff',
                display: 'standalone',
                scope: base,
                start_url: base,
                icons: [
                    {
                        src: 'pwa-64x64.png?v=3',
                        sizes: '64x64',
                        type: 'image/png'
                    },
                    {
                        src: 'pwa-192x192.png?v=3',
                        sizes: '192x192',
                        type: 'image/png'
                    },
                    {
                        src: 'pwa-512x512.png?v=3',
                        sizes: '512x512',
                        type: 'image/png'
                    },
                    {
                        src: 'maskable-icon-512x512.png?v=3',
                        sizes: '512x512',
                        type: 'image/png',
                        purpose: 'maskable'
                    }
                ]
            },
            injectManifest: {
                // Only precache the tiny App Shell so SW install/update never saturates bandwidth
                // with 80+ syntax-highlighter / diagram chunks. Lazy chunks are cached on first use
                // via the CacheFirst /assets/ route in sw.ts.
                globPatterns: [
                    'index.html',
                    'manifest.webmanifest',
                    'favicon.ico',
                    'icon.svg',
                    'assets/index-*.{js,css}',
                    'assets/main-*.{js,css}'
                ]
            },
            devOptions: {
                enabled: true,
                type: 'module'
            }
        })
    ],
    base,
    resolve: {
        alias: {
            '@': resolve(__dirname, 'src')
        }
    },
    build: {
        outDir: 'dist',
        emptyOutDir: true
    }
})
