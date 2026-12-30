import { type ReactNode, useEffect, useId, useMemo, useState } from 'react'
import { AlertTriangle, ChevronDown, Plus } from 'lucide-react'

import {
  Button,
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  EmptyState,
  Input,
  Label,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  useLocale,
  useT
} from '@beecount/ui'

import type { AccountGroups, ReadAccount, SystemAccountGroup } from '@beecount/api-client'

import { Amount } from '../components/Amount'
import { ResourceCardMenu } from '../components/ResourceCardMenu'
import { AmountVisibilityButton, useDialogAmounts } from '../components/AmountVisibility'
import { CurrencySelectorTrigger } from '../components/CurrencySelector'
import type { AccountForm } from '../forms'
import { accountDefaults, accountGroupId, switchAccountFormType } from '../forms'
import {
  accountBalance,
  creditCardAmounts,
  type AssetGroup,
  type AssetSummary,
  computeCurrencySummary,
  isCountedInTotal,
  LIABILITY_TYPES,
  splitByCurrency
} from '../lib/assetAggregation'
import {
  formatCreditCycleRange,
  type CreditCardStatement
} from '../lib/creditCardStatement'
import { useSingleFlight } from '../lib/singleFlight'
import { accountBanks, bankBrandLabel } from '../lib/accountBrands'
import { isValidAccountIcon } from '../lib/accountIcons'
import { AccountGroupIcon, AccountIcon, AccountIconPicker } from '../components/AccountIcon'

export type AssetSection = {
  id: string
  name: string
  preset?: SystemAccountGroup
  icon?: string | null
  rows: ReadAccount[]
  /** 排序时保留隐藏账户的位置，卡片、计数和小计仍然只使用可见账户。 */
  accountSlots?: string[]
  subtotals: AssetGroup['subtotals']
}

type MobileStyleAssetsProps = {
  hideAmounts: boolean
  /** 按币种切分后的汇总(每币种各自 summary + 构成饼图)。单币种时只有 1 条。 */
  byCurrency: CurrencyBucket[]
  /** 资产列表每组直接展示账户卡片，小计按币种拆分。 */
  listGroups: AssetSection[]
  /** 账户隐藏(issue #240):已隐藏的账户原始行,渲染在所有在用分组之后的
   *  「已隐藏」折叠分区里;不参与 byCurrency/listGroups 的分组展示。 */
  hiddenRows: ReadAccount[]
  canManage: boolean
  onEdit: (row: ReadAccount) => void
  onDelete?: (row: ReadAccount) => void
  onAdjustBalance?: (row: ReadAccount) => void
  onNewTransaction?: (row: ReadAccount) => void
  /** 点卡片（非操作按钮）：外层用来打开账户详情。 */
  onClickAccount?: (row: ReadAccount) => void
  /** true 时跳过多币种「每币种一张卡」网格区(折算汇总视图接管了多币种展示);
   *  账户列表等其余内容照常。缺省 false —— 其它调用方零影响。 */
  hideCurrencyCards?: boolean
  /** 账户隐藏(issue #240):底部「已隐藏」分区里,每张隐藏卡的快捷「恢复」
   *  按钮回调(不经编辑弹窗,直接 PATCH hidden=false)。不传则不渲染该按钮。 */
  onRestore?: (row: ReadAccount) => void
  /** 信用卡本期账单派生摘要表(按 account.id 索引),供信用卡卡片展示本期应还与还款倒计时。 */
  creditStatements?: Record<string, CreditCardStatement>
}

/** 资产概览、可折叠的分组和独立的已隐藏账户区域。 */
function MobileStyleAssets({
  hideAmounts,
  byCurrency,
  listGroups,
  hiddenRows,
  canManage,
  onEdit,
  onDelete,
  onAdjustBalance,
  onClickAccount,
  onNewTransaction,
  hideCurrencyCards = false,
  onRestore,
  creditStatements
}: MobileStyleAssetsProps) {
  const t = useT()
  // 多币种页面的分组小计显示币种代码，避免 CNY 和 JPY 等符号相同的币种混淆。
  const multiCurrency = byCurrency.length > 1
  const single = byCurrency[0]
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set())
  const toggle = (id: string) =>
    setCollapsed((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })

  return (
    <div className="space-y-4">
      {/* 第一行的资产概览(单币种 hero+饼图 / 多币种每币种一张卡)。
          hideCurrencyCards=true 时整块跳过 —— 上层资产页统一用「折算汇总卡」
          接管净值/资产负债/构成展示(单币种亦然),这里只展示账户列表,
          避免与汇总卡重复出 hero / 构成。缺省 false 时维持原样(其它调用方零影响)。 */}
      {hideCurrencyCards ? null : multiCurrency ? (
        <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
          {byCurrency.map((entry) => (
            <CurrencyAssetCard key={entry.currency} entry={entry} hideAmounts={hideAmounts} />
          ))}
        </div>
      ) : single ? (
        <div className="grid gap-3 lg:grid-cols-[1.1fr_1fr]">
          <AssetsSummaryHero hideAmounts={hideAmounts} summary={single.summary} currency={single.currency} />
          {!hideAmounts && <AssetsCompositionMini
            groups={single.groups}
            currency={single.currency}
          />}
        </div>
      ) : null}

      <div className="space-y-5">
        {listGroups.map((group) => {
          const isCollapsed = collapsed.has(group.id)
          return (
            <section key={group.id} className="space-y-1">
              <button
                type="button"
                aria-expanded={!isCollapsed}
                onClick={() => toggle(group.id)}
                className="flex min-h-9 w-full flex-wrap items-center justify-between gap-2 rounded-lg py-1 text-left transition-colors hover:bg-muted/60"
              >
                <span className="flex min-w-0 items-center gap-2.5">
                  <AccountGroupIcon preset={group.preset} icon={group.icon} size={22} />
                  <span className="flex min-w-0 flex-wrap items-center gap-1.5">
                    <span className="break-all text-[15px] font-semibold">{group.name}</span>
                    <span className="rounded-full bg-muted px-1.5 py-0.5 text-[11px] font-medium text-muted-foreground">
                      {group.rows.length}
                    </span>
                    {group.rows.some((row) => !isCountedInTotal(row)) ? (
                      <span className="rounded bg-amber-500/15 px-1.5 py-0.5 text-[10px] font-medium text-amber-700 dark:text-amber-300">
                        {t('accounts.excludeFromTotal.groupHasExcluded')}
                      </span>
                    ) : null}
                  </span>
                </span>
                <span className="ml-auto flex min-w-0 max-w-full items-center gap-2 [overflow-wrap:anywhere]">
                  <span className="flex flex-col items-end gap-0.5">
                    {group.subtotals.map(({ currency, value }) => (
                      <span key={currency} className="flex items-baseline gap-1.5">
                        {multiCurrency ? <span className="text-xs text-muted-foreground">{currency}</span> : null}
                        <Amount masked={hideAmounts} value={value} compact={false} size={group.subtotals.length > 1 ? 'md' : 'lg'} bold
                          tone={value < 0 ? 'negative' : 'default'} />
                      </span>
                    ))}
                  </span>
                  <ChevronDown size={16} aria-hidden
                    className={`shrink-0 text-muted-foreground transition-transform ${isCollapsed ? '-rotate-90' : ''}`} />
                </span>
              </button>
              {!isCollapsed ? (
                <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3 2xl:grid-cols-4">
                  {(() => {
                    const positiveTotalsByCurrency = new Map<string, number>()
                    for (const item of group.rows) {
                      const bal = accountBalance(item)
                      if (isCountedInTotal(item) && bal > 0) {
                        const cur = (item.currency || 'CNY').toUpperCase()
                        positiveTotalsByCurrency.set(cur, (positiveTotalsByCurrency.get(cur) ?? 0) + bal)
                      }
                    }
                    return group.rows.map((row) => {
                      const bal = accountBalance(row)
                      const cur = (row.currency || 'CNY').toUpperCase()
                      const curTotal = positiveTotalsByCurrency.get(cur) ?? 0
                      const groupSharePct =
                        isCountedInTotal(row) && !LIABILITY_TYPES.has(row.account_type || '') && bal > 0 && curTotal > 0
                          ? Math.min(100, (bal / curTotal) * 100)
                          : null
                      return (
                        <BankCardTile
                          hideAmounts={hideAmounts}
                          key={row.id}
                          row={row}
                          isLiability={LIABILITY_TYPES.has(row.account_type || '')}
                          groupSharePct={groupSharePct}
                          canManage={canManage}
                          onEdit={() => onEdit(row)}
                          onDelete={onDelete ? () => onDelete(row) : undefined}
                          onAdjustBalance={onAdjustBalance ? () => onAdjustBalance(row) : undefined}
                          onNewTransaction={onNewTransaction ? () => onNewTransaction(row) : undefined}
                          onClick={onClickAccount ? () => onClickAccount(row) : undefined}
                          creditStatement={creditStatements?.[row.id] ?? null}
                        />
                      )
                    })
                  })()}
                </div>
              ) : null}
            </section>
          )
        })}
      </div>

      {/* 账户隐藏(issue #240):所有在用分组之后,「已隐藏」折叠分区(默认折叠)。
          净资产/资产构成(上面的 hero + 饼图)已按 D1 用全量 rows 计算,不受此分区影响。 */}
      <HiddenAccountsSection
        hideAmounts={hideAmounts}
        rows={hiddenRows}
        onDelete={onDelete}
        canManage={canManage}
        onEdit={onEdit}
        onAdjustBalance={onAdjustBalance}
        onRestore={onRestore}
        onClickAccount={onClickAccount}
      />
    </div>
  )
}

