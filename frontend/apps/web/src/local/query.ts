import type {
  AnalyticsScope, ReadAccount, ReadLedger, ReimbursementReceipt, TxPayload, WorkspaceCategory, WorkspaceTransaction,
  WorkspaceTransactionPage,
} from '@beecount/api-client'

type Tx = WorkspaceTransaction
type Category = WorkspaceCategory

// 账期按起始月命名。使用固定偏移后的 UTC 日期，避免浏览器时区或夏令时改变查询边界。
export function calendarPeriod(
  scope: AnalyticsScope, period: string | null, offsetMinutes: number, startDay = 1, now = new Date(),
) {
  const day = Math.min(28, Math.max(1, startDay || 1))
  const shift = offsetMinutes * 60_000
  const localDay = (time: number) => new Date(time + shift).toISOString().slice(0, 10)
  const monthKey = (time: number) => {
    const date = new Date(time + shift)
    if (date.getUTCDate() < day) date.setUTCDate(0)
    return date.toISOString().slice(0, 7)
  }
  if (scope === 'all') return { start: -Infinity, end: Infinity, period: null, localDay, bucket: monthKey }

  const monthly = scope === 'month'
  const target = period?.trim() || monthKey(now.getTime()).slice(0, monthly ? 7 : 4)
  const [year, month = 1] = target.split('-').map(Number)
  const start = Date.UTC(year, month - 1, day) - shift
  const end = Date.UTC(year, month - 1 + (monthly ? 1 : 12), day) - shift
  return {
    start, end, period: localDay(start).slice(0, monthly ? 7 : 4), localDay,
    bucket: monthly ? localDay : monthKey,
  }
}

// 分类字典属于账本所有者。旧数据只有名字时，二级分类必须能唯一定位同类父级。
export function categoryIndex(categories: Category[]) {
  const byId = new Map(categories.map(c => [c.id, c]))
  const byName = new Map<string, Category[]>()
  for (const c of categories) {
    const name = c.name.trim()
    if (!name) continue
    const list = byName.get(name) ?? []
    list.push(c)
    byName.set(name, list)
  }
  const parents = new Map<string, Category>()
  for (const c of categories) {
    if (c.level !== 2) continue
    const parent = byId.get(c.parent_sync_id?.trim() ?? '')
    if (parent && (parent.level ?? 1) === 1 && parent.kind === c.kind) {
      parents.set(c.id, parent)
      continue
    }
    const roots = byName.get(c.parent_name?.trim() ?? '')?.filter(p =>
      (p.level ?? 1) === 1 && p.kind === c.kind && !p.parent_sync_id?.trim())
    if (roots?.length === 1) parents.set(c.id, roots[0])
  }
  function resolve(id: string | null | undefined, name: string | null, kind: string) {
    if (id?.trim()) return byId.get(id.trim())
    const matches = byName.get(name?.trim() ?? '')
    return matches?.find(c => c.kind === kind) ?? (matches?.length === 1 ? matches[0] : undefined)
  }
  return { parents, resolve }
}

function categoryPredicate(categories: Category[], selected: string, expand: boolean) {
  const ids = new Set([selected])
  if (expand) {
    for (const [id, parent] of categoryIndex(categories).parents) {
      if (parent.id === selected) ids.add(id)
    }
  }
  const legacy = categories.filter(c => ids.has(c.id))
  return (row: Tx) => {
    const splits = row.financial_details?.splits
    if (splits) return splits.some(part => ids.has(part.category_id))
    if (row.category_id != null) return ids.has(row.category_id)
    return legacy.some(c => c.name === row.category_name && c.kind === (row.category_kind ?? row.tx_type))
  }
}

function compare(a: string, b: string) {
  return a < b ? -1 : a === b ? 0 : 1
}

