import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'

import type { AccountGroups, ReadAccount } from '@beecount/api-client'
import { LocaleProvider } from '@beecount/ui'
import { buildAccountSections, txDefaults } from '@beecount/web-features'
import { TransactionAccountGrid } from '../../../packages/web-features/src/components/TransactionChoices'
import { AuthProvider } from './context/AuthContext'
import { useTransactionAccounts } from './hooks/useTransactionAccounts'
import { dictionaries } from './i18n'

const account = (id: string, account_type: string, fields: Partial<ReadAccount> = {}): ReadAccount => ({
  id, name: id, account_type, currency: 'CNY', initial_balance: 0, last_change_id: 1, ...fields,
})
const accounts = [
  account('A', 'cash'), account('B', 'bank_card'), account('C', 'credit_card'),
  account('D', 'investment'), account('E', 'cash', { currency: 'USD' }),
  account('F', 'cash', { exclude_from_total: true }), account('G', 'cash', { hidden: true }),
]
const layout: AccountGroups = {
  version: 2,
  groups: [{ id: 'travel', name: 'Travel', icon: null, account_ids: ['A', 'C', 'E', 'G'] }],
  default_icons: {},
  group_order: ['@ungrouped', 'travel', 'daily'],
  account_order: ['B', 'E', 'C', 'G', 'A'],
  removed_defaults: ['investment'],
}

function choices(options: Partial<Parameters<typeof useTransactionAccounts>[0]> = {}) {
  function Selection() {
    const rows = useTransactionAccounts({
      accounts, currency: 'CNY', form: txDefaults(), isSharedEditor: false, ...options,
    })
    return rows.map((row) => row.id).join(',')
  }
  return renderToStaticMarkup(
    <LocaleProvider dictionaries={dictionaries}>
      <AuthProvider token="" sessionUserId="me" isAdmin isAdminResolved logout={() => {}} refreshProfile={async () => {}}
        profileMe={{ user_id: 'me', email: '', avatar_version: 0, appearance: { account_groups: layout } }}>
        <Selection />
      </AuthProvider>
    </LocaleProvider>,
  ).split(',')
}

describe('记账账户与资产页同序', () => {
  it('按分组和组内顺序平铺，币种过滤不改变相对位置，保留编辑所需的隐藏字典行', () => {
    const assets = buildAccountSections(accounts, layout, (key) => key).flatMap((group) => group.rows)
    const visible = assets.filter((row) => row.currency === 'CNY').map((row) => row.id)
    expect(visible).toEqual(['D', 'C', 'A', 'B', 'F'])
    expect(choices()).toEqual([...visible, 'G'])
    expect(choices({ dictionaryUserId: 'me' })).toEqual([...visible, 'G'])
    expect(choices({ currency: 'usd' })).toEqual(['E'])
    expect(accounts.map((row) => row.id)).toEqual(['A', 'B', 'C', 'D', 'E', 'F', 'G'])
  })

  it('代编辑其他用户时不套用自己的分组或排序', () => {
    expect(choices({ dictionaryUserId: 'other' })).toEqual(['A', 'F', 'B', 'C', 'D', 'G'])
  })

  it('加入的共享账本按默认顺序，历史转账保留已选的隐藏账户', () => {
    expect(choices({ isSharedEditor: true })).toEqual(['A', 'B', 'C', 'D'])
    const form = { ...txDefaults(), editingId: 'old', tx_type: 'transfer' as const, from_account_name: 'G' }
    expect(choices({ isSharedEditor: true, form })).toEqual(['A', 'B', 'C', 'D', 'G'])
  })
})

describe('平铺选择账户', () => {
  const render = (id: string, excludeId?: string) => renderToStaticMarkup(
    <LocaleProvider dictionaries={dictionaries}>
      <TransactionAccountGrid label="Accounts" rows={[
        account('Zulu', 'bank_card', { card_last_four: '6336' }),
        account('Alpha', 'cash'), account('Hidden', 'cash', { hidden: true }),
      ]} id={id} name="" disabled={false} excludeId={excludeId} optional={!excludeId} onSelect={() => {}} />
    </LocaleProvider>,
  )

  it('依次显示账户图标、名称和卡号，保留不选项，不再按名称排序', () => {
    const html = render('Alpha')
    expect(html.indexOf('Zulu')).toBeLessThan(html.indexOf('Alpha'))
    expect(html).toContain('6336')
    expect(html).toContain('aria-pressed="true"')
    expect(html).not.toContain('Hidden')
    expect(html).toContain(dictionaries.en['transactions.placeholder.noAccount'])
  })

  it('转入列表排除转出账户，编辑时可回显已隐藏的原账户', () => {
    const html = render('Hidden', 'Zulu')
    expect(html).toContain('Hidden')
    expect(html).not.toContain('Zulu')
    expect(html).not.toContain(dictionaries.en['transactions.placeholder.noAccount'])
  })
})
