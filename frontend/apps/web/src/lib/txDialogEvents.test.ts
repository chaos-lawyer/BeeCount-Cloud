import { afterEach, describe, expect, it, vi } from 'vitest'
import { isoToDatetimeLocal, transactionTimeForDay } from '@beecount/web-features'
import { addTransactionForDate, onOpenNewTx } from './txDialogEvents'

describe('按本地日期新建交易', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
    vi.unstubAllEnvs()
    vi.useRealTimers()
  })

  it.each([
    ['Asia/Shanghai', '2024-03-10T04:00:00.000Z'],
    ['America/Los_Angeles', '2024-03-10T19:00:00.000Z'],
    ['Pacific/Kiritimati', '2024-03-09T22:00:00.000Z'],
  ])('%s 的历史交易按当地正午预填，今天不超过当前时刻', (zone, iso) => {
    vi.stubEnv('TZ', zone)
    const now = new Date(2024, 2, 11, 0, 5, 30)
    expect(transactionTimeForDay('2024-03-10', now)).toBe(iso)
    expect(isoToDatetimeLocal(transactionTimeForDay('2024-02-29', now))).toBe('2024-02-29T12:00:00')
    expect(transactionTimeForDay('2024-03-11', now)).toBe(now.toISOString())
    expect(transactionTimeForDay('2024-03-12', now)).toBeUndefined()
  })

  it('查看者和无目标账本时不提供快捷记账', () => {
    expect(addTransactionForDate({ role: 'viewer', ledger_id: 'read-only' })).toBeUndefined()
    expect(addTransactionForDate({ role: 'owner', ledger_id: '' })).toBeUndefined()
    expect(addTransactionForDate({ role: 'owner', ledger_id: 'other', is_member: false })).toBeUndefined()
    expect(addTransactionForDate(null)).toBeUndefined()
  })

  it.each(['editor', 'owner'] as const)('只在点击时取时间，保留 %s 的账本和详情范围，不复制原交易', role => {
    vi.stubGlobal('window', new EventTarget())
    vi.useFakeTimers().setSystemTime(new Date(2024, 2, 1, 9))
    const open = vi.fn()
    const unsubscribe = onOpenNewTx(open)
    const add = addTransactionForDate({ role, ledger_id: 'travel' }, { accountId: 'cash' })!
    const now = new Date(2024, 2, 1, 9, 15)
    vi.setSystemTime(now)
    add('2024-03-01')
    add('2023-02-29')
    add('2024-03-02')
    add('2024-03')
    expect(open).toHaveBeenCalledTimes(1)
    expect(open).toHaveBeenCalledWith({ ledgerId: 'travel', accountId: 'cash', happenedAt: now.toISOString() })
    unsubscribe()
  })
})
