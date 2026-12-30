import { useSyncExternalStore } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useHideRecordingTags, usePreferCategoryAccount } from '@beecount/web-features'

// Read the browser snapshot in Vitest's Node environment.
vi.mock('react', async importOriginal => ({
  ...await importOriginal<typeof import('react')>(),
  useSyncExternalStore: vi.fn((_subscribe, current) => current()),
}))

describe('同分类账户偏好', () => {
  beforeEach(() => {
    vi.stubGlobal('window', new EventTarget())
  })

  afterEach(() => {
    vi.clearAllMocks()
    vi.unstubAllGlobals()
  })

  it('默认开启，关闭后通知当前页并可从浏览器重新读取，与隐藏标签互不影响', () => {
    const values = new Map<string, string>()
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => values.set(key, value),
    })
    const [enabled, setEnabled] = usePreferCategoryAccount()
    expect(enabled).toBe(true)
    const [subscribe] = vi.mocked(useSyncExternalStore).mock.calls[0]
    const changed = vi.fn()
    const unsubscribe = subscribe(changed)
    setEnabled(false)
    expect(changed).toHaveBeenCalledOnce()
    expect(values.get('beecount:prefer-category-account')).toBe('false')
    useHideRecordingTags()[1](true)
    expect(usePreferCategoryAccount()[0]).toBe(false)
    setEnabled(true)
    expect(usePreferCategoryAccount()[0]).toBe(true)
    expect(useHideRecordingTags()[0]).toBe(true)
    unsubscribe()
  })

  it('浏览器拒绝本地存储时，当前标签页仍可关闭同分类推荐', () => {
    const denied = () => { throw new Error('Storage unavailable') }
    vi.stubGlobal('localStorage', { getItem: denied, setItem: denied })
    const [enabled, setEnabled] = usePreferCategoryAccount()
    expect(enabled).toBe(true)
    setEnabled(false)
    expect(usePreferCategoryAccount()[0]).toBe(false)
    vi.stubGlobal('localStorage', { setItem: vi.fn() })
    setEnabled(true)
    expect(localStorage.setItem).toHaveBeenCalledWith('beecount:prefer-category-account', 'true')
  })
})
