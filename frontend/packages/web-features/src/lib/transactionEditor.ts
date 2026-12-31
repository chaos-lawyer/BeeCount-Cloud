import type { ReadAccount, ReadCategory, ReadTag, ReadTransaction } from '@beecount/api-client'
import { defaultFinancialDetails, financialAmounts, financialInputAmount, txDefaults, type TxForm } from '../forms'
import { isRepayment } from './transactionRepayment'
import { isoToDatetimeLocal } from './transactionTime'

/** A linked payment or settlement must never create a second linked record. */
export function canRecordAgain(form: TxForm): boolean {
  return !form.editingId && !form.financial_details?.settlement_kind && !form.financial_details?.debt_origin_id
}

/** Carry over only repeatable choices, never line-specific data or an edit identity. */
export function nextTransactionDraft(saved: TxForm): TxForm {
  const fresh = txDefaults()
  const previousDay = isoToDatetimeLocal(saved.happened_at).slice(0, 10)
  const today = isoToDatetimeLocal(fresh.happened_at).slice(0, 10)
  const common = {
    ...fresh,
    tx_type: saved.tx_type,
    category_kind: saved.tx_type,
    currency: saved.currency,
    happened_at: previousDay && previousDay < today ? saved.happened_at : fresh.happened_at,
  }
  return saved.tx_type === 'transfer' ? {
    ...common,
    from_account_id: saved.from_account_id,
    from_account_name: saved.from_account_name,
    to_account_id: saved.to_account_id,
    to_account_name: saved.to_account_name,
    ...(saved.financial_details?.is_repayment != null && !saved.financial_details.debt_kind && {
      financial_details: { ...defaultFinancialDetails, is_repayment: saved.financial_details.is_repayment },
    }),
  } : {
    ...common,
    category_id: saved.categoryPreset ? '' : saved.category_id,
    category_name: saved.categoryPreset ? '' : saved.category_name,
    account_id: saved.account_id,
    account_name: saved.account_name,
  }
}

/** Both the transaction page and the global editor must round-trip the same IDs. */
export function transactionEditDraft(tx: ReadTransaction): TxForm {
  const currency = (tx.currency_code || '').toUpperCase()
  const tags = tx.tags_list?.length ? tx.tags_list : (tx.tags || '').split(',').map((s) => s.trim()).filter(Boolean)
  return {
    editingId: tx.id,
    editingLedgerId: tx.ledger_id || undefined,
    editingRevision: tx.revision,
    editingOwnerUserId: tx.created_by_user_id || '',
    tx_type: tx.tx_type,
    amount: financialInputAmount(tx),
    financial_details: tx.tx_type === 'transfer' && tx.to_account_type && !tx.financial_details?.debt_kind
      ? { ...defaultFinancialDetails, ...tx.financial_details, is_repayment: isRepayment(tx) }
      : tx.financial_details || null,
    happened_at: tx.happened_at,
    note: tx.note || '',
    category_id: tx.category_id || '',
    category_name: tx.category_name || '',
    category_kind: tx.tx_type,
    account_id: tx.account_id || '',
    account_name: tx.account_name || '',
    from_account_id: tx.from_account_id || '',
    from_account_name: tx.from_account_name || '',
    to_account_id: tx.to_account_id || '',
    to_account_name: tx.to_account_name || '',
    currency,
    original_currency: currency,
    tags,
    originalTags: [...tags],
    attachments: Array.isArray(tx.attachments) ? tx.attachments : [],
    exclude_from_stats: Boolean(tx.exclude_from_stats),
    exclude_from_budget: Boolean(tx.exclude_from_budget),
  }
}

/** Copy a regular entry into an unsaved draft. Never reuse the source identity,
 * original exchange-rate snapshot, attachments, or a settlement link. */
export function canCopyTransaction(tx: ReadTransaction): boolean {
  const details = tx.financial_details
  return !tx.reimbursement_group?.length && !details?.debt_kind && !details?.debt_origin_id &&
    !details?.settlement_kind && !details?.original_transaction_id && !details?.reimbursement_batch_id
}

