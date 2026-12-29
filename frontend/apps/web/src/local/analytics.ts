import type {
  ReadLedger, WorkspaceAccount, WorkspaceAnalytics, WorkspaceAnalyticsCategoryRank,
  WorkspaceAnalyticsSeriesItem, WorkspaceAnalyticsSubCategoryRank, WorkspaceCategory, WorkspaceTransaction,
} from '@beecount/api-client'
import { splitNet } from '../lib/categoryPosting'
import { calendarPeriod, categoryIndex, enabled, withSettlements } from './query'

type Tx = WorkspaceTransaction
type Series = WorkspaceAnalyticsSeriesItem
type Rank = WorkspaceAnalyticsCategoryRank
type SubRank = WorkspaceAnalyticsSubCategoryRank
type ExpensesByMonth = Map<string, Map<string, number>>

export function settledExpense(row: Tx) {
  const gross = row.native_amount ?? row.amount
  if (!row.settlement_totals || row.amount <= 0) return gross
  const paid = row.settlement_totals.refund_minor + row.settlement_totals.reimbursement_minor
  return Math.max(0, row.amount - paid / 100) * (gross / row.amount)
}

// 与 services/reporting.py 一致。统计使用记账时折算的金额，转账只贡献手续费。
function reporting(row: Tx) {
  const details = row.financial_details
  const gross = row.native_amount ?? row.amount
  const fee = row.tx_type === 'transfer' ? (details?.fee_minor ?? 0) / 100 : 0
  const kind = fee > 0 ? 'expense' : row.tx_type
  const receipt = Boolean(details?.original_transaction_id)
  const excess = row.settlement_excess_native ?? 0
  const included = (receipt ? excess > 0 : !row.exclude_from_stats) &&
    !(details?.reimbursable && !details.reimbursement_closed)
  let amount = gross
  if (fee > 0) amount = fee * (row.amount ? gross / row.amount : 1)
  else if (receipt) amount = excess
  else if (row.tx_type === 'expense') amount = settledExpense(row)
  return { kind, gross, amount, included, fee }
}

function compareRank(a: SubRank, b: SubRank) {
  return b.total - a.total || (a.category_name < b.category_name ? -1 : a.category_name === b.category_name ? 0 : 1)
}

function categoryRanks(categories: WorkspaceCategory[], metric: string, year: boolean) {
  const index = categoryIndex(categories)
  const ranks = new Map<string, { rank: Required<Rank>; subs: Map<string, SubRank> }>()
  const byMonth: ExpensesByMonth = new Map()

  function add(row: Tx, bucket: string, report: ReturnType<typeof reporting>) {
    const { kind, amount, gross, fee } = report
    if (kind !== metric && !(year && kind === 'expense')) return
    const details = row.financial_details
    const parts = kind === 'expense' && details?.splits?.length
      ? splitNet(details.splits, amount, gross, details.refund_category_id)
      : [{ id: fee ? null : row.category_id, name: fee ? '手续费' : row.category_name, amount }]
    const counted = new Set<string>()
    for (const part of parts) {
      const category = index.resolve(part.id, part.name, fee ? kind : row.category_kind || kind)
      const parent = category ? index.parents.get(category.id) : undefined
      const root = parent ?? category
      const id = root?.id || part.id || null
      const name = (root?.name ?? part.name)?.trim() || 'Uncategorized'
      if (year && kind === 'expense') {
        const month = byMonth.get(bucket) ?? new Map<string, number>()
        month.set(name, (month.get(name) ?? 0) + part.amount)
        byMonth.set(bucket, month)
      }
      if (kind !== metric) continue
      const key = id ?? 'name:' + name
      let entry = ranks.get(key)
      if (!entry) {
        entry = {
          rank: {
            category_id: id, category_name: name, total: 0, tx_count: 0, direct_total: 0,
            direct_tx_count: 0, sub_categories: [],
          },
          subs: new Map(),
        }
        ranks.set(key, entry)
      }
      const { rank, subs } = entry
      rank.total += part.amount
      // 一笔拆分到同一父级下的多个子分类，父级只计一笔。
      if (!counted.has(key)) rank.tx_count++
      counted.add(key)
      if (category && parent) {
        const sub = subs.get(category.id) ?? {
          category_id: category.id, category_name: category.name.trim() || 'Uncategorized', total: 0, tx_count: 0,
        }
        sub.total += part.amount
        sub.tx_count++
        subs.set(category.id, sub)
      } else {
        rank.direct_total += part.amount
        rank.direct_tx_count++
      }
    }
  }
  function sorted() {
    const result: Rank[] = []
    for (const { rank, subs } of ranks.values()) {
      if (rank.total <= 0) continue
      rank.sub_categories = [...subs.values()].filter(sub => sub.total > 0).sort(compareRank)
      result.push(rank)
    }
    return result.sort(compareRank)
  }
  return { add, sorted, byMonth }
}

