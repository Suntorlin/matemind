import { createContext, useEffect, useState, useCallback, type ReactNode } from 'react'
import { en, zhCN } from './locales'
import { translateFrom } from './locales/translate'
import { pickedLanguage } from '@/i18n/language'
import { inEnglish } from '@/i18n/runtime'

export type Locale = 'en' | 'zh-CN'

export type Translations = Record<string, string>

export type I18nContextValue = {
  t: (key: string, params?: Record<string, string | number>) => string
  locale: Locale
  setLocale: (locale: Locale) => void
}

export const I18nContext = createContext<I18nContextValue | null>(null)

const locales: Record<Locale, Translations> = { en, 'zh-CN': zhCN }

export function I18nProvider({ children }: { children: ReactNode }) {
  const [locale, setLocaleState] = useState<Locale>(() => {
    return pickedLanguage()
  })

  const setLocale = useCallback((newLocale: Locale) => {
    setLocaleState(newLocale)
    localStorage.setItem('matemind-lang', newLocale)
    document.documentElement.lang = newLocale
    // The pages have their words from the start (boot.ts).
    if ((newLocale === 'en') !== inEnglish() && import.meta.env.MODE !== 'test') window.location.reload()
  }, [])

  const t = useCallback((key: string, params?: Record<string, string | number>): string => {
    return translateFrom([locales[locale] ?? locales.en, locales.en], key, params)
  }, [locale])

  useEffect(() => {
    document.documentElement.lang = locale
  }, [locale])

  return (
    <I18nContext.Provider value={{ t, locale, setLocale }}>
      {children}
    </I18nContext.Provider>
  )
}