/**
 * 「已隐藏」分区 —— 置于所有在用分组之后,默认折叠;分区头露 count + 按币种
 * 小计(对账用,不跨币种相加)。行内弱化展示(降不透明度),点行名进详情看历史,
 * 「恢复」按钮直接 PATCH hidden=false 回到在用分区(不经编辑弹窗)。
 */
function HiddenAccountsSection({
  hideAmounts,
  rows,
  canManage,
  onEdit,
  onDelete,
  onAdjustBalance,
  onRestore,
  onClickAccount
}: {
  hideAmounts: boolean
  rows: ReadAccount[]
  canManage: boolean
  onEdit: (row: ReadAccount) => void
  onDelete?: (row: ReadAccount) => void
  onAdjustBalance?: (row: ReadAccount) => void
  onRestore?: (row: ReadAccount) => void
  onClickAccount?: (row: ReadAccount) => void
}) {
  const t = useT()
  const [collapsed, setCollapsed] = useState(true)

  if (rows.length === 0) return null

  const subtotals = accountSectionTotals(rows)
  const sortedRows = rows.slice().sort((a, b) => a.name.localeCompare(b.name))

  return (
    <div className="overflow-hidden rounded-2xl border border-dashed border-border/50 bg-muted/10">
      <button
        type="button"
        aria-expanded={!collapsed}
        onClick={() => setCollapsed((prev) => !prev)}
        className="flex w-full flex-wrap items-center justify-between gap-3 px-5 py-3 text-left transition-colors hover:bg-muted/20"
      >
        <span className="text-[13px] font-medium text-muted-foreground">
          {t('accounts.hidden.sectionTitle', { count: rows.length })}
          {rows.some((row) => !isCountedInTotal(row)) && (
            <span className="ml-2 text-xs">{t('accounts.excludeFromTotal.groupHasExcluded')}</span>
          )}
        </span>
        <div className="ml-auto flex max-w-full items-center gap-3 [overflow-wrap:anywhere]">
          <div className="flex flex-col items-end gap-0.5">
            {subtotals.map(({ currency: cur, value }) => (
              <Amount
                masked={hideAmounts}
                key={cur}
                value={value}
                compact={false}
                currency={cur}
                showCurrency={subtotals.length > 1}
                size="sm"
                className="text-muted-foreground"
              />
            ))}
          </div>
          <span
            className={`text-lg text-muted-foreground transition-transform ${
              collapsed ? '' : 'rotate-90'
            }`}
            aria-hidden
          >
            ›
          </span>
        </div>
      </button>
      {!collapsed ? (
        <div className="divide-y divide-border/40 border-t border-border/40">
          {sortedRows.map((row) => (
            <div
              key={row.id}
              className="flex flex-wrap items-center justify-between gap-3 px-4 py-2.5 opacity-80 transition-opacity hover:opacity-100"
            >
              <button
                type="button"
                onClick={() => onClickAccount?.(row)}
                className="flex min-w-0 flex-1 items-center gap-2 text-left"
              >
                <AccountIcon type={row.account_type || 'other'} name={row.name} bankName={row.bank_name} brandIcon={row.brand_icon} size={20} />
                <span className="truncate text-sm">{row.name}</span>
                <span className="shrink-0 rounded bg-muted px-1 py-[1px] text-[9px] font-medium uppercase tracking-wide text-muted-foreground">
                  {t('accounts.hidden.badge')}
                </span>
                {!isCountedInTotal(row) ? (
                  <span className="shrink-0 rounded bg-muted px-1 py-[1px] text-[9px] font-medium text-muted-foreground">
                    {t('accounts.excludeFromTotal.badge')}
                  </span>
                ) : null}
              </button>
              <div className="ml-auto flex max-w-full flex-wrap items-center justify-end gap-2">
                <Amount
                  masked={hideAmounts}
                  value={accountBalance(row)}
                  compact={false}
                  currency={row.currency || 'CNY'}
                  size="sm"
                  className="text-muted-foreground [overflow-wrap:anywhere]"
                />
                {canManage && (
                  <ResourceCardMenu
                    name={row.name}
                    onAdjustBalance={onAdjustBalance ? () => onAdjustBalance(row) : undefined}
                    onEdit={() => onEdit(row)}
                    onDelete={onDelete ? () => onDelete(row) : undefined}
                  />
                )}
                {onRestore ? (
                  <button
                    type="button"
                    disabled={!canManage}
                    onClick={() => onRestore(row)}
                    className="rounded-md border border-primary/40 px-2 py-1 text-xs font-medium text-primary hover:bg-primary/10 disabled:pointer-events-none disabled:opacity-40"
                  >
                    {t('accounts.hidden.restore')}
                  </button>
                ) : null}
              </div>
            </div>
          ))}
        </div>
      ) : null}
    </div>
  )
}

/**
 * 资产总览 hero：大号净值 + 资产 / 负债两行。跟 overview 页的 OverviewHero
 * 区别在于不接 period income/expense，只展示 account 聚合后的静态净值。
 */
function AssetsSummaryHero({
  hideAmounts,
  summary,
  currency
}: {
  hideAmounts: boolean
  summary: AssetSummary
  currency: string
}) {
  const t = useT()
  return (
    <div className="rounded-xl border border-border bg-card">
      <div className="p-5">
        <div className="text-xs font-medium text-muted-foreground">
          {t('accounts.netWorth')}
        </div>
        <Amount
          masked={hideAmounts}
          value={summary.netWorth}
          compact={false}
          currency={currency}
          size="2xl"
          bold
          showCurrency
          tone={summary.netWorth < 0 ? 'negative' : 'default'}
          className="mt-1 block tracking-tight [overflow-wrap:anywhere]"
        />
        <div className="mt-4 grid grid-cols-2 gap-3 border-t pt-3">
          <div className="min-w-0 [overflow-wrap:anywhere]">
            <div className="text-xs text-muted-foreground">
              {t('accounts.assets')}
            </div>
            <Amount
              masked={hideAmounts}
              value={summary.assetTotal}
              compact={false}
              currency={currency}
              size="xl"
              bold
              showCurrency
              tone="positive"
              className="mt-0.5 block"
            />
          </div>
          <div className="min-w-0 [overflow-wrap:anywhere]">
            <div className="text-xs text-muted-foreground">
              {t('accounts.liabilities')}
            </div>
            <Amount
              masked={hideAmounts}
              value={Math.abs(summary.liabilityTotal)}
              compact={false}
              currency={currency}
              size="xl"
              bold
              showCurrency
              tone="negative"
              className="mt-0.5 block"
            />
          </div>
        </div>
      </div>
    </div>
  )
}

/**
 * 资产构成迷你饼图：基于分组的 color + subtotal，不引第三方图表库，纯 SVG
 * conic-gradient 做分段圆环 + 左侧 legend。够快、够轻、跟配色系统一致。
 */
