import { defineConfig, type Plugin } from 'vite'
import react from '@vitejs/plugin-react'
import { VitePWA } from 'vite-plugin-pwa'
import { resolve } from 'node:path'
import { createRequire } from 'node:module'
import { faceAssets } from './vite.face'
import { pagesInEnglish } from './i18n/plugin'
import { PAGE_FILES } from './src/v2/pageFiles'

const require = createRequire(import.meta.url)
const base = process.env.VITE_BASE_URL || '/'
const hubTarget = process.env.VITE_HUB_PROXY || 'http://127.0.0.1:3006'

/** Parts of a page with a big library in them: they come when they are used, and are kept from then on. */
const HEAVY = /^(?:Diff|Terminal|Code|Tools|mock)$/

/**
 * The page of the address, asked for together with the app (the app itself: i18n/plugin.ts). Without it the browser finds
 * the file of the page only when the app runs, one round trip later.
 */
const pageInHead = (): Plugin => ({
    name: 'page-in-head',
    transformIndexHtml: {
        order: 'post',
        handler(_html, { bundle }) {
            const files = Object.values(bundle ?? {}).flatMap((c) => (c.type === 'chunk' ? [c] : [])), has = (end: string) => files.find((c) => c.moduleIds.some((id) => id.endsWith(end)))
            const app = has('/src/main.tsx')
            if (!app) return
            const withParts = (name: string, seen = new Set<string>()): Set<string> => { if (!seen.has(name)) { seen.add(name); files.find((c) => c.fileName === name)?.imports.forEach((i) => withParts(i, seen)) } return seen }
            const first = withParts(app.fileName)
            const pages = PAGE_FILES.flatMap(([at, file]) => { const c = has(`/screens/${file}.tsx`); return c ? [[at, [...withParts(c.fileName)].filter((f) => !first.has(f))]] : [] })
            return [{ tag: 'script', injectTo: 'head', children: `(function(){var p=${JSON.stringify(pages)};for(var i=0;i<p.length;i++)if(new RegExp(p[i][0]).test(location.pathname)){p[i][1].forEach(function(f){var l=document.createElement('link');l.rel='modulepreload';l.crossOrigin='';l.href=${JSON.stringify(base)}+f;document.head.appendChild(l)});break}})()` }]
        },
    },
})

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
        pageInHead(),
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
                    'assets/index-*.js',
                    'assets/main-*.js',
                    'assets/*.css',
                    'assets/app-*.js',
                    // The demo does not start without these. A release takes the old ones off the server.
                    ...(process.env.VITE_DEMO === '1' ? ['assets/{install,mock,en,enHub,enDemo}-*.js'] : [])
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
        emptyOutDir: true,
        rollupOptions: {
            // A page takes from the kit what it uses, not the whole kit: none of these files does anything by being loaded.
            treeshake: { moduleSideEffects: (id) => id.endsWith('.css') || !/\/web\/src\/v2\/(?:kit|screens|api)\//.test(id) },
            output: {
                // The libraries every page runs on change seldom: their file stays in the browser when a new version of the app comes.
                manualChunks: (id) => (/\/node_modules\/(?:\.bun\/[^/]+\/node_modules\/)?(?:react|react-dom|scheduler|@tanstack\/(?:react-|query-|router-)?(?:query|core|router|store|history)|zod)\//.test(id) ? 'app-vendor' : undefined),
                // app-: the files of the app and its pages. The service worker keeps them all, so every page opens without a network.
                chunkFileNames: (c) => (c.moduleIds.some((id) => id.endsWith('/web/src/main.tsx')) ? 'assets/main-[hash].js' : c.name.startsWith('app-') || !c.moduleIds.some((id) => id.includes('/web/src/v2/')) || HEAVY.test(c.name) ? 'assets/[name]-[hash].js' : 'assets/app-[name]-[hash].js')
            }
        }
    }
})