function median(numbers: number[]) {
  const sorted = numbers.sort((a, b) => a - b)
  return (sorted[Math.floor((sorted.length - 1) / 2)] + sorted[Math.floor(sorted.length / 2)]) / 2
}

function anomalies(series: Series[], byMonth: ExpensesByMonth): WorkspaceAnalytics['anomaly_months'] {
  const occurred = series.filter(slot => slot.expense > 0)
  if (occurred.length < 3) return []
  const baseline = median(occurred.map(slot => slot.expense))
  return occurred.filter(slot => slot.expense > baseline * 1.2 && slot.expense - baseline > 200)
    .sort((a, b) => b.expense - a.expense)
    .map(({ bucket, expense }) => {
      const others = occurred.filter(slot => slot.bucket !== bucket)
      const factors = [...(byMonth.get(bucket) ?? [])].map(([category_name, amount]) => {
        const median_others = median(others.map(slot => byMonth.get(slot.bucket)?.get(category_name) ?? 0))
        return { category_name, amount, median_others, multiplier: median_others ? amount / median_others : null }
      })
      const top_attributions = factors.filter(f => f.amount > f.median_others)
        .sort((a, b) => (b.amount - b.median_others) - (a.amount - a.median_others)).slice(0, 2)
      return { bucket, expense, baseline, deviation_pct: (expense - baseline) / baseline, top_attributions }
    })
}

function reportAccumulator(ledger: ReadLedger, params: URLSearchParams, categories: WorkspaceCategory[]) {
  const scopeParam = params.get('scope')
  const scope = scopeParam === 'year' || scopeParam === 'all' ? scopeParam : 'month'
  const metricParam = params.get('metric')
  const metric = metricParam === 'income' || metricParam === 'balance' ? metricParam : 'expense'
  const natural = enabled(params.get('natural_month'))
  const range = calendarPeriod(scope, params.get('period'), Number(params.get('tz_offset_minutes')),
    natural ? 1 : ledger.month_start_day)
  const currency = (ledger.currency || 'CNY').toUpperCase()
  const ranks = categoryRanks(categories, metric, scope === 'year')
  const slots = new Map<string, Required<Series>>()
  const recordedDays = new Set<string>()
  const reportedDays = new Set<string>()
  let first = Infinity
  let last = -Infinity
  let recorded = 0
  let count = 0
  let income = 0
  let expense = 0

  function add(row: Tx, time: number, report: ReturnType<typeof reporting>) {
    if (time < range.start || time >= range.end) return
    const day = range.localDay(time)
    recordedDays.add(day)
    recorded++
    // 自然月日历需要展示当天所有记录，即使这些记录都不计入统计。
    if (!report.included && !(scope === 'month' && natural)) return
    const bucket = scope === 'month' ? day : range.bucket(time)
    const slot = slots.get(bucket) ?? {
      bucket, expense: 0, income: 0, balance: 0, tx_count: 0, pending_conversion_count: 0,
    }
    slots.set(bucket, slot)
    slot.tx_count++
    if (!report.included) return
    if (row.currency_code && row.native_amount == null && row.currency_code.toUpperCase() !== currency &&
        report.kind !== 'transfer') {
      slot.pending_conversion_count++
      return
    }
    count++
    reportedDays.add(day)
    first = Math.min(first, time)
    last = Math.max(last, time)
    if (report.kind === 'income') {
      income += report.amount
      slot.income += report.amount
    } else if (report.kind === 'expense') {
      expense += report.amount
      slot.expense += report.amount
    } else return
    slot.balance = slot.income - slot.expense
    ranks.add(row, bucket, report)
  }

  function result(): WorkspaceAnalytics {
    const series = [...slots.values()].sort((a, b) => a.bucket.localeCompare(b.bucket))
    const timestamp = (time: number) => Number.isFinite(time) ? new Date(time).toISOString() : null
    return {
      summary: {
        transaction_count: count, recorded_count: recorded, recorded_days: recordedDays.size,
        income_total: income, expense_total: expense, balance: income - expense,
        distinct_days: reportedDays.size, first_tx_at: timestamp(first), last_tx_at: timestamp(last),
      },
      series, category_ranks: ranks.sorted(),
      anomaly_months: scope === 'year' ? anomalies(series, ranks.byMonth) : [],
      range: {
        scope, metric, period: range.period, start_at: timestamp(range.start), end_at: timestamp(range.end - 1000),
      },
    }
  }
  return { add, result }
}