export function AssetsCompositionMini({
  groups,
  currency,
  showCurrency = false,
  embedded = false,
  title,
  approx = false
}: {
  groups: AssetGroup[]
  currency: string
  /** 中心总额是否带币种符号(多币种卡内需要,单币种页保持原样不带)。 */
  showCurrency?: boolean
  /** 嵌在币种卡里时去掉自身的边框/卡片底色,避免双层卡片。 */
  embedded?: boolean
  /** 标题文案覆盖,缺省走 accounts.composition(折算汇总视图传"资产构成(折X)")。 */
  title?: string
  /** true 时中心合计金额前加「≈」前缀,用于折算汇总视图;分币种卡(原币)不传,缺省 false。 */
  approx?: boolean
}) {
  const t = useT()
  const data = groups.map((g) => ({
    type: g.type,
    label:
      g.type === 'credit_card'
        ? t('accounts.credit.overpayment')
        : g.type === 'loan'
          ? t('accounts.loan.overpayment')
          : g.label,
    color: g.color,
    value: g.positiveAssetTotal ?? (!g.isLiability ? Math.max(g.subtotals.reduce((s, x) => s + x.value, 0), 0) : 0)
  })).filter((g) => g.value > 0)
  const negativeAssets = groups.reduce((sum, g) => sum + (g.negativeAssetTotal ?? 0), 0)
  const assetTotal = data.reduce((s, d) => s + d.value, 0)
  const total = assetTotal > 0 ? assetTotal : 1
  // conic-gradient 分段
  let acc = 0
  const stops: string[] = []
  for (const d of data) {
    const start = (acc / total) * 100
    acc += d.value
    const end = (acc / total) * 100
    stops.push(`${d.color} ${start.toFixed(3)}% ${end.toFixed(3)}%`)
  }
  const gradient = stops.length > 0
    ? `conic-gradient(from -90deg, ${stops.join(',')})`
    : 'hsl(var(--muted))'

  return (
    <div
      className={
        embedded
          ? 'px-0 pb-1'
          : 'overflow-hidden rounded-xl border border-border bg-card p-5'
      }
    >
      <div className="mb-3 text-xs font-medium text-muted-foreground">
        {title ?? t('accounts.composition')}
      </div>
      {negativeAssets < 0 ? <p className="mb-2 text-[11px] text-muted-foreground">
        {t('accounts.negativeAssets', { value: negativeAssets.toFixed(2) })}</p> : null}
      {data.length === 0 ? (
        <div className="flex h-40 items-center justify-center text-xs text-muted-foreground">
          {t('accounts.empty.noData')}
        </div>
      ) : (
        <div className="flex flex-wrap items-center gap-4">
          {/* 环 */}
          <div className="relative mx-auto grid aspect-square w-fit min-w-36 max-w-full shrink-0 place-items-center px-7">
            <div
              className="absolute inset-0 rounded-full"
              style={{ background: gradient }}
              aria-hidden
            />
            {/* 内白（跟随卡片背景）掏出甜甜圈 */}
            <div className="absolute inset-[1.375rem] rounded-full bg-card" aria-hidden />
            <div className="relative flex min-w-0 flex-col items-center justify-center text-center [overflow-wrap:anywhere]">
              <div className="max-w-[4.5rem] text-center text-[10px] leading-3 text-muted-foreground">
                {t('accounts.positiveAssets')}
              </div>
              <div className="mt-0.5 flex max-w-full items-baseline gap-0.5">
                {approx ? (
                  <span className="font-mono text-[10px] text-muted-foreground">≈</span>
                ) : null}
                <Amount
                  value={assetTotal}
                  compact={false}
                  currency={currency}
                  showCurrency={showCurrency}
                  size="md"
                  bold
                />
              </div>
            </div>
          </div>
          {/* legend */}
          <ul className="grid min-w-0 flex-1 basis-36 gap-x-8 gap-y-3 [grid-template-columns:repeat(auto-fit,minmax(min(100%,17rem),1fr))]">
            {data.map((d) => {
              const pct = assetTotal > 0 ? (d.value / assetTotal) * 100 : 0
              return (
                <li key={d.type} className="grid grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-x-2 gap-y-1 text-xs">
                  <span
                    className="h-2.5 w-2.5 shrink-0 rounded-sm"
                    style={{ background: d.color }}
                  />
                  <span className="truncate">{d.label}</span>
                  <span className="font-mono tabular-nums text-muted-foreground">
                    {pct.toFixed(1)}%
                  </span>
                  <span className="col-span-2 col-start-2 font-medium tabular-nums [overflow-wrap:anywhere]">
                    {approx && <span className="mr-1 text-muted-foreground">≈</span>}
                    <Amount value={d.value} currency={currency} showCurrency={showCurrency} compact={false} size="sm" />
                  </span>
                </li>
              )
            })}
          </ul>
        </div>
      )}
    </div>
  )
}

/**
 * 账户单元格。按类型展示账户信息与金额。
 *  - 顶部：类型图标 + 账户名（含交易笔数）+ 不计入 pill + 币种 pill + 操作入口。
 *  - 正文：全账户统一流水模型
 *      - 信用卡：账期应还 / 额度 / 欠款或溢缴。
 *      - 贷款：单行大号「当前欠款 / 贷款溢缴款」。
 *      - 其余 12 类资产账户：余额 / 收入 / 支出 三列（无 stats 时回退单余额）。
 */
type AccountStats = {
  tx_count?: number | null
  balance?: number | null
  income_total?: number | null
  expense_total?: number | null
}

function accountBarColor(accountType: string): string {
  switch (accountType) {
    case 'alipay': return 'bg-blue-500/80'
    case 'wechat': return 'bg-emerald-500/80'
    case 'bank_card':
    case 'savings': return 'bg-sky-500/80'
    case 'credit_card': return 'bg-amber-500/80'
    case 'loan': return 'bg-rose-500/80'
    case 'investment':
    case 'fund':
    case 'stock':
    case 'crypto':
    case 'precious_metal': return 'bg-violet-500/80'
    case 'provident_fund':
    case 'insurance':
    case 'receivable': return 'bg-teal-500/80'
    default: return 'bg-primary/80'
  }
}