export function copyTransactionDraft(tx: ReadTransaction): TxForm | null {
  if (!canCopyTransaction(tx)) return null
  const source = transactionEditDraft(tx)
  const details = source.financial_details
  return {
    ...nextTransactionDraft(source),
    categoryPreset: true,
    accountSource: 'manual',
    happened_at: txDefaults().happened_at,
    amount: source.amount,
    note: source.note,
    tags: [...source.tags],
    exclude_from_stats: source.exclude_from_stats,
    exclude_from_budget: source.exclude_from_budget,
    financial_details: details ? { ...details, reimbursement_closed: false } : null,
  }
}

function matchReference<T extends { id: string; name: string }>(rows: readonly T[], id: string | undefined, name: string) {
  if (id) return rows.find((row) => row.id === id)
  const key = name.trim().toLowerCase()
  if (!key) return undefined
  const matches = rows.filter((row) => row.name.trim().toLowerCase() === key)
  return matches.length === 1 ? matches[0] : undefined
}

// Resolve a default only for known accounts. Leave unknown legacy targets unmarked.
export function transferRepayment(form: TxForm, accounts: readonly ReadAccount[]) {
  if (form.tx_type !== 'transfer' || form.financial_details?.debt_kind) return undefined
  if (form.financial_details?.is_repayment != null) return form.financial_details.is_repayment
  const to = matchReference(accounts, form.to_account_id, form.to_account_name)
  return to ? isRepayment(form, to.account_type) : undefined
}

export function transactionAmounts(form: TxForm, accounts: readonly ReadAccount[]) {
  const repayment = transferRepayment(form, accounts)
  return financialAmounts(repayment == null ? form : {
    ...form, financial_details: { ...defaultFinancialDetails, ...form.financial_details, is_repayment: repayment },
  })
}

export function transactionLinks(
  form: TxForm,
  accounts: readonly ReadAccount[],
  categories: readonly ReadCategory[],
  tags: readonly ReadTag[],
) {
  const transfer = form.tx_type === 'transfer'
  const account = matchReference(accounts, form.account_id, form.account_name)
  const from = matchReference(accounts, form.from_account_id, form.from_account_name)
  const to = matchReference(accounts, form.to_account_id, form.to_account_name)
  const category = matchReference(
    categories.filter((row) => row.kind === form.tx_type), form.category_id, form.category_name,
  )
  // Omitting both tag fields on an unrelated edit preserves IDs even when a
  // tag is renamed or missing from the current ledger's dictionary.
  const original = form.originalTags
  const unchangedTags = original && original.length === form.tags.length && original.every((name, i) => name === form.tags[i])
  const tagIds = unchangedTags ? [] : form.tags.map((name) => matchReference(tags, undefined, name)?.id).filter((id): id is string => !!id)
  return {
    category_id: transfer ? null : category?.id || form.category_id || null,
    category_name: transfer ? null : (category?.name || form.category_name).trim() || null,
    category_kind: transfer ? null : form.tx_type,
    account_id: transfer ? null : account?.id || form.account_id || null,
    account_name: transfer ? null : (account?.name || form.account_name).trim() || null,
    from_account_id: transfer ? from?.id || form.from_account_id || null : null,
    from_account_name: transfer ? (from?.name || form.from_account_name).trim() || null : null,
    to_account_id: transfer ? to?.id || form.to_account_id || null : null,
    to_account_name: transfer ? (to?.name || form.to_account_name).trim() || null : null,
    ...(!unchangedTags && {
      tags: form.tags.length ? form.tags : null,
      tag_ids: tagIds.length ? tagIds : null,
    }),
  }
}

export type TransactionModeMemory = Partial<Record<TxForm['tx_type'], Pick<TxForm,
  'category_id' | 'category_name' | 'exclude_from_budget' | 'exclude_from_stats' | 'financial_details'
  | 'from_account_id' | 'from_account_name' | 'to_account_id' | 'to_account_name' | 'currency'
