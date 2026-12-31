import { API_BASE, type ReadCategory } from '@beecount/api-client'
import { withDefaultTxCategory, type TxForm } from '@beecount/web-features'
import { makeCacheScope, readPersistedValue, writePersistedValue } from './persistentCache'

function categoryKey(userId: string | null, ledgerId: string, form: TxForm) {
  if (!userId || !ledgerId || form.editingId || form.categoryPreset || form.tx_type === 'transfer' ||
    form.financial_details?.settlement_kind || form.financial_details?.debt_origin_id) return
  return [makeCacheScope(API_BASE, userId), 'lastTxCategory:' + JSON.stringify([ledgerId, form.tx_type])] as const
}

/** 只在空白草稿中恢复 ID，名称、类型和可见性始终取自当前账本的分类选择器。 */
export function recordingDraft(
  userId: string | null, ledgerId: string, form: TxForm, categories: readonly ReadCategory[],
) {
  if (form.category_id || form.category_name.trim()) return withDefaultTxCategory(form, categories)
  const key = categoryKey(userId, ledgerId, form)
  const saved = key && readPersistedValue<string>(...key, 0)
  const preferredId = saved?.hit && typeof saved.value === 'string' ? saved.value : undefined
  return withDefaultTxCategory(form, categories, preferredId)
}

export function rememberTxCategory(
  userId: string | null, ledgerId: string, form: TxForm, categoryId: string | null,
) {
  const key = categoryKey(userId, ledgerId, form)
  if (key && categoryId) writePersistedValue(...key, categoryId)
}
