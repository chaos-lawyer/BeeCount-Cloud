import {
  fetchWorkspaceTransactions,
  fetchCreditAllocations,
  fetchCreditStatements,
  type CreditAllocation,
  type CreditStatementDecision,
  type WorkspaceAccount,
  type WorkspaceTransaction,
} from '@beecount/api-client'
import {
  applyCreditAllocations,
  applyCreditStatementDecision,
  creditStatementDate,
  computeCreditCardStatementFromBalanceAndRecentRows,
  normalizeBillingDayRule,
  resolveLatestCreditBillingCycle,
  type CreditCardStatement,
} from '@beecount/web-features'

export const CREDIT_ALLOCATION_CHANGED = 'beecount:credit-allocation-changed'
const PAGE_LIMIT = 2000
const MAX_PAGES = 5

/**
 * 按 account_sync_id + date_from 拉取信用卡自周期起始以来的工作区交易（跨所有可见账本，
 * 与 `/read/workspace/accounts` 的 balance 口径一致）。
 */
export async function fetchAccountTransactionsSince(
  token: string,
  accountSyncId: string,
  dateFromIso: string,
): Promise<{ items: WorkspaceTransaction[]; truncated: boolean }> {
  const items: WorkspaceTransaction[] = []
  let offset = 0
  let truncated = false

  for (let pageIndex = 0; pageIndex < MAX_PAGES; pageIndex++) {
    const page = await fetchWorkspaceTransactions(token, {
      accountSyncId,
      dateFrom: dateFromIso,
      limit: PAGE_LIMIT,
      offset,
    })
    items.push(...page.items)
    if (items.length >= page.total || page.items.length < PAGE_LIMIT) {
      truncated = false
      break
    }
    offset += page.items.length
    if (pageIndex === MAX_PAGES - 1) {
      truncated = items.length < page.total
    }
  }

  return { items, truncated }
}

function isEligibleCreditCard(account: WorkspaceAccount): boolean {
  if ((account.account_type || '') !== 'credit_card') return false
  const day = account.billing_day
  return typeof day === 'number' && Number.isInteger(day) && day >= 1 && day <= 31
}

/**
 * 为单张信用卡派生本期账单摘要。
 *
 * - 未设账单日时返回 null。新卡即使没有流水，也可以录入实际账单。
 * - 偏好字段 `billing_day_rule` 未同步/未设置时自动回退默认 `'next_cycle'`（计入下期）。
 */
export async function loadCreditCardStatement(
  token: string,
  account: WorkspaceAccount,
  now: Date = new Date(),
  allocations?: CreditAllocation[],
  decisions?: CreditStatementDecision[],
): Promise<CreditCardStatement | null> {
  if (!isEligibleCreditCard(account)) return null

  const initialBalance = account.initial_balance ?? 0
  const currentBalance =
    typeof account.balance === 'number' && Number.isFinite(account.balance)
      ? account.balance
      : initialBalance

  const rule = normalizeBillingDayRule(account.billing_day_rule)
  const cycle = resolveLatestCreditBillingCycle({
    billingDay: account.billing_day!,
    paymentDueDay: account.payment_due_day,
    rule,
    now,
  })

  const since = creditStatementDate(cycle.statementDate)
  // 读取失败不能当作没有用户确认，否则会重复提醒已还清的账单。
  const records = decisions ?? fetchCreditStatements(token, since)
  // 首页的 tx_count 仅统计当前账本。其他账本的还款可能恰好抵消消费，
  // 即使余额等于期初，也要从工作区读取已录入账单的还款。
  const empty = account.tx_count === 0 && Math.abs(currentBalance - initialBalance) < 1e-9 &&
    !(await records).some(entry => entry.account_id === account.id && entry.statement_date === since &&
      entry.rule === rule && entry.amount_minor != null)
  const [{ items, truncated }, actual] = await Promise.all([
    empty ? { items: [], truncated: false } : fetchAccountTransactionsSince(token, account.id, cycle.start.toISOString()),
    records,
  ])

  if (truncated) throw new Error('Incomplete statement history')
  const statement = computeCreditCardStatementFromBalanceAndRecentRows({
    accountSyncId: account.id,
    currentBalance,
    initialBalance,
    accountTxCount: account.tx_count,
    billingDay: account.billing_day,
    paymentDueDay: account.payment_due_day,
    rule: account.billing_day_rule,
    transactionsSinceCycleStart: items,
    allowEmpty: true,
    now,
    truncated,
  })
  if (!statement) return null
  const allocated = statement.payments.length
    ? applyCreditAllocations(statement, allocations ?? await fetchCreditAllocations(token, since))
    : statement
  return applyCreditStatementDecision(allocated, actual)
}

/** 无交易、也未手动录入账单的卡片继续显示总欠款。 */
export function hasCreditBill(statement: CreditCardStatement) {
  return statement.hasHistory || statement.decision?.amount_minor != null || !!statement.decision?.confirmed_paid
}

/**
 * 批量派生列表页信用卡的本期账单摘要。单张卡请求失败不影响其他卡片。
 */
export async function loadCreditCardStatementsBatch(
  token: string,
  accounts: WorkspaceAccount[],
  now: Date = new Date(),
): Promise<Record<string, CreditCardStatement>> {
  const candidates = accounts.filter((a) => !a.hidden && isEligibleCreditCard(a))
  if (candidates.length === 0) return {}

  // Batch the private overrides, not one extra request per visible card.
  const since = creditStatementDate(new Date(now.getFullYear(), now.getMonth() - 1, 1))
  const [allocations, decisions] = await Promise.all([
    fetchCreditAllocations(token, since), fetchCreditStatements(token, since),
  ])
  const settled = await Promise.allSettled(
    candidates.map(async (account) => {
      const statement = await loadCreditCardStatement(token, account, now, allocations, decisions)
      return [account.id, statement] as const
    }),
  )

  const result: Record<string, CreditCardStatement> = {}
  for (const item of settled) {
    if (item.status === 'fulfilled' && item.value[1] && hasCreditBill(item.value[1])) {
      result[item.value[0]] = item.value[1]
    }
  }
  return result
}
