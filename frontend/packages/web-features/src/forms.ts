import type { AccountGroups, AttachmentRef, CreditBillingDayRule, FinancialDetails, ReadCategory, ReadTransaction } from '@beecount/api-client'
import { formatAmountInput } from './format'
import { LIABILITY_TYPES } from './lib/assetAggregation'
import { categoryPickerGroups } from './lib/categoryHierarchy'

export type TxForm = {
  financial_details?: FinancialDetails | null
  /** 新建退款或报销时，金额输入框留空即采用此提示金额。仅用于当前草稿。 */
  settlementDefaultMinor?: number
  editingId: string | null
  editingOwnerUserId: string
  editingLedgerId?: string
  editingRevision?: number
  tx_type: 'expense' | 'income' | 'transfer'
  amount: string
  happened_at: string
  note: string
  category_id?: string
  category_name: string
  category_kind: 'expense' | 'income' | 'transfer'
  /** 复制或从分类详情预填的单次草稿，不改变普通记账的分类偏好。 */
  categoryPreset?: boolean
  /** 区分分类推荐与主动选卡（包含主动选择不设账户）。 */
  accountSource?: 'category' | 'manual'
  account_id?: string
  account_name: string
  from_account_id?: string
  from_account_name: string
  to_account_id?: string
  to_account_name: string
  tags: string[]
  originalTags?: readonly string[]
  attachments: AttachmentRef[]
  /** 交易币种(v30 多币种):'' = 跟随账户/账本本位币;显式值 = 用户手选。
   *  选了币种后账户下拉按该币种过滤(币种优先联动)。 */
  currency: string
  /** 编辑模式:该笔原币种(''=本位币)。提交时币种未变 → 不发字段,金额
   *  变化由 server 按隐含汇率联动(防快照漂移);仅前端用,不进 payload。 */
  original_currency: string
  /** 不计入收支统计(income/expense 显示开关,transfer 隐藏)。 */
  exclude_from_stats: boolean
  /** 不计入预算用量(仅 expense 显示开关)。 */
  exclude_from_budget: boolean
}

export const defaultFinancialDetails: FinancialDetails = {
  reimbursable: false, discount_minor: 0, fee_minor: 0, fee_mode: 'added',
}

export function financialInputAmount(tx: ReadTransaction): string {
  const detail = tx.financial_details
  if (tx.tx_type === 'expense' && detail?.discount_minor) {
    return ((Math.round(tx.amount * 100) + detail.discount_minor) / 100).toFixed(2)
  }
  if (tx.tx_type === 'transfer' && detail?.fee_mode === 'deducted' && detail.fee_minor) {
    return ((Math.round(tx.amount * 100) + detail.fee_minor) / 100).toFixed(2)
  }
  return String(tx.amount)
}

export function financialAmounts(form: TxForm): { amount: number; debit: number; details: FinancialDetails | null } | null {
  let details = form.financial_details
  if (details?.is_repayment != null && (form.tx_type !== 'transfer' || details.debt_kind)) {
    details = { ...details }
    delete details.is_repayment
  }
  if (form.tx_type === 'income' && details?.settlement_kind) {
    if (form.amount !== '' && !/^\d+(?:[.,]\d{1,2})?$/.test(form.amount)) return null
    const minor = !form.editingId && form.amount === '' ? form.settlementDefaultMinor ?? 0
      : Math.round(Number(form.amount.replace(',', '.')) * 100)
    return Number.isSafeInteger(minor) && minor > 0
      ? { amount: minor / 100, debit: 0, details } : null
  }
  const amount = Number(form.amount)
  if (!Number.isFinite(amount) || amount <= 0) return null
  const allocation = details?.splits || details?.shares || details?.payer
  if (!details || !(allocation || details.reimbursable || details.discount_minor || details.fee_minor || details.debt_kind || details.is_repayment != null)) {
    return { amount, debit: amount, details: null }
  }
  const minor = Math.round(amount * 100)
  if (!Number.isSafeInteger(minor)) return null
  const transfer = form.tx_type === 'transfer'
  const fee = transfer ? details.fee_minor : 0
  const discount = form.tx_type === 'income' ? 0 : details.discount_minor
  const stored = transfer ? minor - (details.fee_mode === 'deducted' ? fee : 0) : minor - discount
  if (allocation) {
    if (form.tx_type !== 'expense' || (details.splits && details.splits.length < 2)) return null
    for (const parts of [details.splits, details.shares]) {
      if (!parts) continue
      const keys = parts.map(p => 'category_id' in p ? p.category_id : p.name.trim())
      if (!keys.length || keys.length > 50 || keys.some(k => !k) || new Set(keys).size !== keys.length ||
          parts.some(p => !Number.isSafeInteger(p.amount_minor) || p.amount_minor <= 0) ||
          parts.reduce((sum, p) => sum + p.amount_minor, 0) !== stored) return null
    }
    if (details.refund_category_id && !details.splits?.some(p => p.category_id === details.refund_category_id)) return null
  }
  const debit = transfer ? stored + fee - discount : stored
  if (!Number.isSafeInteger(debit) || stored < 0 || debit < 0 || (details.debt_kind && stored === 0)) return null
  return {
    amount: stored / 100,
    debit: debit / 100,
    details: form.tx_type === 'income' ? null : details,
  }
}

