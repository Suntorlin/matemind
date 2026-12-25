import { defineConfig } from 'vitest/config'
import { resolve } from 'node:path'

import dotenv from 'dotenv'

const testEnv = dotenv.config({
    path: '.env.integration-test'
}).parsed

/**
 * A Matemind employee session (main, clone, task, scheduled run) carries its identity in MATEMIND_EMPLOYEE_* variables.
 * When such a session runs the tests, they leak in and every prompt test sees an employee block. They are removed before the
 * workers start; tests that need an employee set these variables themselves.
 */
for (const name of Object.keys(process.env)) {
    if (name.startsWith('MATEMIND_EMPLOYEE_')) delete process.env[name]
}

export default defineConfig({
    test: {
        globals: false,
        environment: 'node',
        include: ['src/**/*.test.ts'],
        coverage: {
            provider: 'v8',
            reporter: ['text', 'json', 'html'],
            exclude: [
                'node_modules/**',
                'dist/**',
                '**/*.d.ts',
                '**/*.config.*',
                '**/mockData/**',
            ],
        },
        env: {
            ...process.env,
            ...testEnv,
        }
    },
    resolve: {
        alias: {
            '@': resolve('./src'),
        },
    },
})
