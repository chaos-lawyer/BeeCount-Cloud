import { describe, expect, it } from 'vitest'

import { parseRoute, routePath } from './router'
import { loginDestination } from '../app/router'

describe('router path mapping', () => {
  it('restores only a same-origin statement and discards unrelated query parameters', () => {
    const pathname = '/app/reconciliation'
    expect(loginDestination({ from: { pathname, search: '?statement=id-01&other=1' } }))
      .toBe('/app/reconciliation?statement=id-01')
    expect(loginDestination({ from: { pathname, search: '?statement=//other' } })).toBe(pathname)
    expect(loginDestination({ from: { pathname: '//other' } })).toBe('/app/overview')
  })

  it('keeps the personal statement inbox independent of the active ledger', () => {
    const route = parseRoute('/app/reconciliation')
    expect(route).toEqual({ kind: 'app', ledgerId: '', section: 'reconciliation' })
    expect(routePath(route)).toBe('/app/reconciliation')
  })

  it('parses login path', () => {
    expect(parseRoute('/login')).toEqual({ kind: 'login' })
    expect(parseRoute('/')).toEqual({ kind: 'login' })
  })

  it('recognizes ledger management without treating it as a legacy ledger ID', () => {
    const route = parseRoute('/app/ledgers/')
    expect(route).toEqual({ kind: 'app', ledgerId: '', section: 'ledgers' })
    expect(routePath(route)).toBe('/app/ledgers')
    expect(parseRoute('/app/ledgers/transactions')).toEqual({
      kind: 'app', ledgerId: 'ledgers', section: 'transactions'
    })
  })

  it('parses app route with section', () => {
    expect(parseRoute('/app/ledger-1/transactions')).toEqual({
      kind: 'app',
      ledgerId: 'ledger-1',
      section: 'transactions'
    })
expect(parseRoute('/app/workspace/transactions')).toEqual({
      kind: 'app',
      ledgerId: '',
      section: 'transactions'
    })
    expect(parseRoute('/app/transactions')).toEqual({
      kind: 'app',
      ledgerId: '',
      section: 'transactions'
    })
    expect(parseRoute('/app/settings/health')).toEqual({
      kind: 'app',
      ledgerId: '',
      section: 'settings-health'
    })
  })

  it('falls back to overview for unknown section', () => {
    expect(parseRoute('/app/ledger-1/unknown')).toEqual({
      kind: 'app',
      ledgerId: 'ledger-1',
      section: 'transactions'
    })
  })

  it('creates path from app route', () => {
    expect(
      routePath({
        kind: 'app',
        ledgerId: 'ledger a',
        section: 'settings-devices'
      })
    ).toBe('/app/settings/devices')
    expect(
      routePath({
        kind: 'app',
        ledgerId: 'ledger a',
        section: 'settings-health'
      })
    ).toBe('/app/settings/health')
  })
})
