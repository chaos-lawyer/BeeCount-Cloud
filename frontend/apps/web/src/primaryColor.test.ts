import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  applyPrimaryColor,
  DEFAULT_PRIMARY_COLOR,
  initialPrimaryColor,
  primaryForeground
} from '@beecount/ui'

afterEach(() => vi.unstubAllGlobals())

describe('primary color and matching foreground', () => {
  it('keeps the honey action legible and retains explicit color choices', () => {
    expect(DEFAULT_PRIMARY_COLOR).toBe('#F8C91C')
    expect(primaryForeground(DEFAULT_PRIMARY_COLOR)).toBe('196 39% 13%')
    expect(primaryForeground('#173843')).toBe('0 0% 100%')
    expect(primaryForeground('#808080')).toBe('0 0% 0%')
    vi.stubGlobal('window', { localStorage: { getItem: () => '#2765AE' } })
    expect(initialPrimaryColor()).toBe('#2765AE')
  })

  it('updates light and dark selection together without changing income colors', () => {
    const properties = new Map<string, string>()
    vi.stubGlobal('document', {
      documentElement: { style: { setProperty: (k: string, v: string) => properties.set(k, v) } }
    })
    applyPrimaryColor('invalid')
    expect(properties.size).toBe(0)
    applyPrimaryColor('#173843')
    expect(properties.get('--primary-foreground')).toBe('0 0% 100%')
    expect(properties.get('--accent-dark')).not.toEqual(properties.get('--accent-light'))
    applyPrimaryColor('#f8c91c')
    expect(properties.get('--primary-foreground')).toBe('196 39% 13%')
    expect(properties.get('--accent-light')).toBe('46 100% 89%')
    expect(properties.has('--income-rgb')).toBe(false)
  })
})