// 首页同时展示月、年和累计数据。只遍历一次完整快照，复用结算、金额和时间解析结果。
export function localReports(
  rows: Tx[], ledger: ReadLedger, requests: URLSearchParams[], categories: WorkspaceCategory[],
): WorkspaceAnalytics[] {
  const reports = requests.map(params => reportAccumulator(ledger, params, categories))
  for (const row of withSettlements(rows)) {
    if (row.ledger_id !== ledger.ledger_id) continue
    const time = Date.parse(row.happened_at)
    if (!Number.isFinite(time)) continue
    const values = reporting(row)
    for (const report of reports) report.add(row, time, values)
  }
  return reports.map(report => report.result())
}

export function localAnalytics(
  rows: Tx[], ledger: ReadLedger, params: URLSearchParams, categories: WorkspaceCategory[],
): WorkspaceAnalytics {
  return localReports(rows, ledger, [params], categories)[0]
}

// 与 money.round_currency_amount 一致，所有币种保留两位小数，半分远离零。
const moneyFormat = new Intl.NumberFormat('en-US', { useGrouping: false, maximumFractionDigits: 2 })
export const money = (value: number) => Number(moneyFormat.format(value)) || 0

// 账户汇总跨账本、按原币计入全部资金变动。这里只冲销修改前的流水并补入修改后的流水。
export function adjustAccounts(accounts: WorkspaceAccount[], before: Tx[], after: Tx[]): WorkspaceAccount[] {
  const changes = new Map<string, { count: number; balance: number; income: number; expense: number }>()
  function apply(row: Tx, sign: number) {
    function post(id: string | null | undefined, movement: number) {
      if (!id) return
      const delta = changes.get(id) ?? { count: 0, balance: 0, income: 0, expense: 0 }
      delta.count += sign
      delta.balance += sign * movement
      if (row.tx_type === 'income') delta.income += sign * row.amount
      if (row.tx_type === 'expense') delta.expense += sign * row.amount
      changes.set(id, delta)
    }
    if (row.tx_type === 'transfer') {
      const details = row.financial_details
      const debit = row.amount + ((details?.fee_minor ?? 0) - (details?.discount_minor ?? 0)) / 100
      post(row.from_account_id, -debit)
      post(row.to_account_id, row.amount)
    } else post(row.account_id, row.tx_type === 'income' ? row.amount : -row.amount)
  }
  for (const row of before) apply(row, -1)
  for (const row of after) apply(row, 1)
  return accounts.map(account => {
    const delta = changes.get(account.id)
    if (!delta) return account
    return {
      ...account,
      tx_count: (account.tx_count ?? 0) + delta.count,
      balance: money((account.balance ?? account.initial_balance ?? 0) + delta.balance),
      income_total: money((account.income_total ?? 0) + delta.income),
      expense_total: money((account.expense_total ?? 0) + delta.expense),
    }
  })
}