function BankCardTile({
  hideAmounts,
  row,
  isLiability,
  groupSharePct,
  canManage,
  onEdit,
  onAdjustBalance,
  onDelete,
  onClick,
  onNewTransaction,
  creditStatement
}: {
  hideAmounts: boolean
  row: ReadAccount & AccountStats
  isLiability: boolean
  groupSharePct?: number | null
  canManage: boolean
  onEdit: () => void
  onAdjustBalance?: () => void
  onDelete?: () => void
  onClick?: () => void
  onNewTransaction?: () => void
  creditStatement?: CreditCardStatement | null
}) {
  const t = useT()
  const currency = row.currency || 'CNY'
  const accountType = row.account_type || 'other'
  const barColor = accountBarColor(accountType)
  const isLoan = accountType === 'loan'
  const hasStats =
    row.balance !== null &&
    row.balance !== undefined &&
    typeof row.balance === 'number'
  // 展示余额：优先用 stats.balance（考虑所有交易后的结果），否则 initial_balance。
  const displayBalance = hasStats ? (row.balance as number) : row.initial_balance ?? 0
  // 贷款账户：欠款显示正数绝对值；超额还本/溢缴（> 0）显示溢缴款正值。
  const loanOverpayment = isLoan && displayBalance > 0
  const loanDisplayValue = loanOverpayment ? displayBalance : Math.abs(displayBalance)
  const loanInitialDebt = isLoan && typeof row.initial_balance === 'number' && row.initial_balance < 0
    ? Math.abs(row.initial_balance)
    : null
  const loanRepaidPct =
    loanInitialDebt && loanInitialDebt > 0
      ? Math.max(0, Math.min(100, ((loanInitialDebt - (loanOverpayment ? 0 : loanDisplayValue)) / loanInitialDebt) * 100))
      : null
  // 信用卡：按负债展示。已用 = max(0, -balance),可用 = 额度 - 已用(对齐 mobile）。
  const isCreditCard = accountType === 'credit_card'
  const ccLimit = typeof row.credit_limit === 'number' ? row.credit_limit : null
  const ccAmounts = creditCardAmounts(displayBalance, ccLimit)
  const ccDisplay = ccAmounts.overpayment > 0 ? ccAmounts.overpayment : ccAmounts.debt
  const ccLabel = ccAmounts.overpayment > 0 ? 'accounts.credit.overpayment' : 'accounts.bankcard.currentOwed'
  const ccAvailable = ccAmounts.estimatedAvailable
  const ccUsagePct =
    isCreditCard && ccLimit && ccLimit > 0
      ? Math.max(0, Math.min(100, (ccAmounts.debt / ccLimit) * 100))
      : null
  const ccUsageBarColor =
    ccUsagePct !== null && ccUsagePct >= 90
      ? 'bg-rose-500'
      : ccUsagePct !== null && ccUsagePct >= 70
        ? 'bg-amber-500'
        : 'bg-primary/85'
  const hasBillingDay =
    isCreditCard &&
    typeof row.billing_day === 'number' &&
    Number.isInteger(row.billing_day) &&
    row.billing_day >= 1 &&
    row.billing_day <= 31
  const hasPaymentDueDay =
    isCreditCard &&
    typeof row.payment_due_day === 'number' &&
    Number.isInteger(row.payment_due_day) &&
    row.payment_due_day >= 1 &&
    row.payment_due_day <= 31

  const showRecord = !!onNewTransaction && !row.hidden
  return (
    <article
      className={`flex min-w-0 flex-col gap-4 rounded-[14px] border border-border bg-card p-4 text-card-foreground transition-shadow ${
        onClick ? 'cursor-pointer hover:shadow-sm focus-within:shadow-sm' : ''
      }`}
      onClick={onClick}
    >
      <div className="flex items-center gap-2.5">
        <AccountIcon type={accountType} name={row.name} bankName={row.bank_name} brandIcon={row.brand_icon} size={36} />
        <div className="min-w-0 flex-1">
          {onClick ? (
            <button type="button" title={row.name} className="block max-w-full truncate text-left text-sm font-semibold hover:underline">
              {row.name}
            </button>
          ) : (
            <div className="truncate text-sm font-semibold">{row.name}</div>
          )}
          <div className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs tabular-nums text-muted-foreground">
            <span>{currency}</span>
            {typeof row.tx_count === 'number' && <span>{row.tx_count} {t('home.topAccounts.countUnit')}</span>}
            {!isCountedInTotal(row) && <span>{t('accounts.excludeFromTotal.badge')}</span>}
          </div>
        </div>
        {canManage && (
          <ResourceCardMenu name={row.name} onAdjustBalance={onAdjustBalance} onEdit={onEdit} onDelete={onDelete} />
        )}
      </div>

      <div className="flex min-w-0 flex-1 flex-col [overflow-wrap:anywhere]">
        {isLoan ? (
          <div className="flex flex-1 flex-col justify-between gap-2.5 pt-1">
            <div>
              <div className="text-[11px] font-medium text-muted-foreground">
                {loanOverpayment
                  ? t('accounts.loan.overpayment')
                  : t('accounts.bankcard.currentOwed')}
              </div>
              <Amount
                masked={hideAmounts}
                value={loanDisplayValue}
                compact={false}
                currency={currency}
                size="xl"
                showCurrency
                bold
                className="mt-0.5 block leading-tight [overflow-wrap:anywhere] text-card-foreground"
              />
            </div>
            {!hideAmounts && loanRepaidPct !== null ? (
              <div className="space-y-1 border-t border-border/45 pt-2">
                <div className="flex items-center justify-between text-[11px] text-muted-foreground tabular-nums">
                  <span>{t('accounts.bankcard.balance')}</span>
                  <span>{loanRepaidPct.toFixed(0)}%</span>
                </div>
                <div className="h-1.5 w-full overflow-hidden rounded-full bg-muted/80">
                  <div
                    className={`h-full rounded-full transition-all ${barColor}`}
                    style={{ width: `${loanRepaidPct}%` }}
                  />
                </div>
              </div>
            ) : null}
          </div>
        ) : isCreditCard ? (
          <div className="flex flex-1 flex-col justify-between gap-2 pt-0.5">
            {!hasBillingDay ? (
              <div
                role="status"
                className="flex items-center justify-between gap-1.5 rounded-lg bg-amber-500/15 px-2 py-1 text-[11px] font-medium text-amber-800 dark:text-amber-300"
              >
                <span className="flex min-w-0 items-center gap-1 truncate font-semibold">
                  <AlertTriangle className="h-3 w-3 shrink-0" />
                  <span className="truncate">{t('accounts.credit.statement.cardMissingBillingDay')}</span>
                </span>
                {canManage ? (
                  <button
                    type="button"
                    onClick={(event) => {
                      event.stopPropagation()
                      onEdit()
                    }}
                    className="shrink-0 rounded px-1.5 py-1 text-[11px] font-semibold underline underline-offset-2 hover:bg-amber-500/20"
                  >
                    {t('accounts.credit.statement.goSetBillingDay')} ›
                  </button>
                ) : null}
              </div>
            ) : creditStatement ? (
              <div className="flex flex-wrap items-end justify-between gap-2">
                <div className="min-w-0">
                  <div className="flex items-center gap-1 text-[11px] text-muted-foreground">
                    <span>{t(creditStatement.decision?.amount_minor != null ? 'accounts.credit.actual.remaining' : 'accounts.credit.allocation.remaining')}</span>
                    <span className="opacity-80">
                      {formatCreditCycleRange(creditStatement.cycle)}
                    </span>
                  </div>
                  {creditStatement.isPaidOff ? (
                    <span className="mt-1 inline-block rounded-md bg-emerald-500/12 px-2 py-0.5 text-[12px] font-semibold text-emerald-700 dark:text-emerald-300">
                      {t(creditStatement.decision?.confirmed_paid ? 'accounts.credit.actual.confirmed' : 'accounts.credit.statement.paidOff')}
                    </span>
                  ) : (
                    <Amount
                      masked={hideAmounts}
                      value={creditStatement.remainingDue}
                      compact={false}
                      currency={currency}
                      size="xl"
                      showCurrency
                      bold
                      className="mt-0.5 block leading-tight [overflow-wrap:anywhere] text-card-foreground"
                    />
                  )}
                  <div className="mt-0.5 text-[11px] tabular-nums text-muted-foreground">
                    {creditStatement.decision?.amount_minor == null && <>{t('accounts.credit.actual.estimate')} · </>}
                    {t(creditStatement.decision?.amount_minor != null ? 'accounts.credit.actual.amounts' : 'accounts.credit.allocation.amounts', {
                      billed: hideAmounts ? '••••••' : creditStatement.statementDue.toFixed(2),
                      paid: hideAmounts ? '••••••' : creditStatement.appliedPayment.toFixed(2),
                    })}
                  </div>
                </div>
                {creditStatement.cycle.daysUntilDue !== null && !creditStatement.isPaidOff ? (
                  <span
                    className={`shrink-0 rounded-full px-2 py-0.5 text-[11px] font-semibold tabular-nums ${
                      creditStatement.cycle.daysUntilDue <= 3 && !creditStatement.isPaidOff
                        ? 'bg-rose-500/85 text-white ring-1 ring-white/40'
                        : 'bg-muted/90 text-muted-foreground'
                    }`}
                  >
                    {creditStatement.cycle.daysUntilDue < 0
                      ? t('accounts.credit.allocation.overdue', { days: -creditStatement.cycle.daysUntilDue })
                      : creditStatement.cycle.daysUntilDue === 0
                        ? t('accounts.credit.statement.dueToday')
                        : t('accounts.credit.statement.daysLeft', { days: creditStatement.cycle.daysUntilDue })}
                  </span>
                ) : !hasPaymentDueDay ? (
                  <button
                    type="button"
                    disabled={!canManage}
                    onClick={(event) => {
                      event.stopPropagation()
                      onEdit()
                    }}
                    className="inline-flex shrink-0 items-center gap-1 rounded-full bg-amber-500/15 px-1.5 py-0.5 text-[11px] font-semibold text-amber-800 dark:text-amber-300 transition-colors hover:bg-amber-500/25 disabled:opacity-60"
                  >
                    <AlertTriangle className="h-2.5 w-2.5 shrink-0" />
                    <span>{t('accounts.credit.statement.cardMissingPaymentDueDay')}</span>
                  </button>
                ) : null}
              </div>
            ) : !hasPaymentDueDay ? (
              <div
                role="status"
                className="flex items-center justify-between gap-1.5 rounded-lg bg-amber-500/15 px-2 py-1 text-[11px] font-medium text-amber-800 dark:text-amber-300"
              >
                <span className="flex min-w-0 items-center gap-1 truncate font-semibold">
                  <AlertTriangle className="h-3 w-3 shrink-0" />
                  <span className="truncate">{t('accounts.credit.statement.cardMissingPaymentDueDay')}</span>
                </span>
                {canManage ? (
                  <button
                    type="button"
                    onClick={(event) => {
                      event.stopPropagation()
                      onEdit()
                    }}
                    className="shrink-0 rounded px-1.5 py-1 text-[11px] font-semibold underline underline-offset-2 hover:bg-amber-500/20"
                  >
                    {t('accounts.credit.statement.goSetPaymentDueDay')} ›
                  </button>
                ) : null}
              </div>
            ) : (
              <div>
                <div className="text-[11px] font-medium text-muted-foreground">
                  {t(ccLabel)}
                </div>
                <Amount
                  masked={hideAmounts}
                  value={ccDisplay}
                  compact={false}
                  currency={currency}
                  size="xl"
                  showCurrency
                  bold
                  className="mt-0.5 block leading-tight [overflow-wrap:anywhere] text-card-foreground"
                />
              </div>
            )}

            {ccLimit !== null ? (
              <div className="space-y-1.5 border-t border-border/45 pt-2">
                {!hideAmounts && ccUsagePct !== null ? (
                  <div className="flex items-center gap-2">
                    <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-muted/85">
                      <div
                        className={`h-full rounded-full transition-all ${ccUsageBarColor}`}
                        style={{ width: `${Math.max(ccUsagePct > 0 ? 3 : 0, ccUsagePct)}%` }}
                      />
                    </div>
                    <span className="shrink-0 text-[11px] font-medium tabular-nums text-muted-foreground">
                      {ccUsagePct.toFixed(0)}%
                    </span>
                  </div>
                ) : null}
                <div className="flex flex-wrap gap-1.5">
                  <StatCell
                    hideAmounts={hideAmounts}
                    label={t('accounts.field.creditLimit')}
                    value={ccLimit}
                    currency={currency}
                  />
                  <StatCell
                    hideAmounts={hideAmounts}
                    label={t(ccLabel)}
                    value={ccDisplay}
                    currency={currency}
                  />
                  <StatCell
                    hideAmounts={hideAmounts}
                    label={t('accounts.bankcard.creditAvailable')}
                    value={ccAvailable as number}
                    currency={currency}
                  />
                </div>
              </div>
            ) : !creditStatement ? (
              <div className="pt-1">
                <div className="text-[11px] font-medium text-muted-foreground">
                  {t(ccLabel)}
                </div>
                <Amount
                  masked={hideAmounts}
                  value={ccDisplay}
                  compact={false}
                  currency={currency}
                  size="xl"
                  showCurrency
                  bold
                  className="mt-0.5 block leading-tight [overflow-wrap:anywhere] text-card-foreground"
                />
              </div>
            ) : (
              <div className="flex items-center justify-between border-t border-border/45 pt-2 text-[11px] text-muted-foreground">
                <span>{t(ccLabel)}</span>
                <Amount
                  masked={hideAmounts}
                  value={ccDisplay}
                  compact={false}
                  currency={currency}
                  showCurrency={false}
                  bold
                  size="xs"
                  className="text-card-foreground"
                />
              </div>
            )}
          </div>
        ) : (
          <div>
            <div className="text-xs text-muted-foreground">
              {isLiability ? t('accounts.bankcard.owedLabel') : t('accounts.bankcard.balance')}
            </div>
            <Amount
              masked={hideAmounts}
              value={displayBalance}
              currency={currency}
              showCurrency
              compact={false}
              bold
              size="2xl"
              className="mt-0.5 block leading-tight tracking-tight [overflow-wrap:anywhere]"
              tone={displayBalance < 0 ? 'negative' : 'default'}
            />
            {!hideAmounts && groupSharePct !== null && groupSharePct !== undefined ? (
              <div className="mt-2 flex items-center gap-2">
                <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-muted/85">
                  <div
                    className={`h-full rounded-full transition-all duration-300 ${barColor}`}
                    style={{ width: `${Math.max(4, groupSharePct)}%` }}
                  />
                </div>
                <span className="shrink-0 text-[11px] font-medium tabular-nums text-muted-foreground">
                  {groupSharePct >= 10 ? groupSharePct.toFixed(0) : groupSharePct.toFixed(1)}%
                </span>
              </div>
            ) : null}
          </div>
        )}
      </div>

      {(showRecord || (hasStats && !isLoan && !isCreditCard)) && (
        <div className="flex flex-wrap items-center gap-2 border-t border-border/70 pt-3">
          {hasStats && !isLoan && !isCreditCard && (
            <div className="flex min-w-0 flex-1 basis-36 flex-wrap gap-2">
              <StatCell hideAmounts={hideAmounts} label={t('accounts.bankcard.income')}
                value={row.income_total ?? 0} currency={currency} tone="income" />
              <StatCell hideAmounts={hideAmounts} label={t('accounts.bankcard.expense')}
                value={row.expense_total ?? 0} currency={currency} tone="expense" />
            </div>
          )}
          {showRecord && (
            <button
              type="button"
              className="ml-auto inline-flex min-h-9 items-center gap-1 rounded-lg bg-secondary px-2.5 text-xs font-medium text-secondary-foreground transition-colors hover:brightness-95"
              onClick={(event) => {
                event.stopPropagation()
                onNewTransaction()
              }}
            >
              <Plus size={14} aria-hidden />{t('accounts.button.record')}
            </button>
          )}
        </div>
      )}
    </article>
  )
}

