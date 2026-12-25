import { useState } from 'react'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { SearchBox } from '.'

afterEach(cleanup)

it('our own clear button and Esc empty it; Esc on an empty box is left to the layer around it', () => {
    const outer = vi.fn()
    function Box() { const [v, setV] = useState('封面'); return <div onKeyDown={(e) => e.key === 'Escape' && outer()}><SearchBox value={v} onChange={setV} placeholder="找一件事" /></div> }
    render(<Box />)
    const box = screen.getByRole('searchbox') as HTMLInputElement
    expect(box.type).toBe('text') // type=search brings the browser's own cross
    fireEvent.click(screen.getByRole('button', { name: '清掉' }))
    expect(box.value).toBe('')
    expect(document.activeElement).toBe(box)
    expect(screen.queryByRole('button')).toBeNull()
    fireEvent.change(box, { target: { value: '二楼' } })
    fireEvent.keyDown(box, { key: 'Escape' })
    expect(box.value).toBe('')
    expect(outer).not.toHaveBeenCalled()
    fireEvent.keyDown(box, { key: 'Escape' })
    expect(outer).toHaveBeenCalledTimes(1)
})
