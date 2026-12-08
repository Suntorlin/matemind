import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import { VitePWA } from 'vite-plugin-pwa'
import { resolve } from 'node:path'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const base = process.env.VITE_BASE_URL || '/'
const hubTarget = process.env.VITE_HUB_PROXY || 'http://127.0.0.1:3006'

function getVendorChunkName(id: string): string | undefined {
    if (!id.includes('/node_modules/')) {
        return undefined
    }

    if (id.includes('/node_modules/@xterm/')) {
        return 'vendor-terminal'
    }

    if (id.includes('/node_modules/@elevenlabs/react/')) {
        return 'vendor-voice'
    }

    if (
        id.includes('/node_modules/@assistant-ui/')
        || id.includes('/node_modules/remark-gfm/')
        || id.includes('/node_modules/hast-util-to-jsx-runtime/')
    ) {
        return 'vendor-assistant'
    }

    return undefined
}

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
        react(),
        VitePWA({
            registerType: 'autoUpdate',
            includeAssets: ['favicon.ico', 'apple-touch-icon-180x180.png', 'mask-icon.svg'],
            strategies: 'injectManifest',
            srcDir: 'src',
            filename: 'sw.ts',
            manifest: {
                id: base,
                name: 'Matemind',
                short_name: 'Matemind',
                description: 'The first mate for your AI coding agents.',
                categories: ['developer tools', 'productivity'],
                shortcuts: [
                    { name: 'New chat', short_name: 'New', url: `${base}sessions/new`, icons: [{ src: 'pwa-192x192.png?v=3', sizes: '192x192', type: 'image/png' }] }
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
                    'assets/vendor-virtuoso-*.js'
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
            output: {
                manualChunks(id) {
                    const upstreamChunk = getVendorChunkName(id)
                    if (upstreamChunk) return upstreamChunk
                    if (id.includes('/node_modules/react-virtuoso/')) return 'vendor-virtuoso'
                    if (id.includes('/node_modules/@dnd-kit/')) return 'vendor-dnd'
                    return undefined
                }
            }
        }
    }
})