function StatCell({
  hideAmounts,
  label,
  value,
  currency,
  tone = 'default'
}: {
  hideAmounts: boolean
  label: string
  value: number
  currency: string
  tone?: 'default' | 'income' | 'expense'
}) {
  return (
    <div className="flex max-w-full flex-1 flex-col items-start gap-0.5 break-words">
      <span className="flex items-center gap-1.5 text-xs text-muted-foreground">
        {tone !== 'default' && (
          <span className={`size-1.5 shrink-0 rounded-full ${tone === 'income' ? 'bg-income' : 'bg-expense'}`} aria-hidden />
        )}
        {label}
      </span>
      <Amount masked={hideAmounts} value={value} currency={currency} compact={false} bold size="sm"
        tone={tone === 'income' ? 'positive' : tone === 'expense' ? 'negative' : 'default'} />
    </div>
  )
}

// 与 mobile 端 account_type_utils.dart 对齐的 4 大账户分组 × 14 种账户类型。
// label 由 accountTypeLabel() 走 i18n 查 accountType.<value>,这里只保留 value
// 顺序——顺序决定了分组/下拉里的展示顺序。
export const ACCOUNT_TYPE_GROUPS = [
  {
    id: 'daily',
    labelKey: 'accounts.group.daily',
    types: ['cash', 'bank_card', 'alipay', 'wechat', 'other'],
  },
  {
    id: 'liability',
    labelKey: 'accounts.group.liability',
    types: ['credit_card', 'loan'],
  },
  {
    id: 'investment',
    labelKey: 'accounts.group.investment',
    types: ['investment', 'deposit', 'social_fund', 'insurance'],
  },
  {
    id: 'fixed_receivable',
    labelKey: 'accounts.group.fixedReceivable',
    types: ['real_estate', 'vehicle', 'receivable'],
  },
] as const

/** 非日常账户集合：余额校准/更新市值默认勾选不计入收支与不计入预算。 */
export const DEFAULT_EXCLUDE_ADJUSTMENT_TYPES = new Set([
  'investment',
  'deposit',
  'social_fund',
  'insurance',
  'real_estate',
  'vehicle',
  'receivable',
  'loan',
])

// 每种账户类型对应的品牌色，用于卡片边框/渐变。与 AssetCompositionDonut
// 的配色保持一致，这样 overview 的饼图和这里的分组颜色呼应。
export const ACCOUNT_TYPE_COLORS: Record<string, string> = {
  cash: '#10b981',
  bank_card: '#3b82f6',
  alipay: '#06b6d4',
  wechat: '#22c55e',
  other: '#64748b',
  credit_card: '#ef4444',
  loan: '#dc2626',
  investment: '#ec4899',
  deposit: '#0EA5E9',
  social_fund: '#84cc16',
  insurance: '#14b8a6',
  real_estate: '#8b5cf6',
  vehicle: '#f59e0b',
  receivable: '#009688',
}

/** 账户类型 label i18n 查找:先看 accountType.<value> key,回退到原始 value。
 *  参数 tt 是 useT() 返回的查找函数。 */
function accountTypeLabel(tt: (k: string) => string, value?: string | null): string {
  if (!value) return '-'
  const key = `accountType.${value}`
  const translated = tt(key)
  // useT 没命中的 key 会把 key 原样返回,说明当前 locale 没定义
  if (translated === key) return value
  return translated
}

// ── 多币种聚合 ────────────────────────────────────────────────────────────
// 铁律:资产统计绝不跨币种相加($1000 不是 ¥1000)。所有汇总先按币种切分再各算各
// 的:单币种(绝大多数)维持单一 hero + 饼图;多币种则每币种一张卡 + 各自饼图。
// 没有汇率基建、也不做换算 —— 宁可不给单一总额,也不给一个错的合并数字。

/** 一种币种的聚合结果:净值汇总 + 该币种内按类型分组(组里带饼图所需 subtotal)。 */
export type CurrencyBucket = {
  currency: string
  summary: AssetSummary
  groups: AssetGroup[]
}

// 类型展示顺序:按 4 大分组顺序展开(日常资金 → 信用与负债 → 投资与储蓄 → 固定与应收)。
export const ACCOUNT_ORDER: string[] = ACCOUNT_TYPE_GROUPS.flatMap((g) => [...g.types])

/** 构成图按账户类型分组，各币种独立累计、不相加。 */
export function computeTypeGroups(rows: ReadAccount[], t: (k: string) => string): AssetGroup[] {
  const buckets: Record<string, ReadAccount[]> = {}
  for (const row of rows) {
    const key = ACCOUNT_ORDER.includes(row.account_type || '') ? row.account_type! : 'other'
    buckets[key] = buckets[key] || []
    buckets[key].push(row)
  }
  return ACCOUNT_ORDER.filter((type) => (buckets[type] || []).length > 0).map((type) => {
    const groupRows = (buckets[type] || []).slice().sort((a, b) => a.name.localeCompare(b.name))
    const countedRows = groupRows.filter(isCountedInTotal)
    const isLiability = LIABILITY_TYPES.has(type)
    // 负债类(信用卡 / 贷款)“共欠”只汇总欠款(<=0);另一账户的溢缴(>0)属于正资产,不抵销这里的欠款。
    // 不计入总资产(exclude_from_total)的账户保留在 rows 列表中,但不计入组小计与资产构成。
    const byCur = new Map<string, number>()
    for (const r of groupRows) {
      const cur = (r.currency || 'CNY').toUpperCase()
      if (!byCur.has(cur)) byCur.set(cur, 0)
      if (!isCountedInTotal(r)) continue
      const balance = accountBalance(r)
      byCur.set(cur, (byCur.get(cur) ?? 0) + (isLiability ? Math.min(balance, 0) : balance))
    }
    return {
      type,
      label: accountTypeLabel(t, type),
      color: ACCOUNT_TYPE_COLORS[type] || '#94a3b8',
      isLiability,
      rows: groupRows,
      positiveAssetTotal:
        byCur.size > 1
          ? undefined
          : countedRows.reduce((sum, r) => sum + Math.max(accountBalance(r), 0), 0),
      negativeAssetTotal:
        byCur.size > 1
          ? undefined
          : isLiability
            ? 0
            : countedRows.reduce((sum, r) => sum + Math.min(accountBalance(r), 0), 0),
      subtotals: [...byCur.entries()].map(([currency, value]) => ({ currency, value }))
    }
  })
}

// 排序仅覆盖已指定的 ID。其余分组沿用原有顺序，账户沿用类型、名称顺序。
function compareOrder(order?: string[]) {
  const rank = new Map(order?.map((id, index) => [id, index]))
  return (a: { id: string }, b: { id: string }) =>
    (rank.get(a.id) ?? rank.size) - (rank.get(b.id) ?? rank.size)
}

const typeOrder = new Map(ACCOUNT_ORDER.map((type, index) => [type, index]))
const typeGroup = new Map<string, SystemAccountGroup>()
for (const group of ACCOUNT_TYPE_GROUPS) {
  for (const type of group.types) typeGroup.set(type, group.id)
}

