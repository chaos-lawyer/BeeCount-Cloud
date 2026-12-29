import { describe, expect, it } from 'vitest'
import type { ReadLedger } from '@beecount/api-client'
import { ledgerChanges } from './lib/ledgerEdit'

const ledger: ReadLedger = {
  ledger_id: 'home', ledger_name: '日常', role: 'owner', currency: 'CNY',
  transaction_count: 3, income_total: 0, expense_total: 3, balance: -3,
  exported_at: null, updated_at: '', is_shared: true,
}
const form = { ledger_name: ledger.ledger_name, currency: ledger.currency, month_start_day: 1 }

describe('账本编辑和个人图标', () => {
  it('只改图标不更新账本，恢复默认和未编辑可区分', () => {
    expect(ledgerChanges(ledger, form, 'gift')).toEqual({ meta: null, icon: undefined })
    expect(ledgerChanges(ledger, { ...form, icon: 'gift' }, 'gift')).toEqual({ meta: null, icon: undefined })
    expect(ledgerChanges(ledger, { ...form, icon: '' }, 'gift')).toEqual({ meta: null, icon: '' })
    expect(ledgerChanges(ledger, { ...form, icon: 'emoji:🐝' })).toEqual({ meta: null, icon: 'emoji:🐝' })
  })

  it('所有者仅提交改动过的账本字段，个人图标单独保存', () => {
    const changes = ledgerChanges(ledger, { ...form, ledger_name: ' 旅行 ', month_start_day: 3, icon: 'vip' })
    expect(changes).toEqual({ meta: { ledger_name: '旅行', month_start_day: 3 }, icon: 'vip' })
    expect(ledgerChanges(ledger, { ...form, currency: 'EUR' }, 'gift'))
      .toEqual({ meta: { currency: 'EUR' }, icon: undefined })
  })

  it.each(['editor', 'viewer'] as const)('%s 只允许修改个人图标，兼容缺少共享标记的账本', role => {
    const changes = ledgerChanges({ ...ledger, role, is_shared: undefined }, {
      ...form, ledger_name: '修改', currency: 'EUR', month_start_day: 8, icon: 'gift',
    })
    expect(changes).toEqual({ meta: null, icon: 'gift' })
  })
})