// 退款和报销可能跨账期，必须在完整流水上按时间和 ID 分摊，再筛选、分页。
// 重建两个方向的引用，避免离线修改 / 删除后继续显示同步快照里的旧金额。
export function withSettlements(rows: Tx[]): Tx[] {
  const key = (row: Tx, id: string) => row.ledger_id + '\0' + id
  const receipts = new Map<string, Tx[]>()
  for (const row of rows) {
    const origin = row.financial_details?.original_transaction_id
    if (!origin) continue
    const id = key(row, origin)
    const list = receipts.get(id) ?? []
    list.push(row)
    receipts.set(id, list)
  }
  const expenses = new Map<string, Tx>()
  const patches = new Map<Tx, Partial<Tx>>()
  for (const row of rows) {
    if (row.tx_type !== 'expense') continue
    if (receipts.size && receipts.has(key(row, row.id))) expenses.set(key(row, row.id), row)
    else if (row.settlement_totals) patches.set(row, { settlement_totals: null })
  }
  for (const [id, list] of receipts) {
    const expense = expenses.get(id)
    const original = expense ? {
      id: expense.id, amount: expense.amount, happened_at: expense.happened_at,
      category_name: expense.category_name, account_name: expense.account_name,
      note: expense.note, currency_code: expense.currency_code,
    } : null
    const totals = { refund_minor: 0, reimbursement_minor: 0 }
    let remaining = Math.round((expense?.amount ?? 0) * 100)
    list.sort((a, b) => Date.parse(a.happened_at) - Date.parse(b.happened_at) || compare(a.id, b.id))
    for (const row of list) {
      const amount = Math.round(row.amount * 100)
      if (row.financial_details?.settlement_kind === 'refund') totals.refund_minor += amount
      else totals.reimbursement_minor += amount
      const excess = Math.max(0, amount - remaining)
      remaining = Math.max(0, remaining - amount)
      patches.set(row, {
        settlement_original: original,
        settlement_excess_native: amount ? excess / amount * (row.native_amount ?? row.amount) : 0,
      })
    }
    if (expense) patches.set(expense, { settlement_totals: totals })
  }
  return patches.size ? rows.map(row => patches.has(row) ? { ...row, ...patches.get(row) } : row) : rows
}

function receiptGroupKey(row: Tx, currency: string) {
  const d = row.financial_details
  if (d?.settlement_kind !== 'reimbursement_receipt' || !d.original_transaction_id) return
  const batch = d.reimbursement_batch_id
  if (batch == null && !row.account_id) return
  return JSON.stringify([
    row.ledger_id, (row.currency_code ?? currency).toUpperCase(),
    batch ?? [row.account_id, Math.floor(Date.parse(row.happened_at) / 1000)],
  ])
}

function ambiguousReceipts(group: Tx[]) {
  // 旧数据同一秒内重复报销同一原单，不能推定为一批。
  return group[0].financial_details?.reimbursement_batch_id == null &&
    new Set(group.map(row => row.financial_details?.original_transaction_id)).size !== group.length
}

/** 查询完整账本，而非当前筛选后的汇总行。副本缺少版本或原单时交给服务端核对。 */
export function localReimbursementBatch(rows: Tx[], receiptId: string, currency: string, changeId?: number): ReimbursementReceipt[] | undefined {
  const receipt = rows.find(row => row.id === receiptId)
  if (!receipt || receipt.financial_details?.settlement_kind !== 'reimbursement_receipt') return
  const key = receiptGroupKey(receipt, currency)
  if (!key) return []
  const batchId = receipt.financial_details.reimbursement_batch_id
  const member = (row: Tx) => batchId != null
    ? row.financial_details?.reimbursement_batch_id === batchId && row.financial_details.settlement_kind === 'reimbursement_receipt'
    : receiptGroupKey(row, currency) === key
  const ids = new Set(rows.filter(member).map(row => row.financial_details?.original_transaction_id))
  if (!ids.size || ids.has(undefined)) return
  const linked = withSettlements(rows.filter(row => ids.has(row.id) || ids.has(row.financial_details?.original_transaction_id)))
  const group = linked.filter(member)
  if (!group.length || ambiguousReceipts(group)) return []
  const originals = new Map(linked.filter(row => row.settlement_totals).map(row => [row.id, row]))
  const result: ReimbursementReceipt[] = []
  for (const row of group) {
    const original = originals.get(row.financial_details!.original_transaction_id!)
    const totals = original?.settlement_totals
    if (row.revision == null || !original?.financial_details?.reimbursable || !totals ||
        (original.currency_code || currency).toUpperCase() !== (row.currency_code || currency).toUpperCase()) return
    const remaining = Math.round(original.amount * 100) - totals.refund_minor - totals.reimbursement_minor + Math.round(row.amount * 100)
    result.push({ ...row, last_change_id: changeId ?? row.last_change_id, remaining_minor: Math.max(0, remaining) })
  }
  return result.sort((a, b) => Date.parse(b.happened_at) - Date.parse(a.happened_at) || b.tx_index - a.tx_index || compare(b.id, a.id))
}

function groupReceipts(rows: Tx[], currency: string) {
  const groups = new Map<string, Tx[]>()
  for (const row of rows) {
    const key = receiptGroupKey(row, currency)
    if (!key) continue
    const group = groups.get(key) ?? []
    group.push(row)
    groups.set(key, group)
  }
  const hidden = new Set<Tx>()
  const leaders = new Map<Tx, Tx[]>()
  for (const group of groups.values()) {
    if (group.length < 2 || ambiguousReceipts(group)) continue
    leaders.set(group[0], group)
    for (const row of group.slice(1)) hidden.add(row)
  }
  return rows.filter(row => !hidden.has(row)).map(row =>
    leaders.has(row) ? { ...row, reimbursement_group: leaders.get(row) } : row)
}

