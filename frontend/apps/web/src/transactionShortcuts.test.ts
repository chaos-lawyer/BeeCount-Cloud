import { afterEach, describe, expect, it, vi } from 'vitest'
import { transactionShortcut } from '../../../packages/web-features/src/lib/transactionShortcuts'
import { pageKey } from './lib/pageShortcuts'

const enter = {
  key: 'Enter', code: 'Enter', keyCode: 13, defaultPrevented: false, isComposing: false,
  repeat: false, ctrlKey: false, metaKey: false, shiftKey: false, altKey: false,
}

describe('transaction editor shortcuts', () => {
  it('accepts Return and the numeric keypad in the amount and note fields', () => {
    expect(transactionShortcut(enter, true)).toBe('save')
    expect(transactionShortcut({ ...enter, code: 'NumpadEnter' }, true)).toBe('save')
    expect(transactionShortcut(enter, false)).toBeUndefined()
  })

  it.each(['ctrlKey', 'metaKey'])('uses %s+Enter to request a new draft', key => {
    expect(transactionShortcut({ ...enter, [key]: true }, true)).toBe('again')
    expect(transactionShortcut({ ...enter, [key]: true }, false)).toBe('again')
  })

  it.each([
    { repeat: true }, { defaultPrevented: true }, { keyCode: 229 }, { isComposing: true },
    { shiftKey: true }, { altKey: true }, { key: 'Tab' },
  ])('ignores consumed, composing, repeated and unrelated input %j', patch => {
    expect(transactionShortcut({ ...enter, ...patch }, true)).toBeUndefined()
    expect(transactionShortcut({ ...enter, ctrlKey: true, ...patch }, true)).toBeUndefined()
  })

  it.each([
    ['Digit1', 'expense'], ['Digit2', 'income'], ['Digit3', 'transfer'],
    ['KeyA', 'amount'], ['KeyC', 'category'], ['KeyM', 'note'],
  ])('handles Alt+%s without claiming AltGr or plain typing', (code, action) => {
    const event = { ...enter, altKey: true, key: '∑', code }
    expect(transactionShortcut(event, false)).toBe(action)
    expect(transactionShortcut({ ...event, ctrlKey: true }, true)).toBeUndefined()
    expect(transactionShortcut({ ...event, altKey: false }, true)).toBeUndefined()
    expect(transactionShortcut({ ...event, isComposing: true }, true)).toBeUndefined()
  })
})

describe('unmodified page keys', () => {
  afterEach(() => vi.unstubAllGlobals())

  it('avoids editable fields, dialogs, menus and modified keys', () => {
    class Target {
      constructor(readonly isContentEditable = false, readonly input = false) {}
      closest() { return this.input }
    }
    vi.stubGlobal('Element', Target)
    vi.stubGlobal('HTMLElement', Target)
    let overlay = false
    vi.stubGlobal('document', { querySelector: () => overlay })
    function key(patch = {}) {
      return pageKey({ ...enter, key: 'N', target: new Target(), ...patch } as unknown as KeyboardEvent, 'n')
    }
    expect(key()).toBe(true)
    for (const patch of [
      { key: 'm' }, { altKey: true }, { shiftKey: true }, { ctrlKey: true }, { metaKey: true },
      { keyCode: 229 }, { repeat: true }, { defaultPrevented: true }, { isComposing: true },
      { target: new Target(true) }, { target: new Target(false, true) },
    ]) expect(key(patch)).toBe(false)
    overlay = true
    expect(key()).toBe(false)
  })
})
