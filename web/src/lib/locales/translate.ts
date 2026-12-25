export type TranslateParams = Record<string, string | number>

function interpolate(text: string, params?: TranslateParams): string {
    if (!params) return text
    return text.replace(/\{(\w+)\}/g, (match, name: string) => (params[name] !== undefined ? String(params[name]) : match))
}

/**
 * Look a key up in the dictionaries in order and fill in the params.
 * When params.n is 1, a "<key>.one" entry wins over "<key>" in the same dictionary,
 * so English can say "1 question" and "2 questions". Chinese needs no ".one" entries.
 */
export function translateFrom(dicts: Array<Record<string, string>>, key: string, params?: TranslateParams): string {
    const one = params !== undefined && Number(params.n) === 1
    for (const dict of dicts) {
        const text = (one ? dict[`${key}.one`] : undefined) ?? dict[key]
        if (text !== undefined) return interpolate(text, params)
    }
    return interpolate(key, params)
}