function matchesReimbursement(row: Tx, view: string) {
  const details = row.financial_details
  if (view === 'receipts') return row.tx_type === 'income' && details?.settlement_kind === 'reimbursement_receipt'
  if (row.tx_type !== 'expense' || !details?.reimbursable) return false
  const totals = row.settlement_totals
  const received = (totals?.refund_minor ?? 0) + (totals?.reimbursement_minor ?? 0)
  const closed = details.reimbursement_closed || received >= Math.round(row.amount * 100)
  return view === 'closed' ? closed : !closed
}

export function enabled(value: string | null, fallback = false) {
  return value == null ? fallback : ['1', 'true', 'yes', 'on'].includes(value.toLowerCase())
}

// 对齐服务端 ILIKE '%...%'。将 % 分成有序片段，避免多个通配符造成正则回溯。
function contains(pattern: string | null) {
  if (!pattern) return null
  const lower = pattern.toLowerCase()
  if (!/[%_]/.test(lower)) return (value: string | null) => value?.toLowerCase().includes(lower)
  const parts = lower.split('%').filter(Boolean).map(part =>
    new RegExp(part.replace(/[.*+?^$()|[\]{}\\]/g, '\\$&').replace(/_/g, '.'), 'su'))
  return (value: string | null) => {
    if (value == null) return false
    let rest = value.toLowerCase()
    for (const part of parts) {
      const match = part.exec(rest)
      if (!match) return false
      rest = rest.slice(match.index + match[0].length)
    }
    return true
  }
}

export function queryTransactions(
  rows: Tx[], params: URLSearchParams, categories: Category[],
  options: { ledger?: ReadLedger; accounts?: ReadAccount[]; now?: Date } = {},
): WorkspaceTransactionPage {
  const get = (key: string) => params.get(key)
  const ledger = get('ledger_id')
  const type = get('tx_type')
  const tx = get('tx_sync_id')
  const tag = get('tag_sync_id')
  const account = get('account_sync_id')
  const accountName = contains(get('account_name'))
  const text = contains(get('q'))
  const category = get('category_sync_id')
  const matchesCategory = category && categoryPredicate(categories, category,
    enabled(get('include_children'), true) && !enabled(get('direct_only')))
  const min = Number(get('amount_min') ?? -Infinity)
  const max = Number(get('amount_max') ?? Infinity)
  const from = Date.parse(get('date_from') || get('start_at') || '')
  const to = Date.parse(get('date_to') || '')
  const end = Date.parse(get('end_at') || '') // /ledgers 使用闭区间，/workspace 的 date_to 不包含结束时刻。
  const review = get('review')
  const reimbursement = review === 'pending' ? review : get('reimbursement')
  const reviewPeriod = review === 'unclassified' || review === 'unattached_card'
    ? calendarPeriod('month', null, Number(get('review_offset')),
      review === 'unattached_card' ? options.ledger?.month_start_day : 1, options.now)
    : null
  const cards = new Set(options.accounts?.filter(a => a.account_type === 'credit_card').map(a => a.id))
  const matches: { row: Tx; time: number }[] = []
  for (const row of withSettlements(rows)) {
    if ((ledger && row.ledger_id !== ledger) || (type && row.tx_type !== type) || (tx && row.id !== tx)) continue
    if (row.amount < min || row.amount > max || (tag && !row.tag_ids?.includes(tag))) continue
    if (account && ![row.account_id, row.from_account_id, row.to_account_id].includes(account)) continue
    if (matchesCategory && !matchesCategory(row)) continue
    if (accountName || text) {
      const names = [row.account_name, row.from_account_name, row.to_account_name]
      if (accountName && !names.some(accountName)) continue
      if (text && ![...names, row.note, row.category_name, row.tags].some(text)) continue
    }
    if (reimbursement && !matchesReimbursement(row, reimbursement)) continue
    const time = Date.parse(row.happened_at)
    if (time < from || time >= to || time > end) continue
    if (reviewPeriod && (time < reviewPeriod.start || time >= reviewPeriod.end)) continue
    if (review === 'unclassified' && (row.tx_type === 'transfer' || row.category_id || row.category_name ||
        row.financial_details?.original_transaction_id || row.financial_details?.splits)) continue
    if (review === 'unattached_card' && (row.tx_type !== 'expense' || !row.account_id ||
        !cards.has(row.account_id) || row.attachments?.length)) continue
    matches.push({ row, time })
  }
  matches.sort((a, b) => b.time - a.time || b.row.tx_index - a.row.tx_index ||
    compare(a.row.ledger_id, b.row.ledger_id) || compare(b.row.id, a.row.id))
  const sorted = matches.map(m => m.row)
  const visible = enabled(get('group_reimbursements')) ? groupReceipts(sorted, options.ledger?.currency ?? '') : sorted
  const limit = Math.max(1, Math.min(2000, Number(get('limit') ?? 20)))
  const offset = Math.max(0, Number(get('offset')))
  return { items: visible.slice(offset, offset + limit), total: visible.length, limit, offset }
}

