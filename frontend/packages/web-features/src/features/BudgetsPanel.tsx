import { Shapes, Wallet } from 'lucide-react'
import { useEffect, useId, useMemo, useState } from 'react'

import {
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTrigger,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  EmptyState,
  Input,
  Label,
  useT,
} from '@beecount/ui'

import type { ReadBudget, ReadBudgetReserveItem, WorkspaceCategory } from '@beecount/api-client'

import { Amount } from '../components/Amount'
import { useDialogAmounts } from '../components/AmountVisibility'
import { CategoryIcon } from '../components/CategoryIcon'
import { CategoryPickerDialog } from '../components/CategoryPickerDialog'
import { ConfirmDialog } from '../components/ConfirmDialog'
import type { BudgetForm } from '../forms'
import { budgetDefaults } from '../forms'

/**
 * 单条预算的"已用 / 剩余"信息。BudgetsPanel 自己不查交易,这两个数走外部
 * 计算后塞进来 —— page 层用 fetchWorkspaceTransactions 按 budget 周期 + 分类
 * 过滤累加 expense,然后 reduce 成 map 传下来。null = 未计算或无数据。
 */
export type BudgetUsage = {
  used: number
}

type TotalSummary = {
  daysRemaining: number
  dailyAvailable: number | null
  reserved?: number | null
  disposable?: number | null
  period?: string
  items?: readonly ReadBudgetReserveItem[] | null
}

type BudgetsPanelProps = {
  hideAmounts?: boolean
  budgets: readonly ReadBudget[]
  /** 全量分类(workspace),用来根据 category_id 解析名称/图标。 */
  categories: readonly WorkspaceCategory[]
  /** budgetId → 已用金额。空缺时不要计算余额。 */
  usageById: Record<string, BudgetUsage | undefined>
  /** 自定义图标预签 URL 表(从全局 AttachmentCache 拿)。 */
  iconPreviewUrlByFileId?: Record<string, string>
  /** 当前账本币种,用于 Amount 渲染。 */
  currency: string
  /** 当前 form 状态(由 page 层管理,提交后回填 budgetDefaults)。 */
  form: BudgetForm
  onFormChange: (next: BudgetForm) => void
  onSubmit: () => Promise<boolean> | boolean
  onDelete: (budget: ReadBudget) => Promise<void> | void
  /** 当前是否处于无账本可操作状态(没选账本)。控制按钮 disabled。 */
  canManage: boolean
  ledgerName?: string
  period?: string
  highlightId?: string | null
  suggestions?: readonly {id: string; name: string; amount: number}[]
  loadingSuggestions?: boolean
  onSuggest?: () => void
  /** 月剩余天数 / 日均可用 — 由 page 层计算后塞进来,匹配 mobile budget_page 的
   *  "本月还剩 X 天 · 日均可用 ¥Y" 文案。null = 不显示。 */
  totalSummary?: TotalSummary | null
  reserveEnabled?: boolean
  onReserveChange?: (enabled: boolean) => void
}

/**
 * 预算管理面板 —— 对齐 mobile budget_page:
 *   - 顶部"添加预算"按钮(弹 dialog 选 total/category)
 *   - 每条预算卡:类型/名称 + 进度条 + 金额 + 已用/剩余 + edit/delete
 *   - 总预算唯一(已存在则 dialog 锁定 total 选项)
 *   - 分类预算只能选 expense kind 顶级分类(对齐 mobile)
 *
 * 进度条颜色按使用率:<70% 绿 / 70-90% 黄 / 90-100% 橙 / >=100% 红,跟 mobile
 * `BudgetProgressBar._getColor` 配色对齐。
 */
