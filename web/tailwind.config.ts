import type { Config } from 'tailwindcss'

export default {
    content: ['./index.html', './src/**/*.{ts,tsx}'],
    theme: {
        extend: {
            maxWidth: {
                content: '720px'
            },
            // The type scale (Spaces v1.2.1 sizes and roles). rem, so every size follows the font-size setting
            // (html font-size); every line height is a multiple of 4 px at 100%. See DESIGN.md 2.4.
            fontSize: {
                micro: ['0.6875rem', { lineHeight: '0.75rem' }],     // 11 / 12  smallest text (count badges)
                caption: ['0.75rem', { lineHeight: '1rem' }],        // 12 / 16
                footnote: ['0.8125rem', { lineHeight: '1rem' }],     // 13 / 16
                body: ['0.9375rem', { lineHeight: '1.25rem' }],      // 15 / 20  (Spaces body-sm; dense desktop lists)
                headline: ['1rem', { lineHeight: '1.5rem' }],        // 16 / 24
                appbar: ['1.0625rem', { lineHeight: '1.5rem' }],     // 17 / 24  (Spaces headline: the title in a pane / app bar)
                title: ['1.25rem', { lineHeight: '1.5rem' }],        // 20 / 24  (Spaces title-3)
                display: ['2.125rem', { lineHeight: '2.5rem' }]      // 34 / 40
            },
            // Spaces caps weight at 500: titles 400, names and actions 500. `font-semibold` / `font-bold`
            // are kept as names for "emphasis" and render 500.
            fontWeight: {
                semibold: '500',
                bold: '500',
                extrabold: '500',
                black: '500'
            }
        }
    },
    plugins: []
} satisfies Config

