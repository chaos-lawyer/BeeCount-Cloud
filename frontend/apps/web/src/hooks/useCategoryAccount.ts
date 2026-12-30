import { useEffect, useMemo, useState } from 'react'
import { API_BASE, fetchWorkspaceTransactions, type ReadAccount } from '@beecount/api-client'
import { usePreferCategoryAccount, type TxForm } from '@beecount/web-features'
import { useAuth } from '../context/AuthContext'
import { makeCacheScope, readPersistedValue, writePersistedValue } from '../lib/persistentCache'

export function categoryAccountKey(form: TxForm, ledgerId: string, currency: string) {
  if (!ledgerId || !form.category_id || form.editingId || form.tx_type === 'transfer' ||
    form.financial_details?.settlement_kind || form.financial_details?.debt_origin_id) return ''
  return 'categoryAccount:' + JSON.stringify([ledgerId, form.tx_type, form.category_id, currency.toUpperCase()])
}

function automatic(form: TxForm) {
  return form.accountSource === 'category' ||
    (form.accountSource !== 'manual' && !form.account_id && !form.account_name)
}

export function applyCategoryAccount(form: TxForm, accounts: ReadAccount[], accountId: string) {
  if (!automatic(form)) return form
  // 使用选择器已经过币种和共享权限过滤的字典。改名后按 ID 取现名。
  const account = accountId && accounts.find(a => a.id === accountId && !a.hidden && a.name.trim())
  if (account) return { ...form, accountSource: 'category' as const, account_id: account.id, account_name: account.name }
  if (form.accountSource !== 'category') return form
  return { ...form, accountSource: undefined, account_id: '', account_name: '' }
}

/** 两个记账入口共用同一选择。初次使用时从当前账本查历史，补记旧日期也按本机保存顺序记忆。 */
export function useCategoryAccount(
  draft: TxForm, accounts: ReadAccount[], ledgerId: string, currency: string, open: boolean,
) {
  const { token, sessionUserId } = useAuth()
  const [enabled] = usePreferCategoryAccount()
  const scope = makeCacheScope(API_BASE, sessionUserId || '')
  const key = open && enabled && scope ? categoryAccountKey(draft, ledgerId, currency) : ''
  const lookup = key && automatic(draft) ? key : ''
  const saved = useMemo(() => {
    if (!lookup) return
    const result = readPersistedValue<string>(scope, lookup, 0)
    if (result.hit && typeof result.value === 'string') return result.value
  }, [scope, lookup])
  const [history, setHistory] = useState<{ scope: string; key: string; id: string }>()
  const { category_id, tx_type } = draft
  useEffect(() => {
    setHistory(undefined)
    if (!lookup || saved !== undefined || !token) return
    const controller = new AbortController()
    void fetchWorkspaceTransactions(token, {
      ledgerId, txType: tx_type, categorySyncId: category_id, includeChildren: false, directOnly: true,
      limit: 1, signal: controller.signal,
    }).then(({ items: [row] }) => {
      if (controller.signal.aborted || !row?.account_id || row.ledger_id !== ledgerId ||
        row.category_id !== category_id || row.tx_type !== tx_type ||
        (row.created_by_user_id && row.created_by_user_id !== sessionUserId)) return
      setHistory({ scope, key: lookup, id: row.account_id })
    }).catch(() => { /* 历史交易不可用时仍可以手动记账。 */ })
    return () => controller.abort()
  }, [lookup, saved, scope, token, ledgerId, category_id, tx_type, sessionUserId])

  const previous = history?.scope === scope && history.key === lookup ? history.id : ''
  const form = applyCategoryAccount(draft, accounts, saved ?? previous)
  function remember(accountId: string | null) {
    if (key && (accountId || draft.accountSource === 'manual')) {
      writePersistedValue(scope, key, accountId || '')
    }
  }
  return { form, remember }
}
