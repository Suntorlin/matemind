import { afterEach, expect, it } from 'vitest'
import { loginChanged } from './useAuthSource'

afterEach(() => localStorage.clear())

it('another tab signed out or in as somebody else: this one starts again; other changes do not count', () => {
    localStorage.setItem('t', 'mine')
    expect([loginChanged('t', 't', 'mine'), loginChanged('matemind.draft', 't', 'mine')]).toEqual([false, false])
    localStorage.setItem('t', 'other')
    expect([loginChanged('t', 't', 'mine'), loginChanged('matemind.draft', 't', 'mine')]).toEqual([true, false])
    localStorage.clear()
    expect([loginChanged('t', 't', 'mine'), loginChanged(null, 't', 'mine')]).toEqual([true, true])
})
