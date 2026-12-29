import type { ReadAccount, ReadLedger } from '@beecount/api-client'
import type { TxForm } from '@beecount/web-features'
import { isSharedEditorLedger } from './shared-ledger-mappers'
import type { DetailScope } from './txDialogEvents'

/**
 * 解析账户页写操作使用的自有账本：
 * - 优先使用当前激活账本，但仅当当前用户是 Owner 且该账本为个人（非共享）账本；
 * - 否则优先挑选任一非共享的自有账本（避免对加入的共享账本发起写操作 403，
 *   也避免把个人「平账」流水泄露进共享家庭账本）；
 * - 若用户仅拥有共享账本，则退回第一个 role === 'owner' 的账本；
 * - 若用户没有任何自有账本，返回 null（由界面禁用写入口并提示错误）。
 */
export function resolveOwnerWriteLedger(
  ledgers: ReadonlyArray<ReadLedger>,
  activeLedgerId?: string | null,
): ReadLedger | null {
  const currentLedger = activeLedgerId
    ? ledgers.find((l) => l.ledger_id === activeLedgerId) ?? null
    : null
  if (currentLedger && currentLedger.role === 'owner' && !currentLedger.is_shared) {
    return currentLedger
  }
  return (
    ledgers.find((l) => l.role === 'owner' && !l.is_shared) ??
    ledgers.find((l) => l.role === 'owner') ??
    null
  )
}

// “全部账本”与资产列表展示本人的全局账户。“当前账本”下不能改写到其他账本。
export function accountTransactionLedger(
  ledgers: readonly ReadLedger[], activeLedgerId: string | null, scope: DetailScope,
) {
  if (scope === 'all') return resolveOwnerWriteLedger(ledgers, activeLedgerId)
  return ledgers.find((l) => l.ledger_id === activeLedgerId &&
    (l.role === 'owner' || l.role === 'editor')) ?? null
}

/** Resolve against the destination ledger's fresh dictionary, never a same-name account. */
export function accountTransactionFields(
  ledger: ReadLedger, accounts: readonly ReadAccount[], accountId: string,
): Pick<TxForm, 'account_id' | 'account_name' | 'currency'> | null {
  const account = accounts.find((row) => row.id === accountId)
  if (!account || account.hidden || (isSharedEditorLedger(ledger) && account.exclude_from_total)) return null
  const currency = (account.currency || 'CNY').trim().toUpperCase()
  const base = (ledger.currency || 'CNY').trim().toUpperCase()
  return { account_id: account.id, account_name: account.name, currency: currency === base ? '' : currency }
}
