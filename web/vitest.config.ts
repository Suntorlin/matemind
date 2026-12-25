import { defineConfig, mergeConfig } from 'vitest/config'
import viteConfig from './vite.config'

export default mergeConfig(
    viteConfig,
    defineConfig({
        test: {
            globals: false,
            environment: 'jsdom',
            include: ['src/**/*.test.{ts,tsx}', 'i18n/*.test.ts'],
            setupFiles: ['./src/test/setup.ts'],
            // Without this vitest reads every .css as empty, so the kit guard (kit/standards.test.ts) would check nothing.
            css: { include: [/v2\/kit/] },
        },
    })
)
