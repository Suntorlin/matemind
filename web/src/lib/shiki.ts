import { createHighlighterCore } from 'shiki/core'
import { createJavaScriptRegexEngine } from 'shiki/engine/javascript'
import type { HighlighterCore, LanguageInput } from 'shiki/core'
import { useState, useEffect, useMemo, type ReactNode } from 'react'
import { toJsxRuntime } from 'hast-util-to-jsx-runtime'
import { jsx, jsxs, Fragment } from 'react/jsx-runtime'

// Lazy per-language loaders so opening a chat never fires 30+ grammar downloads up front.
const LANG_LOADERS: Record<string, () => Promise<{ default: LanguageInput }>> = {
    // Shell
    shellscript: () => import('@shikijs/langs/shellscript'),
    powershell: () => import('@shikijs/langs/powershell'),
    // Data formats
    json: () => import('@shikijs/langs/json'),
    yaml: () => import('@shikijs/langs/yaml'),
    toml: () => import('@shikijs/langs/toml'),
    xml: () => import('@shikijs/langs/xml'),
    ini: () => import('@shikijs/langs/ini'),
    // Markup
    markdown: () => import('@shikijs/langs/markdown'),
    html: () => import('@shikijs/langs/html'),
    css: () => import('@shikijs/langs/css'),
    scss: () => import('@shikijs/langs/scss'),
    // JavaScript ecosystem
    javascript: () => import('@shikijs/langs/javascript'),
    typescript: () => import('@shikijs/langs/typescript'),
    jsx: () => import('@shikijs/langs/jsx'),
    tsx: () => import('@shikijs/langs/tsx'),
    // Query languages
    sql: () => import('@shikijs/langs/sql'),
    graphql: () => import('@shikijs/langs/graphql'),
    // Systems languages
    c: () => import('@shikijs/langs/c'),
    rust: () => import('@shikijs/langs/rust'),
    go: () => import('@shikijs/langs/go'),
    // JVM
    java: () => import('@shikijs/langs/java'),
    kotlin: () => import('@shikijs/langs/kotlin'),
    // Scripting
    python: () => import('@shikijs/langs/python'),
    php: () => import('@shikijs/langs/php'),
    // Apple
    swift: () => import('@shikijs/langs/swift'),
    // .NET
    csharp: () => import('@shikijs/langs/csharp'),
    // DevOps
    dockerfile: () => import('@shikijs/langs/dockerfile'),
    make: () => import('@shikijs/langs/make'),
    // Misc
    diff: () => import('@shikijs/langs/diff'),
}

export const SHIKI_THEMES = {
    light: 'github-light',
    dark: 'github-dark',
} as const

// Alias common code fence language names to canonical names
export const langAlias: Record<string, string> = {
    sh: 'shellscript',
    bash: 'shellscript',
    zsh: 'shellscript',
    shell: 'shellscript',
    ps1: 'powershell',
    js: 'javascript',
    ts: 'typescript',
    mjs: 'javascript',
    cjs: 'javascript',
    mts: 'typescript',
    cts: 'typescript',
    yml: 'yaml',
    md: 'markdown',
    htm: 'html',
    pgsql: 'sql',
    mysql: 'sql',
    postgres: 'sql',
    gql: 'graphql',
    py: 'python',
    rs: 'rust',
    kt: 'kotlin',
    cs: 'csharp',
    makefile: 'make',
}

// Singleton highlighter instance (created lazily on first code block render)
let highlighterPromise: Promise<HighlighterCore> | null = null
const loadingLangs = new Map<string, Promise<void>>()

function getHighlighter(): Promise<HighlighterCore> {
    if (!highlighterPromise) {
        highlighterPromise = createHighlighterCore({
            themes: [
                import('@shikijs/themes/github-light'),
                import('@shikijs/themes/github-dark'),
            ],
            langs: [],
            engine: createJavaScriptRegexEngine({ forgiving: true }),
        })
    }
    return highlighterPromise
}

async function ensureLanguageLoaded(highlighter: HighlighterCore, lang: string): Promise<boolean> {
    if (highlighter.getLoadedLanguages().includes(lang)) {
        return true
    }
    const loader = LANG_LOADERS[lang]
    if (!loader) {
        return false
    }
    let pending = loadingLangs.get(lang)
    if (!pending) {
        pending = loader()
            .then((mod) => highlighter.loadLanguage(mod.default))
            .finally(() => {
                loadingLangs.delete(lang)
            })
        loadingLangs.set(lang, pending)
    }
    await pending
    return highlighter.getLoadedLanguages().includes(lang)
}

function resolveLanguage(lang: string | undefined): string {
    if (!lang) return 'text'
    const cleaned = lang.startsWith('language-') ? lang.slice('language-'.length) : lang
    const lower = cleaned.toLowerCase().trim()
    if (lower === 'text' || lower === 'plaintext' || lower === 'txt') return 'text'
    return langAlias[lower] ?? lower
}

/**
 * Custom hook for syntax highlighting with on-demand Shiki language loading.
 */
export function useShikiHighlighter(
    code: string,
    language: string | undefined
): ReactNode | null {
    const [highlighted, setHighlighted] = useState<ReactNode | null>(null)
    const lang = useMemo(() => resolveLanguage(language), [language])

    useEffect(() => {
        if (lang === 'text' || !LANG_LOADERS[lang]) {
            setHighlighted(null)
            return
        }

        let cancelled = false

        async function highlight() {
            const highlighter = await getHighlighter()
            if (cancelled) return

            const ready = await ensureLanguageLoaded(highlighter, lang)
            if (cancelled || !ready) {
                if (!cancelled) setHighlighted(null)
                return
            }

            const hast = highlighter.codeToHast(code, {
                lang,
                themes: SHIKI_THEMES,
                defaultColor: false,
                structure: 'inline',
            })

            if (cancelled) return

            const rendered = toJsxRuntime(hast, {
                jsx,
                jsxs,
                Fragment,
            })
            setHighlighted(rendered as ReactNode)
        }

        // Debounce highlighting
        const timer = setTimeout(() => { void highlight() }, 50)
        return () => {
            cancelled = true
            clearTimeout(timer)
        }
    }, [code, lang])

    return highlighted
}