export function BudgetsPanel({
  hideAmounts = false,
  budgets,
  categories,
  usageById,
  iconPreviewUrlByFileId,
  currency,
  form,
  onFormChange,
  onSubmit,
  onDelete,
  canManage,
  ledgerName,
  period,
  highlightId,
  suggestions,
  loadingSuggestions,
  onSuggest,
  totalSummary,
  reserveEnabled,
  onReserveChange,
}: BudgetsPanelProps) {
  const t = useT()
  const amountId = useId()
  const heading = [ledgerName, currency, period].filter(Boolean).join(' · ')
  useEffect(() => {
    if (highlightId && budgets.some(b => b.id === highlightId)) {
      document.getElementById('budget-' + highlightId)?.focus()
    }
  }, [highlightId, budgets])

  const [dialogOpen, setDialogOpen] = useState(false)
  const editor = useDialogAmounts(hideAmounts, dialogOpen)
  const [submitting, setSubmitting] = useState(false)
  const [categoryPickerOpen, setCategoryPickerOpen] = useState(false)
  const [pendingDelete, setPendingDelete] = useState<ReadBudget | null>(null)
  const [deleting, setDeleting] = useState(false)

  // 已存在 total 预算:dialog 进入时如果用户尝试切到 total,禁掉(对齐
  // mobile _hasTotalBudget guard)。允许编辑当前 total budget 自身。
  const totalBudgetExists = useMemo(
    () => budgets.some((b) => b.type === 'total'),
    [budgets],
  )
  // 已被分类预算占用的 categoryId 集合(用于新建分类预算时排除)。
  const usedCategoryIds = useMemo(() => {
    const set = new Set<string>()
    for (const b of budgets) {
      if (b.type === 'category' && b.category_id) set.add(b.category_id)
    }
    return set
  }, [budgets])

  const handleOpenCreate = () => {
    onFormChange({
      ...budgetDefaults(),
      // 已有 total 时默认进入 category 模式
      type: totalBudgetExists ? 'category' : 'total',
    })
    setDialogOpen(true)
  }

  const handleOpenEdit = (budget: ReadBudget) => {
    const cat = budget.category_id
      ? categories.find((c) => c.id === budget.category_id)
      : null
    onFormChange({
      editingId: budget.id,
      type: budget.type === 'category' ? 'category' : 'total',
      category_id: budget.category_id || '',
      category_name: cat?.name || budget.category_name || '',
      amount: String(budget.amount),
      start_day: String(budget.start_day || 1),
      period: (budget.period as BudgetForm['period']) || 'monthly',
    })
    setDialogOpen(true)
  }

  const handleSubmit = async () => {
    setSubmitting(true)
    try {
      const ok = await onSubmit()
      if (ok) setDialogOpen(false)
    } finally {
      setSubmitting(false)
    }
  }

  const handleConfirmDelete = async () => {
    if (!pendingDelete) return
    setDeleting(true)
    try {
      await onDelete(pendingDelete)
      setPendingDelete(null)
    } finally {
      setDeleting(false)
    }
  }

  // 把 category picker 限制成 expense kind + 顶级分类(level=1)+ 未被占用
  // (编辑当前预算时允许保留自身)。对齐 mobile budget_edit_page._selectCategory。
  const categoryPickerRows = useMemo(() => {
    return categories.filter((c) => {
      if (c.kind !== 'expense') return false
      if (Number(c.level) !== 1) return false
      // 编辑模式下保留自身 categoryId,新建则排除已占用
      if (form.editingId && form.category_id === c.id) return true
      if (usedCategoryIds.has(c.id)) return false
      return true
    })
  }, [categories, usedCategoryIds, form.editingId, form.category_id])

  const isCategoryType = form.type === 'category'
  const create = <Button size="sm" disabled={!canManage} onClick={handleOpenCreate}>
    {t('budgets.button.create')}
  </Button>
  const available = suggestions?.filter(s => !usedCategoryIds.has(s.id))

  return (
    <div className="space-y-4">
      {budgets.length > 0 && <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <p className="text-sm font-medium">{heading}</p>
          <p className="mt-1 text-xs text-muted-foreground">{t('budgets.desc')}</p>
        </div>
        {canManage && create}
      </div>}

      {budgets.length === 0 ? (
        <EmptyState
          icon={
            <svg
              width="28"
              height="28"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.8"
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <rect x="3" y="6" width="18" height="14" rx="2" />
              <path d="M3 10h18" />
            </svg>
          }
          title={t('budgets.empty')}
          description={heading}
          action={canManage ? create : undefined}
        />
      ) : (
        <div className="space-y-3">
          {/* total 卡片单独渲在最上,带"日均可用"hint */}
          {budgets
            .filter((b) => b.type === 'total')
            .map((b) => (
              <BudgetCard
                key={b.id}
                budget={b}
                hideAmounts={hideAmounts}
                category={null}
                highlighted={b.id === highlightId}
                used={usageById[b.id]?.used}
                currency={currency}
                iconPreviewUrlByFileId={iconPreviewUrlByFileId}
                summary={totalSummary || null}
                canManage={canManage}
                onEdit={() => handleOpenEdit(b)}
                onDelete={() => setPendingDelete(b)}
              />
            ))}
          {totalBudgetExists && onReserveChange ? (
            <label className="flex min-h-11 cursor-pointer items-center justify-between gap-3 border-b px-1 py-2 text-sm">
              {t('budgets.reserveToggle')}
              <input type="checkbox" role="switch" className="peer sr-only"
                checked={reserveEnabled} onChange={(event) => onReserveChange(event.target.checked)} />
              <span aria-hidden className="relative h-6 w-11 shrink-0 rounded-full bg-muted-foreground/40 after:absolute after:left-0.5 after:top-0.5 after:size-5 after:rounded-full after:bg-white after:shadow-sm after:transition-transform peer-checked:bg-primary peer-checked:after:translate-x-5 peer-focus-visible:ring-2 peer-focus-visible:ring-ring" />
            </label>
          ) : null}
          {/* category 预算列表：桌面端 2~3 列响应式卡片网格 */}
          {budgets.some((b) => b.type === 'category') ? (
            <div className="grid gap-3 [grid-template-columns:repeat(auto-fill,minmax(min(100%,17rem),1fr))]">
              {budgets
                .filter((b) => b.type === 'category')
                .map((b) => {
                  const cat = b.category_id
                    ? categories.find((c) => c.id === b.category_id)
                    : null
                  return (
                    <BudgetCard
                      key={b.id}
                      budget={b}
                      hideAmounts={hideAmounts}
                      category={cat || null}
                      highlighted={b.id === highlightId}
                      used={usageById[b.id]?.used}
                      currency={currency}
                      iconPreviewUrlByFileId={iconPreviewUrlByFileId}
                      summary={null}
                      canManage={canManage}
                      onEdit={() => handleOpenEdit(b)}
                      onDelete={() => setPendingDelete(b)}
                    />
                  )
                })}
            </div>
          ) : null}
        </div>
      )}

      {canManage && onSuggest && <section className="border-t border-border pt-4 text-sm">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <p className="text-xs text-muted-foreground">{t('budgets.suggest.hint')}</p>
          <Button size="sm" variant="outline" disabled={loadingSuggestions} onClick={onSuggest}>
            {t(loadingSuggestions ? 'common.loading' : 'budgets.suggest.load')}
          </Button>
        </div>
        {available && (available.length ? (
          <ul className="mt-2 divide-y">
            {available.map(item => <li key={item.id} className="flex items-center gap-3 py-2">
              <span className="mr-auto truncate">{item.name}</span>
              <Amount masked={hideAmounts} value={item.amount} currency={currency} />
              <Button size="sm" variant="ghost" onClick={() => {
                onFormChange({ ...budgetDefaults(), type: 'category', amount: String(item.amount),
                  category_id: item.id, category_name: item.name })
                setDialogOpen(true)
              }}>{t('budgets.suggest.review')}</Button>
            </li>)}
          </ul>
        ) : <p role="status" className="mt-3 text-muted-foreground">{t('budgets.suggest.empty')}</p>)}
      </section>}

      {/* 创建/编辑 dialog */}
      <Dialog open={dialogOpen} onOpenChange={setDialogOpen}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>
              {form.editingId ? t('budgets.button.update') : t('budgets.button.create')}
            </DialogTitle>
          </DialogHeader>
          <div className="space-y-3">
            {/* 类型选择 - 编辑模式锁定不可改 */}
            <div className="space-y-1">
              <Label>{t('budgets.field.type')}</Label>
              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  aria-pressed={!isCategoryType}
                  disabled={!!form.editingId || (totalBudgetExists && form.type !== 'total')}
                  onClick={() => onFormChange({ ...form, type: 'total' })}
                  className={[
                    'flex flex-col items-center gap-1 rounded-md border px-3 py-3 text-sm transition-colors disabled:cursor-not-allowed disabled:opacity-50',
                    form.type === 'total'
                      ? 'border-primary/60 bg-primary/10 text-primary'
                      : 'border-border/60 hover:bg-accent/40',
                  ].join(' ')}
                >
                  <Wallet aria-hidden size={24} />
                  <span>{t('budgets.type.total')}</span>
                </button>
                <button
                  type="button"
                  disabled={!!form.editingId}
                  aria-pressed={isCategoryType}
                  onClick={() => onFormChange({ ...form, type: 'category' })}
                  className={[
                    'flex flex-col items-center gap-1 rounded-md border px-3 py-3 text-sm transition-colors disabled:cursor-not-allowed disabled:opacity-50',
                    form.type === 'category'
                      ? 'border-primary/60 bg-primary/10 text-primary'
                      : 'border-border/60 hover:bg-accent/40',
                  ].join(' ')}
                >
                  <Shapes aria-hidden size={24} />
                  <span>{t('budgets.type.category')}</span>
                </button>
              </div>
            </div>

            {/* 分类选择 - 仅 type=category */}
            {isCategoryType ? (
              <div className="space-y-1">
                <Label>{t('budgets.field.category')}</Label>
                <button
                  type="button"
                  disabled={!!form.editingId}
                  onClick={() => setCategoryPickerOpen(true)}
                  className="flex h-10 w-full items-center justify-between gap-2 rounded-md border border-input bg-muted px-3 py-2 text-left text-sm shadow-sm transition-colors hover:bg-accent/40 disabled:cursor-not-allowed disabled:opacity-60"
                >
                  <span className={`truncate ${form.category_name ? '' : 'text-muted-foreground'}`}>
                    {form.category_name || t('budgets.placeholder.category')}
                  </span>
                  <span className="text-xs text-muted-foreground opacity-60">▾</span>
                </button>
              </div>
            ) : null}

            <div className="space-y-1">
              <Label htmlFor={amountId}>{t('budgets.field.amount')} · {currency}</Label>
              <div className="flex items-center gap-2">
                <Input
                  id={amountId}
                  aria-describedby={amountId + '-period'}
                  type={editor.masked ? 'text' : 'number'}
                  inputMode="decimal"
                  step="0.01"
                  min="0"
                  placeholder={editor.masked ? t('home.amountsHidden') : '0'}
                  readOnly={editor.masked}
                  value={editor.masked && form.amount ? '••••••' : form.amount}
                  onChange={(e) => onFormChange({ ...form, amount: e.target.value })}
                />
                {editor.toggle}
              </div>
              <p className="text-xs text-muted-foreground" id={amountId + '-period'}>{heading}</p>
            </div>

            {/* mobile budget_edit_page 把"周期 / 起始日"两个字段都隐藏了
                (默认 monthly + startDay=1),web 跟着锁定,避免双端 UI 不一致。
                form.start_day 一直保持默认 '1',提交时直接发 1 给 server。 */}
          </div>
          <DialogFooter>
            <Button variant="outline" disabled={submitting} onClick={() => setDialogOpen(false)}>
              {t('dialog.cancel')}
            </Button>
            <Button disabled={submitting || editor.masked || !canManage} onClick={() => void handleSubmit()}>
              {form.editingId ? t('budgets.button.update') : t('budgets.button.create')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <CategoryPickerDialog
        open={categoryPickerOpen}
        onClose={() => setCategoryPickerOpen(false)}
        kind="expense"
        rows={categoryPickerRows}
        iconPreviewUrlByFileId={iconPreviewUrlByFileId}
        selectedId={form.category_id || undefined}
        title={t('budgets.placeholder.category')}
        onSelect={(cat) =>
          onFormChange({
            ...form,
            category_id: cat.id,
            category_name: cat.name,
          })
        }
      />

      <ConfirmDialog
        open={pendingDelete !== null}
        onCancel={() => {
          if (!deleting) setPendingDelete(null)
        }}
        onConfirm={() => void handleConfirmDelete()}
        loading={deleting}
        title={t('budgets.delete.title')}
        description={t('budgets.delete.confirm')}
        confirmText={t('common.delete')}
        confirmVariant="destructive"
      />
    </div>
  )
}

function ReserveDetails({ total, items, period, currency, hideAmounts }: {
  hideAmounts: boolean
  total: number
  items: TotalSummary['items']
  period: TotalSummary['period']
  currency: string
}) {
  const t = useT()
  const [open, setOpen] = useState(false)
  const details = useDialogAmounts(hideAmounts, open)
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <button type="button" className="flex min-h-11 flex-wrap items-center gap-x-1 text-left hover:underline focus-visible:ring-2 focus-visible:ring-ring">
          <span>{t('budgets.reserved')}</span>
          <Amount masked={hideAmounts} value={total} currency={currency} size="sm" />
          <span className="font-medium text-primary">{t('budgets.reserveDetails')} ›</span>
        </button>
      </DialogTrigger>
      <DialogContent className="bottom-0 top-auto flex max-h-[88dvh] w-full translate-y-0 flex-col gap-3 rounded-b-none rounded-t-3xl px-5 pb-6 pt-3">
        <span aria-hidden className="mx-auto h-1 w-8 shrink-0 rounded-full bg-border" />
        <DialogHeader className="pr-6">
          <div className="flex items-center justify-between gap-2">
            <DialogTitle>{t('budgets.reserveTitle')}</DialogTitle>
            {details.toggle}
          </div>
          <DialogDescription>
            {period && `${period} · `}{t('budgets.reservePending')}
          </DialogDescription>
        </DialogHeader>
        {items?.length ? (
          <ul className="min-h-0 divide-y overflow-y-auto overscroll-contain">
            {items.map((item, index) => (
              <li key={`${item.due_date}-${index}`} className="flex items-center justify-between gap-3 py-3">
                <div className="min-w-0">
                  <div className="break-words text-sm font-semibold">{item.name}</div>
                  <time dateTime={item.due_date} className="text-xs text-muted-foreground">
                    {item.due_date.replace(/-/g, '/')}
                  </time>
                </div>
                <Amount masked={details.masked} value={item.amount} currency={currency} compact={false} bold />
              </li>
            ))}
          </ul>
        ) : (
          <p className="py-4 text-sm text-muted-foreground">
            {t(items == null ? 'budgets.reserveNoItems' : 'budgets.reserveEmpty')}
          </p>
        )}
        <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-t pt-3 text-sm">
          <span>{items == null ? t('budgets.reserveTotal') : t('budgets.reserveCount', { count: items.length })}</span>
          <Amount masked={details.masked} value={total} currency={currency} compact={false} size="lg" bold />
        </div>
      </DialogContent>
    </Dialog>
  )
}