>>>

// A manual choice belongs to the destination, even when switching transaction modes.
export function setTransferDestination(
  form: TxForm, account?: Pick<ReadAccount, 'id' | 'name'>,
): TxForm {
  const same = form.to_account_id && account?.id
    ? form.to_account_id === account.id
    : !!account && form.to_account_name === account.name
  const next = { ...form, to_account_id: account?.id || '', to_account_name: account?.name || '' }
  if (!same && form.financial_details?.is_repayment != null) {
    next.financial_details = { ...form.financial_details, is_repayment: undefined }
  }
  return next
}

export function sameTransferAccount(form: TxForm): boolean {
  if (form.from_account_id && form.to_account_id) return form.from_account_id === form.to_account_id
  return !!form.from_account_name && form.from_account_name.trim() === form.to_account_name.trim()
}

/**
 * Keep the common draft across modes. Expense uses the outgoing account and
 * income the incoming account. Never submit the other mode's private fields.
 */
export function switchTransactionMode(
  form: TxForm, next: TxForm['tx_type'], memory: TransactionModeMemory,
): TxForm {
  if (form.tx_type === next || form.financial_details?.settlement_kind || form.financial_details?.debt_origin_id) {
    return form
  }
  memory[form.tx_type] = {
    category_id: form.category_id,
    category_name: form.category_name,
    exclude_from_budget: form.exclude_from_budget,
    exclude_from_stats: form.exclude_from_stats,
    financial_details: form.financial_details,
    from_account_id: form.from_account_id,
    from_account_name: form.from_account_name,
    to_account_id: form.to_account_id,
    to_account_name: form.to_account_name,
    currency: form.currency,
  }
  const previous = memory[next]
  const draft = {
    ...form,
    tx_type: next,
    category_kind: next,
    financial_details: previous?.financial_details ?? null,
  }
  if (next === 'transfer') {
    const outgoing = form.tx_type === 'expense'
    const pair = previous?.currency === form.currency ? previous : undefined
    const transfer = {
      ...draft,
      category_id: '', category_name: '', exclude_from_budget: false, exclude_from_stats: false,
      accountSource: undefined,
      account_name: '', account_id: '',
      from_account_id: outgoing ? form.account_id : pair?.from_account_id,
      from_account_name: outgoing ? form.account_name : pair?.from_account_name || '',
      to_account_id: previous?.to_account_id,
      to_account_name: previous?.to_account_name || '',
    }
    const to = outgoing ? pair?.to_account_name : form.account_name
    const nextTransfer = setTransferDestination(transfer, to
      ? { id: (outgoing ? pair?.to_account_id : form.account_id) || '', name: to } : undefined)
    if (sameTransferAccount(nextTransfer)) {
      if (outgoing) return setTransferDestination(nextTransfer)
      return { ...nextTransfer, from_account_name: '', from_account_id: '' }
    }
    return nextTransfer
  }
  const fromTransfer = form.tx_type === 'transfer'
  return {
    ...draft,
    category_id: previous?.category_id || '',
    category_name: previous?.category_name || '',
    account_id: fromTransfer ? (next === 'expense' ? form.from_account_id : form.to_account_id) : form.account_id,
    account_name: fromTransfer ? (next === 'expense' ? form.from_account_name : form.to_account_name) : form.account_name,
    from_account_name: '', from_account_id: '', to_account_name: '', to_account_id: '',
    exclude_from_budget: next === 'expense' && Boolean(previous?.exclude_from_budget),
    exclude_from_stats: previous?.exclude_from_stats ?? form.exclude_from_stats,
  }
}

export function swapTransferAccounts(form: TxForm): TxForm {
  return setTransferDestination({
    ...form, from_account_name: form.to_account_name, from_account_id: form.to_account_id,
  }, { id: form.from_account_id || '', name: form.from_account_name })
}
