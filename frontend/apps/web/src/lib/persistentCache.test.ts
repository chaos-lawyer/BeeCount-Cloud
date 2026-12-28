import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  clearPersistedUserCache,
  makeCacheScope,
  readPersistedValue,
  writePersistedValue,
} from './persistentCache'

function createMemoryStorage(maxTotalChars?: number): Storage {
  const map = new Map<string, string>()
  return {
    get length() {
      return map.size
    },
    clear() {
      map.clear()
    },
    getItem(key: string) {
      return map.has(key) ? map.get(key)! : null
    },
    key(index: number) {
      return Array.from(map.keys())[index] ?? null
    },
    removeItem(key: string) {
      map.delete(key)
    },
    setItem(key: string, value: string) {
      if (maxTotalChars !== undefined) {
        let total = value.length
        for (const [k, v] of map.entries()) {
          if (k !== key) total += v.length
        }
        if (total > maxTotalChars) {
          throw new Error('QuotaExceededError')
        }
      }
      map.set(key, value)
    },
  }
}

describe('persistentCache', () => {
  beforeEach(() => {
    vi.stubGlobal('window', { localStorage: createMemoryStorage() })
  })

  afterEach(() => {
    vi.unstubAllGlobals()
    vi.useRealTimers()
  })

  it('persists and restores values scoped by API_BASE and userId', () => {
    const scopeA = makeCacheScope('https://a.example', 'user-1')
    const scopeB = makeCacheScope('https://a.example', 'user-2')

    writePersistedValue(scopeA, 'accounts:rows', [{ id: 'acc-1', name: '花呗' }])

    expect(readPersistedValue(scopeA, 'accounts:rows')).toEqual({
      hit: true,
      value: [{ id: 'acc-1', name: '花呗' }],
    })
    expect(readPersistedValue(scopeB, 'accounts:rows')).toEqual({ hit: false })
  })

  it('does not persist when userId is empty', () => {
    const anon = makeCacheScope('https://a.example', '')
    expect(anon).toBe('')
    writePersistedValue(anon, 'accounts:rows', [1, 2, 3])
    expect(window.localStorage.length).toBe(0)
    expect(readPersistedValue(anon, 'accounts:rows')).toEqual({ hit: false })
  })

  it('expires entries older than TTL and cleans them up', () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-12-01T00:00:00Z'))

    const scope = makeCacheScope('', 'user-1')
    writePersistedValue(scope, 'tags:rows', ['a', 'b'])
    expect(readPersistedValue(scope, 'tags:rows', 1000)).toEqual({
      hit: true,
      value: ['a', 'b'],
    })

    vi.advanceTimersByTime(2000)
    expect(readPersistedValue(scope, 'tags:rows', 1000)).toEqual({ hit: false })
    expect(window.localStorage.length).toBe(0)
  })

  it('evicts oldest cache entries on QuotaExceededError without touching unrelated keys', () => {
    vi.useFakeTimers()
    const storage = createMemoryStorage(400)
    vi.stubGlobal('window', { localStorage: storage })

    storage.setItem('theme', 'dark')
    const scope = makeCacheScope('', 'u1')

    vi.setSystemTime(1000)
    writePersistedValue(scope, 'old-key', 'x'.repeat(120))
    vi.setSystemTime(2000)
    writePersistedValue(scope, 'mid-key', 'y'.repeat(120))
    vi.setSystemTime(3000)
    // Exceeds 400 chars total -> should evict old-key and succeed
    writePersistedValue(scope, 'new-key', 'z'.repeat(140))

    expect(storage.getItem('theme')).toBe('dark')
    expect(readPersistedValue(scope, 'old-key')).toEqual({ hit: false })
    expect(readPersistedValue(scope, 'new-key')).toEqual({
      hit: true,
      value: 'z'.repeat(140),
    })
  })

  it('skips oversized entries and removes previous stale persisted value', () => {
    const scope = makeCacheScope('', 'u1')
    writePersistedValue(scope, 'huge', 'small')
    expect(readPersistedValue(scope, 'huge')).toEqual({ hit: true, value: 'small' })

    writePersistedValue(scope, 'huge', 'a'.repeat(600 * 1024))
    expect(readPersistedValue(scope, 'huge')).toEqual({ hit: false })
  })

  it('clears only the specified user cache on logout', () => {
    const scope1a = makeCacheScope('https://a.example', 'u1')
    const scope1b = makeCacheScope('https://b.example', 'u1')
    const scope2 = makeCacheScope('https://a.example', 'u2')

    window.localStorage.setItem('theme', 'dark')
    writePersistedValue(scope1a, 'shell:ledgers', [{ id: 'l1' }])
    writePersistedValue(scope1b, 'accounts:rows', [{ id: 'a1' }])
    writePersistedValue(scope2, 'shell:ledgers', [{ id: 'l2' }])

    clearPersistedUserCache('u1')

    expect(readPersistedValue(scope1a, 'shell:ledgers')).toEqual({ hit: false })
    expect(readPersistedValue(scope1b, 'accounts:rows')).toEqual({ hit: false })
    expect(readPersistedValue(scope2, 'shell:ledgers')).toEqual({
      hit: true,
      value: [{ id: 'l2' }],
    })
    expect(window.localStorage.getItem('theme')).toBe('dark')
  })
})