/**
 * 单张预算卡片。total 类型多展示一行"剩余天数 · 日均可用"hint。
 */
function BudgetCard({
  budget,
  hideAmounts,
  category,
  used,
  highlighted,
  currency,
  iconPreviewUrlByFileId,
  summary,
  canManage,
  onEdit,
  onDelete,
}: {
  budget: ReadBudget
  hideAmounts: boolean
  category: WorkspaceCategory | null
  used?: number
  highlighted: boolean
  currency: string
  iconPreviewUrlByFileId?: Record<string, string>
  summary: TotalSummary | null
  canManage: boolean
  onEdit: () => void
  onDelete: () => void
}) {
  const t = useT()
  const isTotal = budget.type === 'total'
  const remaining = used == null ? null : budget.amount - used
  const ratio = used != null && budget.amount > 0 ? Math.min(used / budget.amount, 1) : 0
  // 颜色阈值跟 mobile BudgetProgressBar._getColor 一致
  const barColor =
    ratio >= 1.0
      ? 'bg-rose-700 dark:bg-rose-400'
      : ratio >= 0.9
        ? 'bg-rose-500'
        : ratio >= 0.7
          ? 'bg-amber-500'
          : 'bg-primary'

  const title = isTotal
    ? t('budgets.label.allLedger')
    : category?.name || budget.category_name || t('budgets.label.unknownCategory')

  const pct = used != null && budget.amount > 0 ? Math.round((used / budget.amount) * 100) : null

  return (
    <div
      id={'budget-' + budget.id}
      tabIndex={-1}
      className={`flex min-w-0 scroll-mt-28 flex-col justify-between rounded-xl ${
        isTotal ? 'bg-muted/40 p-4' : 'border border-border p-3.5'
      } ${highlighted ? 'ring-2 ring-primary' : ''}`}
    >
      <div className="relative">
        <div className="flex items-start gap-3">
          <span
            aria-hidden
            className={`flex shrink-0 items-center justify-center rounded-lg ${
              isTotal ? 'size-10 bg-primary/10 text-primary' : 'size-9 bg-muted text-primary'
            }`}
          >
            {isTotal ? (
              <Wallet aria-hidden size={24} />
            ) : (
              <CategoryIcon
                icon={category?.icon}
                fallbackLabel={title}
                iconType={category?.icon_type || 'material'}
                iconCloudFileId={category?.icon_cloud_file_id || null}
                iconPreviewUrlByFileId={iconPreviewUrlByFileId}
                size={22}
              />
            )}
          </span>
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-2">
              <span className={`truncate font-semibold ${isTotal ? 'text-base' : 'text-sm'}`}>{title}</span>
              {!budget.enabled ? (
                <span className="shrink-0 rounded-full bg-muted px-1.5 py-0.5 text-[10px] text-muted-foreground">
                  {t('budgets.disabled')}
                </span>
              ) : null}
            </div>
            <div className="mt-0.5 flex items-center gap-1.5 text-[11px] text-muted-foreground">
              <span>{t('budgets.period.monthly')}</span>
              {!hideAmounts && pct !== null ? (
                <>
                  <span aria-hidden>·</span>
                  <span className={`font-medium tabular-nums ${ratio >= 1 ? 'text-rose-600 dark:text-rose-400' : ''}`}>
                    {pct}%
                  </span>
                </>
              ) : null}
            </div>
          </div>
          <div className="shrink-0 text-right">
            <Amount masked={hideAmounts} value={budget.amount} currency={currency} size={isTotal ? 'lg' : 'md'} bold tone="default" />
          </div>
        </div>

        {used != null && remaining != null ? (
          <>
            {isTotal ? (
              <div className="mt-4 flex flex-wrap items-baseline justify-between gap-2">
                <div>
                  <div className="text-xs font-medium text-muted-foreground">
                    {t('budgets.remaining')}
                  </div>
                  <Amount
                    masked={hideAmounts}
                    value={remaining}
                    currency={currency}
                    size="2xl"
                    bold
                    showCurrency
                    tone={remaining >= 0 ? 'default' : 'negative'}
                    className="mt-0.5 block leading-tight tracking-tight"
                  />
                </div>
                <div className="text-right text-xs text-muted-foreground">
                  {t('budgets.used')}{' '}
                  <Amount masked={hideAmounts} value={used} currency={currency} size="sm" bold tone="default" />
                </div>
              </div>
            ) : null}

            {!hideAmounts && <div className="mt-3 h-1.5 overflow-hidden rounded-full bg-border">
              <div
                className={`h-full rounded-full transition-[width] ${barColor}`}
                style={{ width: `${Math.max(ratio > 0 ? 3 : 0, ratio * 100)}%` }}
              />
            </div>}

            {!isTotal ? (
              <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
                <span>
                  {t('budgets.used')}{' '}
                  <Amount masked={hideAmounts} value={used} currency={currency} size="sm" bold tone="default" />
                </span>
                <span>
                  {t('budgets.remaining')}{' '}
                  <Amount
                    masked={hideAmounts}
                    value={remaining}
                    currency={currency}
                    size="sm"
                    bold
                    tone={remaining >= 0 ? 'default' : 'negative'}
                  />
                </span>
              </div>
            ) : null}
          </>
        ) : (
          <p role="status" className="mt-3 text-xs text-muted-foreground">{t('budgets.used')} —</p>
        )}

        {isTotal && summary?.reserved != null && summary.disposable != null ? (
          <div className="mt-3 flex flex-wrap items-center justify-between gap-x-3 gap-y-1 border-t border-border/45 pt-2.5 text-xs text-muted-foreground">
            <ReserveDetails hideAmounts={hideAmounts} total={summary.reserved} items={summary.items}
              period={summary.period} currency={currency} />
            <span>{t('budgets.disposable')}{' '}
              <Amount masked={hideAmounts} value={summary.disposable} currency={currency} bold
                tone={summary.disposable < 0 ? 'negative' : 'default'} />
            </span>
          </div>
        ) : null}
        {isTotal && summary?.reserved === null ? (
          <p role="status" className="mt-2 text-xs text-muted-foreground">{t('budgets.reserveUnavailable')}</p>
        ) : null}
        {isTotal && summary && summary.dailyAvailable !== null ? (
          <div className="mt-2 flex flex-wrap items-center justify-between gap-2 text-xs">
            <span className="text-muted-foreground">
              {t('budgets.daysRemaining').replace('{n}', String(summary.daysRemaining))}
            </span>
            <span className="font-medium">
              {t('budgets.dailyAvailable')}{' '}
              <Amount masked={hideAmounts} value={summary.dailyAvailable} currency={currency} size="sm" bold tone="default" />
            </span>
          </div>
        ) : null}
      </div>

      {/* 操作按钮 */}
      <div className="mt-2 flex items-center justify-end gap-1">
        <Button size="sm" variant="ghost" className="h-8 px-2.5 text-xs" disabled={!canManage} onClick={onEdit}>
          {t('common.edit')}
        </Button>
        <Button size="sm" variant="ghost" className="h-8 px-2.5 text-xs text-destructive hover:bg-destructive/10 hover:text-destructive" disabled={!canManage} onClick={onDelete}>
          {t('common.delete')}
        </Button>
      </div>
    </div>
  )
}