export function accountGroupId(layout: AccountGroups | undefined, accountId: string | null): string | null {
  return accountId ? layout?.groups.find((group) => group.account_ids.includes(accountId))?.id ?? null : null
}

export type AccountGroupChange = { from: string | null; to: string | null }

export type AccountForm = {
  /** 未点选时跟随最新的个人分组。显式选择按类型归类时 to 为 null。 */
  groupChange?: AccountGroupChange
  editingId: string | null
  editingOwnerUserId: string
  name: string
  account_type: string
  currency: string
  initial_balance: string
  credit_balance_state: 'debt' | 'overpayment'
  /** 备注,所有类型可填。 */
  note: string
  /** 信用额度,仅 credit_card 类型有意义。空字符串 = 未填。 */
  credit_limit: string
  /** 账单日(1-31),仅 credit_card。空字符串 / NaN = 未填。 */
  billing_day: string
  /** 还款日(1-31),仅 credit_card。 */
  payment_due_day: string
  /** 账单日当天消费归属('next_cycle' | 'current_cycle'),仅 credit_card。默认 'next_cycle'。 */
  billing_day_rule: CreditBillingDayRule
  /** 开户行,bank_card / credit_card 元信息。 */
  bank_name: string
  brand_icon: string
  /** 卡号后四位,bank_card / credit_card 元信息。 */
  card_last_four: string
  /** 账户隐藏(issue #240)。只在编辑已有账户时通过「隐藏/恢复」切换修改;
   *  新建默认 false。 */
  hidden: boolean
  /** 不计入总资产(BeeCount #651)。 */
  exclude_from_total: boolean
}

/**
 * 切换账户表单类型时的状态同步：
 * - 资产 ↔ 负债跨类转换时，在带符号余额与「正数 + 欠款/溢缴状态」之间无损换算；
 * - 离开 credit_card 时清空信用卡专属字段；
 * - 离开 bank_card / credit_card 时清空银行卡元信息。
 */
export function switchAccountFormType(form: AccountForm, nextType: string): AccountForm {
  const wasLiability = LIABILITY_TYPES.has(form.account_type || '')
  const willBeLiability = LIABILITY_TYPES.has(nextType)
  const next: AccountForm = { ...form, account_type: nextType }

  if (wasLiability !== willBeLiability) {
    const raw = form.initial_balance.trim()
    const num = raw === '' ? Number.NaN : Number(raw)
    if (!wasLiability && willBeLiability) {
      if (Number.isFinite(num)) {
        next.credit_balance_state = num > 0 ? 'overpayment' : 'debt'
        next.initial_balance = formatAmountInput(Math.abs(num), form.currency)
      } else if (!form.editingId) {
        next.credit_balance_state = 'debt'
      }
    } else if (wasLiability && !willBeLiability) {
      if (Number.isFinite(num)) {
        const signed =
          form.credit_balance_state === 'debt'
            ? (num === 0 ? 0 : -Math.abs(num))
            : Math.abs(num)
        next.initial_balance = formatAmountInput(signed, form.currency)
      }
    }
  } else if (!form.editingId && nextType === 'loan' && form.account_type !== 'loan') {
    next.credit_balance_state = 'debt'
  }

  // 离开 credit_card → 清空信用卡专属字段
  if (form.account_type === 'credit_card' && nextType !== 'credit_card') {
    next.credit_limit = ''
    next.billing_day = ''
    next.payment_due_day = ''
    next.billing_day_rule = 'next_cycle'
  }
  // 离开 bank_card / credit_card → 清空银行卡元信息
  const wasBankOrCredit = form.account_type === 'bank_card' || form.account_type === 'credit_card'
  const isBankOrCredit = nextType === 'bank_card' || nextType === 'credit_card'
  if (wasBankOrCredit && !isBankOrCredit) {
    next.bank_name = ''
    next.card_last_four = ''
  }
  return next
}

