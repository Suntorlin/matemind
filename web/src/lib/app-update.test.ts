import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { QueryClient } from '@tanstack/react-query'
import { hasUnsavedWords, watchTyping, whenNothingIsLost } from './app-update'

let stop: () => void
beforeEach(() => { vi.useFakeTimers(); stop = watchTyping() })
afterEach(() => { stop(); document.body.innerHTML = ''; vi.useRealTimers() })
const type = (el: HTMLTextAreaElement, text: string) => { el.value = text; el.dispatchEvent(new Event('input', { bubbles: true })) }

it('a new version loads at once when nobody writes', () => {
    const reload = vi.fn()
    whenNothingIsLost(new QueryClient(), reload)
    expect(reload).toHaveBeenCalledTimes(1)
})

it('it waits while the user is in a field with words, and comes when he leaves it', () => {
    document.body.innerHTML = '<textarea></textarea>'
    const el = document.querySelector('textarea')!, reload = vi.fn()
    el.focus()
    expect(hasUnsavedWords()).toBe(false) // only looked at
    type(el, '写到一半')
    whenNothingIsLost(new QueryClient(), reload)
    vi.advanceTimersByTime(60_000)
    expect(reload).not.toHaveBeenCalled()
    el.blur()
    vi.advanceTimersByTime(3_000)
    expect(reload).toHaveBeenCalledTimes(1)
})

it('words in an open window count also when the user is not in the field', () => {
    document.body.innerHTML = '<div data-v2-overlay><textarea></textarea></div>'
    const el = document.querySelector('textarea')!
    type(el, '环境变量')
    expect(hasUnsavedWords()).toBe(true)
    document.body.innerHTML = ''
    expect(hasUnsavedWords()).toBe(false)
})