function AccountGroupSelect({ layout, form, onChange }: {
  layout?: AccountGroups
  form: AccountForm
  onChange: (next: AccountForm) => void
}) {
  const t = useT()
  const trigger = useId()
  if (!layout?.groups.length && !form.groupChange) return null
  const current = accountGroupId(layout, form.editingId)
  const selected = form.groupChange ? form.groupChange.to : current
  const presetId = typeGroup.get(form.account_type) ?? 'daily'
  const preset = layout?.removed_defaults?.includes(presetId)
    ? undefined : ACCOUNT_TYPE_GROUPS.find((group) => group.id === presetId)
  const automatic = t('accounts.groups.byType', { name: t(preset?.labelKey ?? 'accounts.groups.ungrouped') })
  const groups = [...(layout?.groups ?? [])].sort(compareOrder(layout?.group_order))
  const missing = selected !== null && !groups.some((group) => group.id === selected)
  return (
    <div className="min-w-0 space-y-1">
      <Label htmlFor={trigger}>{t('accounts.groups.field')}</Label>
      <Select value={selected ?? '@auto'} onValueChange={(value) => {
        const to = value === '@auto' ? null : value
        onChange({ ...form, groupChange: to === current ? undefined : { from: current, to } })
      }}>
        <SelectTrigger id={trigger} className="[&>span]:truncate">
          <SelectValue>{missing ? t('accounts.groups.reselect') : undefined}</SelectValue>
        </SelectTrigger>
        <SelectContent className="max-h-80 max-w-[var(--radix-select-trigger-width)]">
          <SelectItem value="@auto">{automatic}</SelectItem>
          {groups.map((group) => (
            <SelectItem key={group.id} value={group.id} textValue={group.name}>
              <span className="flex items-center gap-2">
                <AccountGroupIcon icon={group.icon} size={18} />
                <span className="break-all">{group.name}</span>
              </span>
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  )
}

function accountSectionTotals(rows: ReadAccount[]) {
  return [...splitByCurrency(rows)].map(([currency, members]) => ({
    currency, value: computeCurrencySummary(members).netWorth
  }))
}

/** 分组仅影响资产列表。自定义归属优先，删除默认组后没有其他归属的账户放入未分组。 */
export function buildAccountSections(
  rows: ReadAccount[],
  layout: AccountGroups | undefined,
  t: (key: string) => string,
  { includeEmpty = false, includeHiddenSlots = false }: { includeEmpty?: boolean, includeHiddenSlots?: boolean } = {}
): AssetSection[] {
  const sections = new Map<string, AssetSection>()
  const customMembership = new Map<string, string>()
  for (const { id, name, icon, account_ids } of layout?.groups ?? []) {
    sections.set(id, { id, name, icon, rows: [], subtotals: [] })
    for (const accountId of account_ids) customMembership.set(accountId, id)
  }
  for (const { id, labelKey } of ACCOUNT_TYPE_GROUPS) {
    if (layout?.removed_defaults?.includes(id)) continue
    sections.set(id, { id, preset: id, icon: layout?.default_icons?.[id], name: t(labelKey), rows: [], subtotals: [] })
  }
  const ungrouped: AssetSection = { id: '@ungrouped', name: t('accounts.groups.ungrouped'), rows: [], subtotals: [] }
  sections.set(ungrouped.id, ungrouped)
  for (const row of rows) {
    if (row.hidden && !includeHiddenSlots) continue
    const groupId = customMembership.get(row.id) ?? typeGroup.get(row.account_type || '') ?? 'daily'
    const section = sections.get(groupId) ?? ungrouped
    section.rows.push(row)
  }

  // Let the user position a group before assigning its first account.
  // The virtual fallback only exists when it has visible members.
  const visible = [...sections.values()].filter((section) =>
    section.rows.some((row) => !row.hidden) || (includeEmpty && section !== ungrouped))
  const compareAccount = compareOrder(layout?.account_order)
  const typeRank = (row: ReadAccount) => typeOrder.get(row.account_type || '') ?? typeOrder.get('other')!
  for (const section of visible) {
    section.rows.sort((a, b) => compareAccount(a, b) || typeRank(a) - typeRank(b) || a.name.localeCompare(b.name))
    if (includeHiddenSlots) {
      section.accountSlots = section.rows.map((row) => row.id)
      section.rows = section.rows.filter((row) => !row.hidden)
    }
    // 一组可同时包含资产和负债。按币种计算带符号的净额，保留溢缴款并排除不计入项。
    section.subtotals = accountSectionTotals(section.rows)
  }
  return visible.sort(compareOrder(layout?.group_order))
}

/**
 * 多币种时:每种币种一张卡 —— 顶部币种 badge + 净值,中间资产/负债,底部该币种
 * 自己的构成饼图。金额全部带该币种符号,绝不跟其它币种混。
 */
export function CurrencyAssetCard({ entry, hideAmounts = false }: { entry: CurrencyBucket; hideAmounts?: boolean }) {
  const t = useT()
  const { currency, summary, groups } = entry
  return (
    <div className="flex flex-col overflow-hidden rounded-xl border border-border bg-card">
      <div className="flex items-center justify-between gap-2 border-b border-border/40 px-4 py-3">
        <span className="rounded-md bg-primary/10 px-2 py-0.5 text-xs font-semibold tracking-wide text-primary">
          {currency}
        </span>
        <div className="min-w-0 text-right [overflow-wrap:anywhere]">
          <div className="text-xs text-muted-foreground">
            {t('accounts.netWorth')}
          </div>
          <Amount
            masked={hideAmounts}
            value={summary.netWorth}
            compact={false}
            currency={currency}
            showCurrency
            size="2xl"
            bold
            tone={summary.netWorth < 0 ? 'negative' : 'default'}
            className="block"
          />
        </div>
      </div>
      <div className="grid grid-cols-2 gap-2 px-4 py-3">
        <div className="min-w-0 [overflow-wrap:anywhere]">
          <div className="text-xs text-muted-foreground">
            {t('accounts.assets')}
          </div>
          <Amount
            masked={hideAmounts}
            value={summary.assetTotal}
            compact={false}
            currency={currency}
            showCurrency
            size="md"
            bold
            tone="positive"
            className="mt-0.5 block"
          />
        </div>
        <div className="min-w-0 [overflow-wrap:anywhere]">
          <div className="text-xs text-muted-foreground">
            {t('accounts.liabilities')}
          </div>
          <Amount
            masked={hideAmounts}
            value={Math.abs(summary.liabilityTotal)}
            compact={false}
            currency={currency}
            showCurrency
            size="md"
            bold
            tone="negative"
            className="mt-0.5 block"
          />
        </div>
      </div>
      {!hideAmounts && <AssetsCompositionMini
        groups={groups}
        currency={currency}
        showCurrency
        embedded
      />}
    </div>
  )
}

type AccountsPanelProps = {
  hideAmounts?: boolean
  accountGroups?: AccountGroups
  groupManagement?: ReactNode
  summary?: ReactNode
  onToggleAmounts?: () => void
  form: AccountForm
  rows: ReadAccount[]
  canManage: boolean
  showCreatorColumn?: boolean
  onFormChange: (next: AccountForm) => void
  onSave: () => Promise<boolean> | boolean
  onReset: () => void
  onEdit: (row: ReadAccount) => void
  onDelete?: (row: ReadAccount) => void
  onAdjustBalance?: (row: ReadAccount) => void
  onNewTransaction?: (row: ReadAccount) => void
  onClickAccount?: (row: ReadAccount) => void
  /** true 时跳过多币种「每币种一张卡」网格区(用于折算汇总视图);缺省 false,
   *  其它调用方零影响。详见 MobileStyleAssets。 */
  hideCurrencyCards?: boolean
  /** 账户隐藏(issue #240):底部「已隐藏」分区每张卡的快捷「恢复」按钮回调。
   *  不传则该按钮不渲染(调用方尚未接线时零影响)。 */
  onRestore?: (row: ReadAccount) => void
  /** 信用卡本期账单派生摘要表(按 account.id 索引)。 */
  creditStatements?: Record<string, CreditCardStatement>
  /** 外部命令式打开编辑弹窗（如详情弹窗点「去设置账单日 / 去设置还款日」）。 */
  externalEditTrigger?: { seq: number; focusField?: 'billing_day' | 'payment_due_day' } | null
}

export function AccountsPanel({
  hideAmounts = false,
  accountGroups,
  groupManagement,
  summary,
  onToggleAmounts,
  form,
  rows,
  canManage,
  showCreatorColumn = false,
  onFormChange,
  onSave,
  onReset,
  onEdit,
  onDelete,
  onAdjustBalance,
  onClickAccount,
  onNewTransaction,
  hideCurrencyCards = false,
  onRestore,
  creditStatements,
  externalEditTrigger = null
}: AccountsPanelProps) {
  const t = useT()
  const { locale } = useLocale()
  const [uploading, setUploading] = useState(false)
  const bankInputId = useId()
  const bankChoicesId = useId()
  const [open, setOpen] = useState(false)
  const editAmounts = useDialogAmounts(hideAmounts, open)
  // #450 同款:保存请求返回前的连点会重复创建 —— 单飞守卫 + 按钮禁用。
  const { saving, guard } = useSingleFlight()

  useEffect(() => {
    if (!externalEditTrigger || externalEditTrigger.seq <= 0) return
    setOpen(true)
    const targetField = externalEditTrigger.focusField
    if (!targetField) return
    const timer = window.setTimeout(() => {
      const targetId =
        targetField === 'payment_due_day'
          ? 'account-payment-due-day-input'
          : 'account-billing-day-input'
      const el = document.getElementById(targetId)
      if (el instanceof HTMLInputElement) {
        el.focus()
        el.scrollIntoView({ behavior: 'smooth', block: 'center' })
      }
    }, 80)
    return () => window.clearTimeout(timer)
  }, [externalEditTrigger])

  // 账户隐藏(issue #240):净资产 hero / 资产构成饼图按 D1 用全量 rows 计算
  // (隐藏不改「钱在哪」);只有「底部分组列表」拆成在用/已隐藏两部分展示。
  const hiddenRows = useMemo(() => rows.filter((row) => row.hidden), [rows])

  // 按币种切分后再聚合 —— 资产统计绝不跨币种相加(见 computeCurrencySummary)。
  // 单币种(绝大多数场景)→ currencyBuckets 只有 1 条,顶部展示完全维持原样。
  // 用全量 rows(含隐藏)算,对齐 D1:隐藏账户仍计入净资产/资产构成。
  const currencyBuckets = useMemo<CurrencyBucket[]>(() => {
    return [...splitByCurrency(rows).entries()]
      .map(([currency, curRows]) => ({
        currency,
        summary: computeCurrencySummary(curRows),
        groups: computeTypeGroups(curRows.filter(isCountedInTotal), t)
      }))
      // 体量大的币种排前面(资产 + |负债|)
      .sort(
        (a, b) =>
          b.summary.assetTotal +
          Math.abs(b.summary.liabilityTotal) -
          (a.summary.assetTotal + Math.abs(a.summary.liabilityTotal))
      )
  }, [rows, t])

  // 底部列表按用户的分组和排序展示，每组按币种计算小计。
  // 只用在用账户 —— 隐藏账户退场到底部「已隐藏」分区(HiddenAccountsSection)。
  const listGroups = useMemo(() => buildAccountSections(rows, accountGroups, t), [rows, accountGroups, t])

  // 空账户列表也保留创建入口。
  // 复用现有 dialog,form 重置成 defaults 让 dialog 进入 create 模式。
  const handleOpenCreate = () => {
    onFormChange(accountDefaults())
    setOpen(true)
  }

  return (
    <>
      <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <h1 className="text-xl font-semibold tracking-tight sm:text-2xl">{t('nav.accounts')}</h1>
          {onToggleAmounts && <AmountVisibilityButton hidden={hideAmounts} onToggle={onToggleAmounts} />}
        </div>
        <div className="ml-auto flex flex-wrap items-center justify-end gap-2 max-sm:gap-1.5 max-sm:[&_button]:px-2">
          {groupManagement}
          <Button size="sm" variant="secondary" disabled={!canManage} onClick={handleOpenCreate}>
            {t('accounts.button.create')}
          </Button>
        </div>
      </div>
      {summary}
      {rows.length === 0 ? (
        <EmptyState
          icon={
            <svg width="28" height="28" viewBox="0 0 24 24" fill="none"
                 stroke="currentColor" strokeWidth="1.8" strokeLinecap="round"
                 strokeLinejoin="round">
              <rect x="2" y="5" width="20" height="14" rx="2" />
              <path d="M2 10h20" />
              <path d="M6 15h4" />
            </svg>
          }
          title={t('accounts.empty.title')}
          description={t('accounts.empty.desc')}
        />
      ) : (
        <MobileStyleAssets
          hideAmounts={hideAmounts}
          byCurrency={currencyBuckets}
          listGroups={listGroups}
          hiddenRows={hiddenRows}
          canManage={canManage}
          onEdit={(row) => {
            onEdit(row)
            setOpen(true)
          }}
          onDelete={onDelete}
          onAdjustBalance={onAdjustBalance}
          onClickAccount={onClickAccount}
          onNewTransaction={onNewTransaction}
          hideCurrencyCards={hideCurrencyCards}
          onRestore={onRestore}
          creditStatements={creditStatements}
        />
      )}

      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="max-h-[88vh] overflow-y-auto">
          <DialogHeader>
            <div className="flex items-center gap-2 pr-6">
              <DialogTitle>{form.editingId ? t('accounts.button.update') : t('accounts.button.create')}</DialogTitle>
              {editAmounts.toggle}
            </div>
          </DialogHeader>
          <div className="grid gap-3">
            <div className="space-y-1">
              <Label>{t('accounts.table.name')}</Label>
              <Input
                placeholder={t('accounts.placeholder.name')}
                value={form.name}
                onChange={(e) => onFormChange({ ...form, name: e.target.value })}
              />
            </div>
            <AccountIconPicker
              label={t('accounts.field.brandIcon')}
              value={form.brand_icon}
              onChange={(brand_icon) => onFormChange({ ...form, brand_icon })}
              onUploading={setUploading}
              defaultLabel={t('accounts.field.brandIconAuto')}
              disabled={saving}
              preview={<AccountIcon type={form.account_type} name={form.name} bankName={form.bank_name} brandIcon={form.brand_icon} size={32} />}
            />
            <div className="grid gap-3 md:grid-cols-2">
              <div className="space-y-1">
                <Label>{t('accounts.table.type')}</Label>
                {/* 允许在全部账户类型之间切换（含资产 ↔ 负债），自动换算余额展示与欠款状态 */}
                <Select
                  value={form.account_type || 'cash'}
                  onValueChange={(value) => {
                    onFormChange(switchAccountFormType(form, value))
                  }}
                >
                  <SelectTrigger>
                    <SelectValue placeholder={t('accounts.placeholder.type')} />
                  </SelectTrigger>
                  <SelectContent className="max-h-80">
                    {ACCOUNT_TYPE_GROUPS.map((group, idx) => (
                      <div key={group.id}>
                        <div
                          className={`${
                            idx > 0 ? 'mt-1 border-t border-border/50 ' : ''
                          }px-2 py-1 text-[10px] font-medium uppercase tracking-wide text-muted-foreground`}
                        >
                          {t(group.labelKey)}
                        </div>
                        {group.types.map((ty) => (
                          <SelectItem key={ty} value={ty}>
                            {accountTypeLabel(t, ty)}
                          </SelectItem>
                        ))}
                      </div>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-1">
                <Label>{t('accounts.table.currency')}</Label>
                {/* 复用 CurrencySelectorTrigger:点开后弹搜索 + 区域分组 dialog。
                    页面层(AccountsPage)负责"已有交易则锁定币种"的判断,这里
                    只是个普通选择器。 */}
                <CurrencySelectorTrigger
                  value={form.currency || 'CNY'}
                  onChange={(code) => onFormChange({ ...form, currency: code })}
                />
              </div>
            </div>
            <AccountGroupSelect layout={accountGroups} form={form} onChange={onFormChange} />
            {(() => {
              const isLiability = LIABILITY_TYPES.has(form.account_type || '')
              const overpaymentKey =
                form.account_type === 'loan'
                  ? 'accounts.loan.overpayment'
                  : 'accounts.credit.overpayment'
              const balanceLabel = isLiability
                ? t(
                    form.credit_balance_state === 'overpayment'
                      ? overpaymentKey
                      : 'accounts.bankcard.currentOwed'
                  )
                : t(form.editingId ? 'detail.stats.currentBalance' : 'accounts.table.init')
              const balancePlaceholder = isLiability
                ? t(
                    form.credit_balance_state === 'overpayment'
                      ? overpaymentKey
                      : 'accounts.bankcard.currentOwed'
                  )
                : t('accounts.placeholder.initialBalance')
              return (
                <div className="space-y-1">
                  <Label>{balanceLabel}</Label>
                  {isLiability && !form.editingId ? (
                    <Select
                      value={form.credit_balance_state}
                      onValueChange={(value) =>
                        onFormChange({
                          ...form,
                          credit_balance_state: value as 'debt' | 'overpayment'
                        })
                      }
                    >
                      <SelectTrigger>
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="debt">{t('accounts.bankcard.currentOwed')}</SelectItem>
                        <SelectItem value="overpayment">{t(overpaymentKey)}</SelectItem>
                      </SelectContent>
                    </Select>
                  ) : null}
                  <Input
                    aria-label={balanceLabel}
                    placeholder={balancePlaceholder}
                    value={editAmounts.masked && form.initial_balance ? '••••••' : form.initial_balance}
                    readOnly={editAmounts.masked || Boolean(form.editingId)}
                    onChange={(e) => onFormChange({ ...form, initial_balance: e.target.value })}
                  />
                </div>
              )
            })()}

            {form.editingId ? <p className="text-xs text-muted-foreground">{t('accounts.credit.editBalanceHint')}</p> : null}
            {form.account_type === 'credit_card' ? <p className="text-xs text-muted-foreground">{t('accounts.credit.estimateHint')}</p> : null}
            {/* 信用卡专属:信用额度 + 账单日 + 还款日(对齐 mobile credit_card
                section)。还款提醒是 mobile 本地 SharedPreferences 不走 server,
                web 暂不支持。 */}
            {form.account_type === 'credit_card' ? (
              <div className="rounded-md border border-border/50 bg-muted/20 p-3 space-y-3">
                <div className="text-xs font-semibold text-muted-foreground">
                  {t('accounts.section.creditCard')}
                </div>
                <div className="grid gap-3 md:grid-cols-3">
                  <div className="space-y-1">
                    <Label>{t('accounts.field.creditLimit')}</Label>
                    <Input
                      type={editAmounts.masked ? 'text' : 'number'}
                      inputMode="decimal"
                      placeholder="0"
                      readOnly={editAmounts.masked}
                      value={editAmounts.masked && form.credit_limit ? '••••••' : form.credit_limit}
                      onChange={(e) => onFormChange({ ...form, credit_limit: e.target.value })}
                    />
                  </div>
                  <div className="space-y-1">
                    <Label htmlFor="account-billing-day-input">{t('accounts.field.billingDay')}</Label>
                    <Input
                      id="account-billing-day-input"
                      type="number"
                      inputMode="numeric"
                      min={1}
                      max={31}
                      placeholder="1-31"
                      value={form.billing_day}
                      onChange={(e) => onFormChange({ ...form, billing_day: e.target.value })}
                    />
                  </div>
                  <div className="space-y-1">
                    <Label htmlFor="account-payment-due-day-input">{t('accounts.field.paymentDueDay')}</Label>
                    <Input
                      id="account-payment-due-day-input"
                      type="number"
                      inputMode="numeric"
                      min={1}
                      max={31}
                      placeholder="1-31"
                      value={form.payment_due_day}
                      onChange={(e) => onFormChange({ ...form, payment_due_day: e.target.value })}
                    />
                  </div>
                </div>
                {/* 账单日当天消费归属(与 App PR #701 同步):未设账单日时禁用 */}
                {(() => {
                  const billingDayNum = form.billing_day.trim() ? Number(form.billing_day) : null
                  const hasValidBillingDay =
                    billingDayNum !== null &&
                    Number.isInteger(billingDayNum) &&
                    billingDayNum >= 1 &&
                    billingDayNum <= 31
                  return (
                    <div className="space-y-1.5 border-t border-border/40 pt-2.5">
                      <Label>{t('accounts.credit.billingDayRule.title')}</Label>
                      <div className="grid grid-cols-2 gap-1.5">
                        {(['next_cycle', 'current_cycle'] as const).map((option) => {
                          const active = form.billing_day_rule === option
                          return (
                            <button
                              key={option}
                              type="button"
                              disabled={!hasValidBillingDay}
                              onClick={() => onFormChange({ ...form, billing_day_rule: option })}
                              className={`rounded-md border px-2.5 py-1.5 text-xs font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-50 ${
                                active
                                  ? 'border-primary bg-primary/10 text-primary'
                                  : 'border-border/60 bg-background/60 text-muted-foreground hover:text-foreground'
                              }`}
                            >
                              {option === 'next_cycle'
                                ? t('accounts.credit.billingDayRule.nextCycle')
                                : t('accounts.credit.billingDayRule.currentCycle')}
                            </button>
                          )
                        })}
                      </div>
                      <p className="text-[11px] leading-relaxed text-muted-foreground">
                        {!hasValidBillingDay
                          ? t('accounts.credit.billingDayRule.needDay')
                          : form.billing_day_rule === 'current_cycle'
                            ? t('accounts.credit.billingDayRule.currentCycleDesc', {
                                day: billingDayNum
                              })
                            : t('accounts.credit.billingDayRule.nextCycleDesc', {
                                day: billingDayNum
                              })}
                      </p>
                    </div>
                  )
                })()}
              </div>
            ) : null}

            {/* 银行卡 / 信用卡 元信息:开户行 + 卡号后四位。 */}
            {form.account_type === 'bank_card' || form.account_type === 'credit_card' ? (
              <div className="grid gap-3 md:grid-cols-2">
                <div className="space-y-1">
                  <Label htmlFor={bankInputId}>{t('accounts.field.bankName')}</Label>
                  <div className="relative">
                    <span className="pointer-events-none absolute inset-y-0 left-2.5 flex items-center">
                      <AccountIcon type={form.account_type} bankName={form.bank_name} size={20} />
                    </span>
                    <Input
                      id={bankInputId}
                      list={bankChoicesId}
                      className="pl-9"
                      placeholder={t('accounts.field.bankNameHint')}
                      value={form.bank_name}
                      onChange={(e) => onFormChange({ ...form, bank_name: e.target.value })}
                    />
                    <datalist id={bankChoicesId}>
                      {accountBanks.map((bank) => (
                        <option key={bank.key} value={bankBrandLabel(bank, locale)} />
                      ))}
                    </datalist>
                  </div>
                </div>
                <div className="space-y-1">
                  <Label>{t('accounts.field.cardLastFour')}</Label>
                  <Input
                    inputMode="numeric"
                    maxLength={4}
                    placeholder="****"
                    value={form.card_last_four}
                    onChange={(e) => {
                      // 只接受数字,最多 4 位 — 跟 mobile 一致(maxLength: 4)
                      const next = e.target.value.replace(/\D/g, '').slice(0, 4)
                      onFormChange({ ...form, card_last_four: next })
                    }}
                  />
                </div>
              </div>
            ) : null}

            {/* 备注 — 所有类型可填。 */}
            <div className="space-y-1">
              <Label>{t('accounts.field.note')}</Label>
              <textarea
                className="flex min-h-[60px] w-full rounded-md border border-input bg-transparent px-3 py-2 text-sm shadow-sm placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
                placeholder={t('accounts.field.noteHint')}
                rows={3}
                value={form.note}
                onChange={(e) => onFormChange({ ...form, note: e.target.value })}
              />
            </div>

            {/* 不计入总资产(BeeCount #651):新建/编辑均可设置。 */}
            <div className="flex items-center justify-between rounded-lg border border-border/60 bg-muted/20 px-3 py-2">
              <div className="min-w-0 pr-3">
                <p className="text-sm font-medium">{t('accounts.excludeFromTotal.toggleLabel')}</p>
                <p className="mt-0.5 text-xs text-muted-foreground">
                  {t('accounts.excludeFromTotal.toggleHint')}
                </p>
              </div>
              <button
                type="button"
                role="switch"
                aria-checked={form.exclude_from_total}
                aria-label={t('accounts.excludeFromTotal.toggleLabel') as string}
                onClick={() =>
                  onFormChange({ ...form, exclude_from_total: !form.exclude_from_total })
                }
                className={`relative inline-flex h-5 w-9 shrink-0 cursor-pointer items-center rounded-full transition-colors ${
                  form.exclude_from_total ? 'bg-primary' : 'bg-muted-foreground/30'
                }`}
              >
                <span
                  className={`inline-block h-4 w-4 transform rounded-full bg-white shadow transition-transform ${
                    form.exclude_from_total ? 'translate-x-[18px]' : 'translate-x-0.5'
                  }`}
                />
              </button>
            </div>

            {/* 账户隐藏(issue #240):只在编辑已有账户时提供切换 —— 新建账户
                隐藏没有产品意义(对齐 mobile:入口在账户编辑页)。切换保存后经
                写端点反向生成同步变更,App 端正常 pull 收敛。 */}
            {form.editingId ? (
              <div className="flex items-center justify-between rounded-lg border border-border/60 bg-muted/20 px-3 py-2">
                <div className="min-w-0 pr-3">
                  <p className="text-sm font-medium">{t('accounts.hidden.toggleLabel')}</p>
                  <p className="mt-0.5 text-xs text-muted-foreground">
                    {t('accounts.hidden.toggleHint')}
                  </p>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={form.hidden}
                  aria-label={t('accounts.hidden.toggleLabel') as string}
                  onClick={() => onFormChange({ ...form, hidden: !form.hidden })}
                  className={`relative inline-flex h-5 w-9 shrink-0 cursor-pointer items-center rounded-full transition-colors ${
                    form.hidden ? 'bg-primary' : 'bg-muted-foreground/30'
                  }`}
                >
                  <span
                    className={`inline-block h-4 w-4 transform rounded-full bg-white shadow transition-transform ${
                      form.hidden ? 'translate-x-[18px]' : 'translate-x-0.5'
                    }`}
                  />
                </button>
              </div>
            ) : null}
          </div>
          <DialogFooter>
            <Button
              variant="outline"
              onClick={() => {
                onReset()
                setOpen(false)
              }}
            >
              {t('dialog.cancel')}
            </Button>
            <Button
              disabled={!canManage || saving || uploading || editAmounts.masked || !isValidAccountIcon(form.brand_icon)}
              onClick={() =>
                guard(async () => {
                  const success = await onSave()
                  if (success) {
                    setOpen(false)
                  }
                })
              }
            >
              {form.editingId ? t('accounts.button.update') : t('accounts.button.create')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  )
}
