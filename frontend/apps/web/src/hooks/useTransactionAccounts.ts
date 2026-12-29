import { useMemo } from 'react'
import type { ReadAccount } from '@beecount/api-client'
import { useT } from '@beecount/ui'
import { buildAccountSections, type TxForm } from '@beecount/web-features'

import { useAuth } from '../context/AuthContext'
import { filterTransactionAccounts } from '../lib/shared-ledger-mappers'

/** 交易页和全局记账弹窗按资产页的分组、组内顺序展示同一份账户字典。 */
export function useTransactionAccounts({
  accounts, form, currency, isSharedEditor, dictionaryUserId,
}: {
  accounts: ReadAccount[]
  form: TxForm
  currency: string
  isSharedEditor: boolean
  dictionaryUserId?: string
}) {
  const t = useT()
  const { profileMe, sessionUserId } = useAuth()
  // 加入的共享账本和管理员代编辑使用他人的账户，不能套用登录者的个人分组。
  const layout = !isSharedEditor && (!dictionaryUserId || dictionaryUserId === sessionUserId)
    ? profileMe?.appearance?.account_groups : undefined
  const ordered = useMemo(() => {
    const visible = buildAccountSections(accounts, layout, t).flatMap((group) => group.rows)
    // 资产页单独收纳隐藏账户。保留原行供编辑历史账单时回显，选择器只显示已选的隐藏项。
    return visible.concat(accounts.filter((row) => row.hidden))
  }, [accounts, layout, t])

  const { editingId, account_name, from_account_name, to_account_name } = form
  return useMemo(() => filterTransactionAccounts({
    accounts: ordered,
    currency,
    isSharedEditor,
    editing: Boolean(editingId),
    pinnedAccountNames: [account_name, from_account_name, to_account_name],
  }), [ordered, currency, isSharedEditor, editingId, account_name, from_account_name, to_account_name])
}