export type CategoryForm = {
  editingId: string | null
  editingOwnerUserId: string
  name: string
  kind: 'expense' | 'income' | 'transfer'
  level: string
  sort_order: string
  icon: string
  icon_type: string
  custom_icon_path: string
  icon_cloud_file_id: string
  icon_cloud_sha256: string
  parent_name: string
  parent_sync_id: string
}

import { pickRandomTagColor } from './lib/tagColorPalette'

export type BudgetForm = {
  /** 编辑模式 = budget syncId,新建 = null。 */
  editingId: string | null
  /** 'total' / 'category' — 决定要不要展示 category 选择;新建后不可改类型,
   *  改类型走"删一条 + 新建一条"路径,跟 mobile 一致。 */
  type: 'total' | 'category'
  /** 选中的分类 syncId(仅 type='category' 有意义)。 */
  category_id: string
  /** 选中的分类显示名(给 UI 展示当前选中,不传给 server)。 */
  category_name: string
  /** 金额,字符串形式绑 input,提交转 number;<=0 校验失败。 */
  amount: string
  /** 起始日(1-28)。mobile 暂时隐藏 UI 默认 1,web 也跟着默认。 */
  start_day: string
  /** 周期,默认 monthly。 */
  period: 'monthly' | 'weekly' | 'yearly'
}

export type TagForm = {
  editingId: string | null
  editingOwnerUserId: string
  name: string
  color: string
}

export const txDefaults = (): TxForm => ({
  editingId: null,
  editingOwnerUserId: '',
  tx_type: 'expense',
  amount: '',
  happened_at: new Date().toISOString(),
  note: '',
  category_id: '',
  category_name: '',
  category_kind: 'expense',
  account_name: '',
  from_account_name: '',
  to_account_name: '',
  tags: [],
  attachments: [],
  currency: '',
  original_currency: '',
  exclude_from_stats: false,
  exclude_from_budget: false
})

/** 新建时保留可用的手选分类，切换至不同分类字典时不沿用原账本的 ID。 */
export function withDefaultTxCategory(
  form: TxForm, categories: readonly ReadCategory[], preferredId?: string,
): TxForm {
  const kind = form.tx_type
  if (form.editingId || kind === 'transfer' || form.financial_details?.settlement_kind) return form
  if (form.category_id) {
    if (categories.some((row) => row.kind === kind && row.id === form.category_id)) return form
  } else if (form.category_name.trim()) {
    return form
  }
  const preferred = preferredId && categories.find(row =>
    row.kind === kind && row.id === preferredId && row.name.trim())
  const selected = preferred || categoryPickerGroups(categories, kind).topLevels.find(row => row.name.trim())
  if (!selected && !form.category_id) return form
  return {
    ...form,
    category_id: selected?.id ?? '',
    category_name: selected?.name.trim() ?? '',
    category_kind: kind,
  }
}

export const accountDefaults = (): AccountForm => ({
  editingId: null,
  editingOwnerUserId: '',
  name: '',
  account_type: 'cash',
  currency: 'CNY',
  initial_balance: '0',
  credit_balance_state: 'debt',
  note: '',
  credit_limit: '',
  billing_day: '',
  payment_due_day: '',
  billing_day_rule: 'next_cycle',
  bank_name: '',
  brand_icon: '',
  card_last_four: '',
  hidden: false,
  exclude_from_total: false,
})

export const categoryDefaults = (): CategoryForm => ({
  editingId: null,
  editingOwnerUserId: '',
  name: '',
  kind: 'expense',
  level: '1',
  sort_order: '1',
  icon: '',
  icon_type: 'material',
  custom_icon_path: '',
  icon_cloud_file_id: '',
  icon_cloud_sha256: '',
  parent_name: '',
  parent_sync_id: ''
})

export const tagDefaults = (): TagForm => ({
  editingId: null,
  editingOwnerUserId: '',
  name: '',
  // 跟 app 端 TagSeedService.getRandomColor() 一致:每次新建从 20 色调色板
  // 里随机选一个,避免所有用户都默认 #F59E0B 导致全员标签同色。
  color: pickRandomTagColor()
})

export const budgetDefaults = (): BudgetForm => ({
  editingId: null,
  type: 'total',
  category_id: '',
  category_name: '',
  amount: '',
  start_day: '1',
  period: 'monthly',
})
