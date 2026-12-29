import type {
  ReadBudget, ReadBudgetUsage, ReadLedger, WorkspaceAccount, WorkspaceCategory, WorkspaceLedgerCounts,
  WorkspaceTag, WorkspaceTransaction,
} from '@beecount/api-client'
import { currentMonthRange } from '@beecount/web-features'
import { splitNet } from '../lib/categoryPosting'
import { adjustAccounts, localReports, money, settledExpense } from './analytics'
import { withSettlements } from './query'

type Tx = WorkspaceTransaction
const DAY_MS = 86_400_000

// ledger-counts 和移动端按 UTC 日历日（含首尾）统计，包含转账及不计收支的记录。
export function localCounts(rows: Tx[]): WorkspaceLedgerCounts {
  const days = new Set<number>()
  let first = Infinity
  for (const row of rows) {
    const time = Date.parse(row.happened_at)
    if (!Number.isFinite(time)) continue
    first = Math.min(first, time)
    days.add(Math.floor(time / DAY_MS))
  }
  return {
    tx_count: rows.length, distinct_days: days.size,
    days_since_first_tx: days.size ? Math.floor(Date.now() / DAY_MS) - Math.floor(first / DAY_MS) + 1 : 0,
    first_tx_at: days.size ? new Date(first).toISOString() : null,
  }
}

// 预算始终跟随当前账本周期，使用浏览器时区（含夏令时），与 fetchReadBudgetUsage 传递的时区一致。
export function localBudgetUsage(
  budgets: ReadBudget[], rows: Tx[], categories: WorkspaceCategory[], ledger: ReadLedger, cached?: ReadBudgetUsage,
): ReadBudgetUsage {
  const { start, end } = currentMonthRange(ledger.month_start_day ?? 1)
  const currency = (ledger.currency || 'CNY').toUpperCase()
  const byCategory = new Map<string, number>()
  let total = 0
  function allocate(id: string, amount: number) {
    byCategory.set(id, (byCategory.get(id) ?? 0) + amount)
  }
  if (budgets.length) {
    for (const row of withSettlements(rows)) {
      if (row.ledger_id !== ledger.ledger_id || row.tx_type !== 'expense' || row.exclude_from_budget) continue
      const time = Date.parse(row.happened_at)
      if (!(time >= start.getTime() && time < end.getTime())) continue
      if (row.native_amount == null && row.currency_code && row.currency_code.toUpperCase() !== currency) continue
      const details = row.financial_details
      if (details?.reimbursable && !details.reimbursement_closed) continue
      const net = settledExpense(row)
      total += net
      if (details?.splits?.length) {
        const parts = splitNet(details.splits, net, row.native_amount ?? row.amount, details.refund_category_id)
        for (const part of parts) allocate(part.id, part.amount)
      } else if (row.category_id) allocate(row.category_id, net)
    }
  }

  // 预算只展开显式关联的直接子类。后端列表已经按预算类型及分类去重。
  const byParent = new Map<string, number>()
  for (const category of categories) {
    const parent = category.parent_sync_id
    if (parent && parent !== category.id) {
      byParent.set(parent, (byParent.get(parent) ?? 0) + (byCategory.get(category.id) ?? 0))
    }
  }
  const items = budgets.map(b => {
    const id = b.category_id
    const used = b.type === 'category' && id ? (byCategory.get(id) ?? 0) + (byParent.get(id) ?? 0) : total
    return { budget_id: b.id, used: Math.abs(money(used)) }
  })
  // 定期账单的未来预留由服务端计算，跨周期或切换时区后不沿用。
  if (!cached?.period_start || !cached.period_end ||
      Date.parse(cached.period_start) !== start.getTime() || Date.parse(cached.period_end) !== end.getTime()) {
    return { items }
  }
  return {
    items, period_start: cached.period_start, period_end: cached.period_end,
    recurring_reserve: cached.recurring_reserve, recurring_reserve_items: cached.recurring_reserve_items,
  }
}

function ledgerTags(tags: WorkspaceTag[], rows: Tx[]) {
  const byName = new Map(tags.map(tag => [tag.name.trim().toLowerCase(), tag.id]))
  const byId = new Map(tags.map(tag => [tag.id, { ...tag, tx_count: 0, income_total: 0, expense_total: 0 }]))
  for (const row of rows) {
    if (row.exclude_from_stats) continue
    const ids = new Set(row.tag_ids?.filter(id => byId.has(id)))
    if (!ids.size) {
      for (const name of row.tags_list) {
        const id = byName.get(name.trim().toLowerCase())
        if (id) ids.add(id)
      }
    }
    for (const id of ids) {
      const tag = byId.get(id)!
      tag.tx_count++
      if (row.tx_type === 'expense') tag.expense_total += row.native_amount ?? row.amount
      if (row.tx_type === 'income') tag.income_total += row.native_amount ?? row.amount
    }
  }
  return [...byId.values()]
}

function ledgerCategories(categories: WorkspaceCategory[], rows: Tx[]) {
  const counts = new Map<string, number>()
  for (const row of rows) {
    const ids = row.financial_details?.splits?.map(part => part.category_id) ?? [row.category_id]
    for (const id of new Set(ids)) {
      if (id) counts.set(id, (counts.get(id) ?? 0) + 1)
    }
  }
  return categories.map(category => ({ ...category, tx_count: counts.get(category.id) ?? 0 }))
}

export function localOverview(
  ledger: ReadLedger, rows: Tx[], params: URLSearchParams, accounts: WorkspaceAccount[],
  tags: WorkspaceTag[], categories: WorkspaceCategory[], budgets: ReadBudget[], usage: ReadBudgetUsage,
) {
  const selected = rows.filter(row => row.ledger_id === ledger.ledger_id)
  const tz_offset_minutes = params.get('tz_offset_minutes') ?? '0'
  const [year_expense, year_income, month_expense, all_expense] = localReports(selected, ledger, [
    new URLSearchParams({ scope: 'year', metric: 'expense', tz_offset_minutes }),
    new URLSearchParams({ scope: 'year', metric: 'income', tz_offset_minutes }),
    new URLSearchParams({ scope: 'month', period: params.get('period') ?? '', tz_offset_minutes }),
    new URLSearchParams({ scope: 'all', tz_offset_minutes }),
  ], categories)
  // 账户余额跨账本，笔数及收支只统计选中账本。
  const blank = accounts.map(account => ({ ...account, tx_count: 0, income_total: 0, expense_total: 0 }))
  const scoped = adjustAccounts(blank, [], selected).map((account, i) => ({
    ...account, balance: accounts[i].balance,
  }))
  return {
    year_expense, year_income, month_expense, all_expense, ledger_counts: localCounts(selected),
    accounts: scoped, tags: ledgerTags(tags, selected), categories: ledgerCategories(categories, selected),
    budgets, budget_usage: usage,
  }
}