function unique(values: string[] | null | undefined) {
  return [...new Set(values?.map(value => value.trim()).filter(Boolean))]
}

// 仅投影用户提交的数据，保留服务端版本号供下一次条件写入。amount 已是实际入账金额。
export function projectTransaction(
  ledger: ReadLedger, userId: string, id: string, payload: Partial<TxPayload>, previous?: Tx,
): Tx {
  const type = payload.tx_type ?? previous?.tx_type ?? 'expense'
  const transfer = type === 'transfer'
  const amount = payload.amount ?? previous?.amount ?? 0
  const happenedAt = payload.happened_at ?? previous?.happened_at
  if (!happenedAt) throw new Error('缺少交易时间')
  let native = previous?.native_amount ?? null
  if (previous && native != null && amount !== previous.amount) {
    native = previous.amount ? native / previous.amount * amount : amount
  }
  let details = payload.financial_details === undefined ? previous?.financial_details : payload.financial_details
  if (!previous && details?.settlement_kind === 'reimbursement_receipt' && !details.reimbursement_batch_id) {
    details = { ...details, reimbursement_batch_id: id }
  }
  const linked = Boolean(details?.settlement_kind)
  const replaceTags = payload.tags !== undefined || payload.tag_ids !== undefined
  const tags = replaceTags ? unique(typeof payload.tags === 'string' ? payload.tags.split(',') : payload.tags)
    : previous?.tags_list ?? []
  function field(key: 'note' | 'category_name' | 'category_kind' | 'category_id' |
    'account_id' | 'account_name' | 'from_account_id' | 'from_account_name' | 'to_account_id' | 'to_account_name') {
    const value = payload[key] === undefined ? previous?.[key] : payload[key]
    return value?.trim() ? value : null
  }
  const sameEditor = previous?.last_edited_by_user_id === userId
  return {
    ...previous, id, ledger_id: ledger.ledger_id, ledger_name: ledger.ledger_name,
    tx_index: previous?.tx_index ?? 0, last_change_id: previous?.last_change_id ?? 0,
    created_by_user_id: previous ? previous.created_by_user_id : userId,
    created_by_email: previous?.created_by_email ?? null,
    last_edited_by_user_id: userId,
    last_edited_by_email: sameEditor ? previous.last_edited_by_email : null,
    last_edited_by_display_name: sameEditor ? previous.last_edited_by_display_name : null,
    last_edited_by_avatar_url: sameEditor ? previous.last_edited_by_avatar_url : null,
    last_edited_by_avatar_version: sameEditor ? previous.last_edited_by_avatar_version : null,
    tx_type: type, amount, happened_at: happenedAt,
    native_amount: payload.native_amount ?? native,
    currency_code: payload.currency_code?.toUpperCase() ?? previous?.currency_code ?? null,
    note: field('note'), category_id: field('category_id'), category_name: field('category_name'),
    category_kind: field('category_kind'),
    account_id: transfer ? null : field('account_id'), account_name: transfer ? null : field('account_name'),
    from_account_id: transfer ? field('from_account_id') : null, from_account_name: transfer ? field('from_account_name') : null,
    to_account_id: transfer ? field('to_account_id') : null, to_account_name: transfer ? field('to_account_name') : null,
    to_account_type: transfer && field('to_account_id') === previous?.to_account_id ? previous?.to_account_type : undefined,
    attachments: payload.attachments === undefined ? previous?.attachments ?? null : payload.attachments,
    tags: tags.join(',') || null, tags_list: tags, tag_ids: replaceTags ? unique(payload.tag_ids) : previous?.tag_ids ?? [],
    financial_details: details ?? null, reimbursement_group: null,
    settlement_original: linked ? previous?.settlement_original : null,
    settlement_excess_native: linked ? previous?.settlement_excess_native : null,
    settlement_totals: type === 'expense' ? previous?.settlement_totals : null,
    exclude_from_stats: linked || (payload.exclude_from_stats ?? previous?.exclude_from_stats ?? false),
    exclude_from_budget: linked || (payload.exclude_from_budget ?? previous?.exclude_from_budget ?? false),
  }
}
