import { TransactionTable, type TableView } from '../components/TransactionTable'
import { ExpenseAllocation } from '../components/ExpenseAllocation'
import type { DebtKind } from '@beecount/api-client'
import { useEffect, useId, useRef, useState } from 'react'
import { ArrowUpDown, BookOpen, Coins, Receipt, Tag, TicketPercent } from 'lucide-react'

import {
  Badge,
  Button,
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  Input,
  Label,
  Pagination,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  useT
} from '@beecount/ui'

import type {
  AttachmentRef,
  ReadAccount,
  ReadCategory,
  ReadTag,
  ReadTransaction,
} from '@beecount/api-client'

import { TransactionAttachmentEditor, type TransactionAttachmentEditorHandle } from '../components/TransactionAttachmentEditor'
import { CurrencySelectorTrigger } from '../components/CurrencySelector'
import { useDialogAmounts } from '../components/AmountVisibility'
import { TransactionAccountGrid, TransactionCategoryGrid } from '../components/TransactionChoices'
import { TagChip } from '../components/TagChip'
import { canRecordAgain, copyTransactionDraft, nextTransactionDraft, sameTransferAccount, setTransferDestination, swapTransferAccounts, switchTransactionMode, transactionAmounts, transferRepayment, type TransactionModeMemory } from '../lib/transactionEditor'
import { TagPickerDialog } from '../components/TagPickerDialog'
import { TransactionList } from '../components/TransactionList'
import { transactionShortcut } from '../lib/transactionShortcuts'
import { useSingleFlight } from '../lib/singleFlight'
import { useHideRecordingTags, usePreferCategoryAccount } from '../lib/recordingPreferences'
import {
  TRANSACTION_TIME_MIN_LOCAL,
  datetimeLocalToIso,
  isAfterDatetimeLocal,
  isoToDatetimeLocal,
} from '../lib/transactionTime'
import { transactionAmountClass } from '../components/TransactionPresentation'
import { defaultFinancialDetails, type TxForm } from '../forms'

type TransactionsPanelProps = {
  form: TxForm
  /** 账本本位币(大写 ISO)。币种下拉默认值;选=本位币时 form.currency 存 ''。 */
  baseCurrency?: string
  /** v30 多币种:各币种对 baseCurrency 的汇率(1 quote ≈ x base),透传币种选择弹窗展示。 */
  currencyRates?: Record<string, number>
  rows: ReadTransaction[]
  total: number
  page: number
  pageSize: number
  accounts: ReadAccount[]
  categories: ReadCategory[]
  /** Keep history icons and labels on the complete dictionary. */
  pickerCategories?: ReadCategory[]
  tags: ReadTag[]
  ledgerOptions: Array<{ ledger_id: string; ledger_name: string }>
  writeLedgerId: string
  onWriteLedgerIdChange: (ledgerId: string) => void
  onPageChange: (page: number) => void
  onPageSizeChange: (pageSize: number) => void
  canWrite: boolean
  dictionariesLoading?: boolean
  showCreatorColumn?: boolean
  showLedgerColumn?: boolean
  onFormChange: (next: TxForm) => void
  /** Dialog 显隐由外层控制。新建/编辑入口都靠 parent 在 setOpen(true) 之前
   *  把 form 初始化好,然后 setOpen(true)。这样 page 可以把"新建交易"按钮
   *  跟搜索/筛选放同一行,跟内嵌在 panel 内的 onCreate 解耦。 */
  dialogOpen: boolean
  onDialogOpenChange: (open: boolean) => void
  onSave: (attachments?: AttachmentRef[]) => Promise<boolean> | boolean
  onUploadAttachment: (file: File) => Promise<AttachmentRef>
  onReset: () => void
  onReload: () => void
  onPreviewAttachment: (
    refs: AttachmentRef[],
    startIndex: number
  ) => Promise<void>
  resolveAttachmentPreviewUrl: (ref: AttachmentRef) => Promise<string | null>
  /** 自定义分类图标的预签预览 URL 字典,TransactionList 里每行 CategoryIcon
   *  用来拿 blob URL 显示云端上传的 PNG 图标。material icon 不需要。 */
  iconPreviewUrlByFileId?: Record<string, string>
  onEdit: (row: ReadTransaction) => void
  onDelete: (row: ReadTransaction) => void
  /** 行整体点击 → 打开详情弹窗。如果不传则点行无效果(保留兼容性)。 */
  onSelect?: (row: ReadTransaction) => void
  onAddForDate?: (day: string) => void
  /** dialogOnly:不渲染交易列表/分页,只挂编辑 Dialog + 内嵌 picker。
   *  让全局 edit 容器(GlobalEditTxDialog)能复用 panel 内置的所有字段渲染 +
   *  picker 联动逻辑,不必从头实现。 */
  dialogOnlyMode?: boolean
  /** 流水所在账本的本位币，可能与弹窗当前编辑的账本不同。 */
  transactionCurrency?: string
  tableView?: TableView
  hideAmounts?: boolean
  embedded?: boolean
  loadingRows?: boolean
  selectionMode?: boolean
  selectedIds?: Set<string>
  onToggleSelect?: (row: ReadTransaction, event: React.MouseEvent) => void
  /** §7 共享账本:开启后 tx 列表行末显示"谁记的"chip。 */
  showCreator?: boolean
  /** §7 共享账本:当前 caller user_id,自己创建+编辑的 tx 不显示 chip。 */
  currentUserId?: string | null
  /** 备注显示方式,透传到 TransactionList。默认 'category'。 */
  noteDisplayMode?: 'category' | 'note'
  /** 「显示交易时间」偏好:开启 → 列表行显示 `YYYY-MM-DD HH:mm:ss`;关闭(默认)→
   *  只显示日期 `YYYY-MM-DD`。透传到 TransactionList,详情弹窗不受影响。 */
  showTransactionTime?: boolean
}

type AttachmentCarouselCellProps = {
  attachments: AttachmentRef[]
  onPreviewAttachment: (
    refs: AttachmentRef[],
    startIndex: number
  ) => Promise<void>
  resolveAttachmentPreviewUrl: (ref: AttachmentRef) => Promise<string | null>
  partialLabel: string
  metadataOnlyLabel: string
  notPreviewableLabel: string
  prevLabel: string
  nextLabel: string
}

function AttachmentCarouselCell({
  attachments,
  onPreviewAttachment,
  resolveAttachmentPreviewUrl,
  partialLabel,
  metadataOnlyLabel,
  notPreviewableLabel,
  prevLabel,
  nextLabel
}: AttachmentCarouselCellProps) {
  const [index, setIndex] = useState(0)
  const [previewUrl, setPreviewUrl] = useState<string | null>(null)
  const [loading, setLoading] = useState(false)

  const readyAttachments = attachments.filter(
    (attachment) => typeof attachment.cloudFileId === 'string' && attachment.cloudFileId.trim().length > 0
  )
  const current = readyAttachments[index]

  useEffect(() => {
    if (readyAttachments.length === 0) {
      setIndex(0)
      return
    }
    if (index >= readyAttachments.length) {
      setIndex(0)
    }
  }, [index, readyAttachments.length])

  useEffect(() => {
    let cancelled = false
    if (!current) {
      setPreviewUrl(null)
      setLoading(false)
      return () => {
        cancelled = true
      }
    }
    setLoading(true)
    void resolveAttachmentPreviewUrl(current)
      .then((url) => {
        if (cancelled) return
        setPreviewUrl(url)
      })
      .finally(() => {
        if (cancelled) return
        setLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [current, resolveAttachmentPreviewUrl])

  if (attachments.length === 0) return <>-</>

  if (readyAttachments.length === 0) {
    return (
      <div className="flex items-center gap-2">
        <Badge variant="secondary">{attachments.length}</Badge>
        <span className="text-xs text-muted-foreground">{metadataOnlyLabel}</span>
      </div>
    )
  }

  return (
    <div className="space-y-2">
      <div className="relative h-24 w-40 overflow-hidden rounded-md border border-border/70 bg-muted/30">
        {previewUrl ? (
          <img
            alt={current?.originalName || current?.fileName || 'attachment-preview'}
            className="h-full w-full cursor-zoom-in object-cover"
            src={previewUrl}
            onClick={() => {
              if (!current) return
              void onPreviewAttachment(readyAttachments, index)
            }}
          />
        ) : (
          <div className="flex h-full items-center justify-center px-2 text-center text-[11px] text-muted-foreground">
            {loading ? '...' : notPreviewableLabel}
          </div>
        )}
        {readyAttachments.length > 1 ? (
          <>
            <Button
              aria-label={prevLabel}
              className="absolute left-1 top-1/2 h-6 w-6 -translate-y-1/2 bg-background/90 p-0"
              size="icon"
              type="button"
              variant="outline"
              onClick={() =>
                setIndex((prev) => (prev - 1 + readyAttachments.length) % readyAttachments.length)
              }
            >
              ‹
            </Button>
            <Button
              aria-label={nextLabel}
              className="absolute right-1 top-1/2 h-6 w-6 -translate-y-1/2 bg-background/90 p-0"
              size="icon"
              type="button"
              variant="outline"
              onClick={() => setIndex((prev) => (prev + 1) % readyAttachments.length)}
            >
              ›
            </Button>
          </>
        ) : null}
      </div>
      <div className="flex items-center gap-2">
        <Badge variant="default">{attachments.length}</Badge>
        {readyAttachments.length > 0 ? (
          <span className="text-xs text-muted-foreground">
            {Math.min(index + 1, readyAttachments.length)}/{readyAttachments.length}
          </span>
        ) : null}
        {readyAttachments.length < attachments.length ? (
          <span className="text-xs text-muted-foreground">{partialLabel}</span>
        ) : null}
      </div>
    </div>
  )
}

export function TransactionsPanel({
  form,
  baseCurrency = 'CNY',
  currencyRates,
  rows,
  total,
  page,
  pageSize,
  accounts,
  categories,
  pickerCategories = categories,
  tags,
  ledgerOptions,
  writeLedgerId,
  onWriteLedgerIdChange,
  onPageChange,
  onPageSizeChange,
  canWrite,
  dictionariesLoading = false,
  showCreatorColumn = false,
  showLedgerColumn = false,
  onFormChange,
  dialogOpen,
  onDialogOpenChange,
  onSave,
  onUploadAttachment,
  onReset,
  onReload,
  onPreviewAttachment,
  resolveAttachmentPreviewUrl,
  iconPreviewUrlByFileId,
  onEdit,
  onDelete,
  onSelect,
  onAddForDate,
  dialogOnlyMode,
  transactionCurrency,
  tableView,
  hideAmounts,
  embedded,
  loadingRows,
  selectionMode = false,
  selectedIds,
  onToggleSelect,
  showCreator = false,
  currentUserId,
  noteDisplayMode = 'category',
  showTransactionTime = false
}: TransactionsPanelProps) {
  const t = useT()
  const open = dialogOpen
  const setOpen = (next: boolean) => { if (!saving) onDialogOpenChange(next) }
  // #166:时间控件选不到未来时间 —— 上限定格在弹窗打开时刻。
  const [draftNumber, setDraftNumber] = useState(0)
  const openedAtLocal = useOpenedAtLocal(open ? draftNumber : null)
  // 进入时间控件时的表单值。键入是逐位进行的(例如在年份段键入 2027,中途会出现
  // 0002 / 0020 这些进行中的值),一旦最终越界被丢弃,要回到的是这个值而不是中途值。
  const timeEditBaseRef = useRef<string | null>(null)
  const [selectingImages, setSelectingImages] = useState(false)
  const attachmentEditor = useRef<TransactionAttachmentEditorHandle>(null)
  const [tagPickerOpen, setTagPickerOpen] = useState(false)
  // #450:保存是网络请求,请求返回前的连点会重复建交易 —— 单飞守卫 + 按钮禁用。
  const { saving, guard } = useSingleFlight()
  const amountId = useId()
  const timeId = useId()
  const noteId = useId()
  const categorySearchId = useId()
  const focusInput = (id: string, autoFocus?: Event) => {
    const input = document.getElementById(id) as HTMLInputElement | null
    if (!input || input.matches(':disabled')) return
    autoFocus?.preventDefault()
    input.focus({ preventScroll: !!autoFocus })
    input.select()
  }
  // Controlled pickers have no Radix trigger to restore focus to. Avoid opening a touch keyboard.
  const focusAmountOnDesktop = (event?: Event) => {
    if (window.matchMedia('(pointer: fine)').matches) focusInput(amountId, event)
  }
  const modes = useRef<TransactionModeMemory>({})
  useEffect(() => {
    modes.current = {}
  }, [open, form.editingId, writeLedgerId])

  const dayRange = { previous: page > 1, next: page * pageSize < total }
  const isTransfer = form.tx_type === 'transfer'
  const linkedReceipt = form.financial_details?.settlement_kind
  // 非转账允许不选账户（与 mobile 保持一致，tx.accountId 本来就是 nullable）；
  // 转账必须两端都选（否则无法表达方向）。
  const hasAccounts = Boolean(form.from_account_name.trim() && form.to_account_name.trim())
  const validLinks = isTransfer ? hasAccounts && !sameTransferAccount(form)
    : linkedReceipt ? Boolean(form.account_name.trim()) : Boolean(form.category_name.trim())
  const ledger = ledgerOptions.find((option) => option.ledger_id === writeLedgerId)
  const canSubmit = !!ledger && (!form.editingLedgerId || form.editingLedgerId === writeLedgerId) &&
    validLinks && !dictionariesLoading && canWrite && !saving && !selectingImages
  const selectedTags = form.tags
  const [hideRecordingTags] = useHideRecordingTags()
  const [preferCategoryAccount] = usePreferCategoryAccount()
  const [adjustment, setAdjustment] = useState<'fee_minor' | 'discount_minor' | null>(null)
  const [adjustmentValue, setAdjustmentValue] = useState('')
  const [deductFee, setDeductFee] = useState(false)
  const financial = form.financial_details || defaultFinancialDetails
  const linkedDebt = Boolean(financial.debt_origin_id)
  const amounts = transactionAmounts(form, accounts)
  const repayment = transferRepayment(form, accounts)
  const suggested = !!linkedReceipt && !form.editingId && !!form.settlementDefaultMinor
  const { masked: maskReceipt, toggle: toggleReceipt } = useDialogAmounts(!!linkedReceipt && !!hideAmounts, open)
  const adjustmentLabel = adjustment === 'fee_minor' ? t('recording.fee') : t('recording.discount')
  const parsedAdjustment = Math.round(Number(adjustmentValue.replace(',', '.')) * 100)
  const validAdjustment = /^\d+(?:[.,]\d{0,2})?$/.test(adjustmentValue) && Number.isSafeInteger(parsedAdjustment)
  const openAdjustment = (field: 'fee_minor' | 'discount_minor') => {
    setAdjustmentValue((financial[field] / 100).toFixed(2))
    setDeductFee(financial.fee_mode === 'deducted')
    setAdjustment(field)
  }
  const saveAdjustment = (value: number) => {
    if (!adjustment) return
    onFormChange({
      ...form,
      financial_details: {
        ...financial,
        [adjustment]: value,
        fee_mode: adjustment === 'fee_minor' ? (deductFee ? 'deducted' : 'added') : financial.fee_mode,
      },
    })
    setAdjustment(null)
  }
  const allowAgain = canRecordAgain(form)
  useEffect(() => {
    if (!draftNumber) return
    const frame = requestAnimationFrame(() => {
      const amount = document.getElementById(amountId)
      amount?.focus({ preventScroll: true })
      amount?.scrollIntoView({ block: 'nearest' })
    })
    return () => cancelAnimationFrame(frame)
  }, [draftNumber, amountId])

  const submit = (again = false) => {
    if (!canSubmit || !amounts || (again && !allowAgain)) return
    void guard(async () => {
      const refs = await attachmentEditor.current?.prepare()
      if (!refs || !await onSave(refs)) return
      if (!again) {
        onDialogOpenChange(false)
        onReset()
        return
      }
      modes.current = {}
      timeEditBaseRef.current = null
      const next = nextTransactionDraft(form)
      // 连续记账时保留同分类选择，换分类后可继续使用新分类的历史账户。
      if (preferCategoryAccount && next.category_id && !isTransfer) next.accountSource = 'category'
      onFormChange(next)
      // Remount the draft fields to release attachment URLs, searches and local allocation edits.
      setDraftNumber((value) => value + 1)
    })
  }
  const changeCurrency = (code: string) => {
    if (code === (form.currency || baseCurrency)) return
    modes.current = {}
    onFormChange({
      ...setTransferDestination(form),
      currency: code === baseCurrency ? '' : code,
      account_id: '', account_name: '', accountSource: undefined,
      from_account_id: '', from_account_name: '',
    })
  }
  const changeLedger = (ledgerId: string) => {
    if (ledgerId === writeLedgerId || form.editingId || linkedReceipt || linkedDebt) return
    modes.current = {}
    onFormChange({
      ...form, financial_details: { ...financial, is_repayment: undefined, splits: undefined, shares: undefined, refund_category_id: undefined, payer: undefined }, category_id: '', category_name: '', tags: [],
      account_id: '', account_name: '', accountSource: undefined, from_account_id: '', from_account_name: '',
      to_account_id: '', to_account_name: '',
    })
    onWriteLedgerIdChange(ledgerId)
  }

  return (
    <>
      {/* dialogOnlyMode: 全局编辑容器复用本 panel 的 Dialog + picker 联动,
          不渲染列表 / 分页。 */}
      {dialogOnlyMode ? null : (
        <div className={embedded ? undefined : "rounded-xl border border-border/50 bg-card"}>
          {tableView && transactionCurrency && rows.length > 0 ? (
            <TransactionTable {...tableView} rows={rows} currency={transactionCurrency} categories={categories}
              onAddForDate={onAddForDate}
              dayRange={dayRange}
              actions={{
                canManage: row => canWrite && !tableView?.selectionDisabled && ledgerOptions.some(option => option.ledger_id === row.ledger_id),
                edit: onEdit,
                remove: onDelete,
                copy: row => {
                  const draft = copyTransactionDraft(row)
                  if (!draft || !row.ledger_id) return
                  onWriteLedgerIdChange(row.ledger_id)
                  onFormChange(draft)
                  setOpen(true)
                },
              }}
              iconPreviewUrlByFileId={iconPreviewUrlByFileId} hideAmounts={hideAmounts}
              showTransactionTime={showTransactionTime} showCreator={showCreator} currentUserId={currentUserId}
              selectionMode={selectionMode} selectedIds={selectedIds} onToggleSelect={onToggleSelect} onSelect={onSelect} />
          ) : <TransactionList
            loading={loadingRows}
            hideAmounts={hideAmounts}
            items={rows}
            dayCards={transactionCurrency ? { currency: transactionCurrency, dayRange } : undefined}
            tags={tags}
            categories={categories}
            iconPreviewUrlByFileId={iconPreviewUrlByFileId}
            variant="default"
            showCreator={showCreator}
            currentUserId={currentUserId}
            noteDisplayMode={noteDisplayMode}
            showTransactionTime={showTransactionTime}
            canManage={(row) => canWrite && ledgerOptions.some((option) => option.ledger_id === row.ledger_id)}
            onEdit={(row) => {
              onEdit(row)
              setOpen(true)
            }}
            onDelete={onDelete}
            onSelect={onSelect}
            onAddForDate={onAddForDate}
            onPreviewAttachment={onPreviewAttachment}
            resolveAttachmentPreviewUrl={resolveAttachmentPreviewUrl}
            selectionMode={selectionMode}
            selectedIds={selectedIds}
            onToggleSelect={onToggleSelect}
          />}
          <Pagination
            page={page}
            pageSize={pageSize}
            total={total}
            onPageChange={onPageChange}
            onPageSizeChange={onPageSizeChange}
          />
        </div>
      )}

      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent
          className={`flex max-h-[92dvh] flex-col gap-0 overflow-hidden p-0 ${linkedReceipt ? 'max-w-lg' : 'max-w-4xl'}`}
          onOpenAutoFocus={focusAmountOnDesktop}
          onKeyDown={(event) => {
            const target = event.target as HTMLElement
            if (event.defaultPrevented || !event.currentTarget.contains(target) || tagPickerOpen || adjustment ||
              target.closest('[role="dialog"]') !== event.currentTarget) return
            if (event.repeat && event.key === 'Enter') {
              event.preventDefault()
              return
            }
            // Leave Enter on buttons, date pickers, category search and menus to the focused control.
            const plainEnter = target.id === amountId || target.id === noteId || target === event.currentTarget
            const action = transactionShortcut(event.nativeEvent, plainEnter)
            if (!action) return
            if (action === 'save' || action === 'again') {
              event.preventDefault()
              submit(action === 'again')
              return
            }
            if (saving || selectingImages) return
            if (action === 'amount' || action === 'note' || action === 'category') {
              if (action === 'category' && (linkedReceipt || isTransfer || dictionariesLoading)) return
              event.preventDefault()
              focusInput(action === 'amount' ? amountId : action === 'note' ? noteId : categorySearchId)
              return
            }
            if (!linkedReceipt && !linkedDebt) {
              event.preventDefault()
              onFormChange(switchTransactionMode(form, action, modes.current))
              focusInput(amountId)
            }
          }}
        >
          <DialogHeader className="border-b border-border/70 px-4 py-4 md:px-6">
            <div className="flex items-center justify-between gap-2 pr-6">
              <DialogTitle className="shrink-0">{linkedReceipt
                ? t(linkedReceipt === 'refund' ? 'recording.registerRefund' : 'recording.registerReimbursement')
                : form.editingId ? t('transactions.button.update') : t('transactions.button.create')}</DialogTitle>
              {form.editingId || linkedReceipt || linkedDebt || ledgerOptions.length < 2 ? (
                <span className="flex min-w-0 items-center gap-1.5 text-sm text-muted-foreground">
                  <BookOpen size={15} className="shrink-0" aria-hidden />
                  <span className="truncate">{ledger?.ledger_name || t('shell.ledger')}</span>
                </span>
              ) : (
                <Select value={writeLedgerId || undefined} onValueChange={changeLedger} disabled={saving || selectingImages}>
                  <SelectTrigger aria-label={t('shell.ledger')} className="h-8 w-auto min-w-0 max-w-[50%] gap-2 [&>span]:truncate">
                    <BookOpen size={15} className="shrink-0" aria-hidden />
                    <SelectValue placeholder={t('shell.ledger')} />
                  </SelectTrigger>
                  <SelectContent>
                    {ledgerOptions.map((item) => (
                      <SelectItem key={item.ledger_id} value={item.ledger_id}>{item.ledger_name}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              )}
            </div>
            {!linkedReceipt && !linkedDebt && (
              <div role="group" aria-label={t('transactions.table.type')}
                className="grid w-full grid-cols-3 gap-1 self-center rounded-xl bg-muted/80 p-1 sm:w-96">
                {(['expense', 'income', 'transfer'] as const).map((type, index) => (
                  <button key={type} type="button" aria-pressed={form.tx_type === type}
                    aria-keyshortcuts={'Alt+' + (index + 1)} title={t('enum.txType.' + type) + ' (Alt+' + (index + 1) + ')'}
                    disabled={saving || selectingImages}
                    className="rounded-lg px-3 py-2 text-sm font-medium text-muted-foreground hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring aria-pressed:bg-secondary aria-pressed:text-secondary-foreground"
                    onClick={() => {
                      onFormChange(switchTransactionMode(form, type, modes.current))
                      focusAmountOnDesktop()
                    }}>
                    {t('enum.txType.' + type)}
                  </button>
                ))}
              </div>
            )}
          </DialogHeader>
          <div className="min-h-0 overflow-y-auto">
            <fieldset key={draftNumber} disabled={saving || selectingImages} className={`grid min-w-0 gap-4 p-4 md:gap-6 md:p-6 ${linkedReceipt ? '' : 'md:grid-cols-2'}`}>
              {isTransfer ? (
                <div className="min-w-0 space-y-3">
                  <TransactionAccountGrid label={t('transactions.placeholder.fromAccountName')} rows={accounts}
                    name={form.from_account_name} id={form.from_account_id} disabled={dictionariesLoading}
                    onSelect={(row) => {
                      if (!row) return
                      const next = { ...form, from_account_name: row.name, from_account_id: row.id }
                      onFormChange(sameTransferAccount(next) ? setTransferDestination(next) : next)
                    }} />
                  <div className="flex items-center gap-3">
                    <div className="h-px flex-1 bg-border" />
                    <Button type="button" variant="outline" size="sm" className="gap-2 rounded-full"
                      disabled={dictionariesLoading || !(form.from_account_name || form.to_account_name)}
                      onClick={() => onFormChange(swapTransferAccounts(form))}>
                      <ArrowUpDown size={14} aria-hidden />{t('transactions.editor.swap')}
                    </Button>
                    <div className="h-px flex-1 bg-border" />
                  </div>
                  <TransactionAccountGrid label={t('transactions.placeholder.toAccountName')} rows={accounts}
                    name={form.to_account_name} id={form.to_account_id} disabled={dictionariesLoading}
                    excludeId={form.from_account_id || accounts.find((row) => row.name === form.from_account_name)?.id}
                    onSelect={(row) => {
                      if (!row) return
                      onFormChange(setTransferDestination(form, row))
                      focusAmountOnDesktop()
                    }} />
                  {!financial.debt_kind && (
                    <label className="flex cursor-pointer items-start gap-3 rounded-xl bg-muted/40 px-3 py-2.5 hover:bg-muted">
                      <input type="checkbox" checked={!!repayment} disabled={dictionariesLoading}
                        aria-label={t('recording.markRepayment')}
                        className="mt-0.5 size-4 shrink-0 cursor-pointer accent-primary"
                        onChange={(e) => onFormChange({
                          ...form, financial_details: { ...financial, is_repayment: e.target.checked },
                        })} />
                      <span className="space-y-1">
                        <span className="block text-sm font-medium">{t('recording.markRepayment')}</span>
                        <span className="block text-xs leading-relaxed text-muted-foreground">{t('recording.markRepaymentHint')}</span>
                      </span>
                    </label>
                  )}
                  <div className="space-y-1">
                    <Label>{t('recording.debtType')}</Label>
                    <Select value={financial.debt_kind ?? 'none'} disabled={linkedDebt}
                      onValueChange={(value) => onFormChange({
                        ...form,
                        financial_details: { ...financial, is_repayment: undefined, debt_kind: value === 'none' ? undefined : value as DebtKind },
                      })}>
                      <SelectTrigger aria-label={t('recording.debtType')}><SelectValue /></SelectTrigger>
                      <SelectContent>
                        <SelectItem value="none">{t(repayment ? 'recording.repayment' : 'enum.txType.transfer')}</SelectItem>
                        {(['borrow', 'lend', 'repay', 'collect'] as const).map((kind) => (
                          <SelectItem key={kind} value={kind}>{t(`recording.debt.${kind}`)}</SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                  {hasAccounts && sameTransferAccount(form) && (
                    <p className="text-sm text-destructive">{t('transactions.error.transferAccountsDifferent')}</p>
                  )}
                </div>
              ) : !linkedReceipt && (
                <TransactionCategoryGrid key={writeLedgerId + form.tx_type} kind={form.tx_type === 'income' ? 'income' : 'expense'}
                  searchId={categorySearchId}
                  rows={pickerCategories} id={form.category_id} name={form.category_name} loading={dictionariesLoading}
                  iconPreviewUrlByFileId={iconPreviewUrlByFileId}
                  onSelect={(row) => {
                    onFormChange({ ...form, category_id: row.id, category_name: row.name.trim(), category_kind: form.tx_type })
                    focusAmountOnDesktop()
                  }} />
              )}

              <div className="min-w-0 space-y-3">
                <div className="space-y-1">
                  <div className="flex items-center gap-1">
                    <Label htmlFor={amountId}>{t('transactions.table.amount')}</Label>
                    {toggleReceipt}
                  </div>
                  <div className="flex items-center gap-2">
                    <Input id={amountId} aria-keyshortcuts="Alt+A" title={t('transactions.table.amount') + ' (Alt+A)'}
                      inputMode="decimal" enterKeyHint="done" className={`h-14 min-w-0 flex-1 rounded-xl border-transparent bg-muted/70 text-2xl font-semibold tracking-tight tabular-nums focus-visible:bg-card sm:text-[28px] ${transactionAmountClass(form)} ${suggested ? 'placeholder:font-normal placeholder:opacity-75' : ''}`}
                      type={maskReceipt ? 'password' : 'text'} autoComplete={linkedReceipt ? 'off' : undefined}
                      placeholder={suggested && !form.amount && amounts
                        ? maskReceipt ? '••••••' : amounts.amount.toFixed(2)
                        : t('transactions.placeholder.amount')} value={form.amount}
                      onChange={(e) => onFormChange({ ...form, amount: e.target.value })} />
                    <CurrencySelectorTrigger className="h-14 w-[38%] shrink-0 rounded-xl" value={form.currency || baseCurrency}
                      disabled={!!linkedReceipt || linkedDebt} onChange={changeCurrency}
                      onCloseAutoFocus={focusAmountOnDesktop}
                      ratesToBase={currencyRates} rateBase={baseCurrency} />
                  </div>
                </div>
                {!isTransfer && (
                  <TransactionAccountGrid label={t('transactions.table.account')} rows={accounts}
                    name={form.account_name} id={form.account_id} optional={!linkedReceipt}
                    disabled={dictionariesLoading}
                    onSelect={(row) => {
                      onFormChange({ ...form, accountSource: 'manual', account_name: row?.name || '', account_id: row?.id || '' })
                      focusAmountOnDesktop()
                    }} />
                )}
                <div className="min-w-0 space-y-1">
                  <Label htmlFor={timeId}>{t('transactions.table.time')}</Label>
                  {/* #166:step=1 才能输入 / 回显到秒(step=60 时浏览器把控件值的秒抹成
                      00,来自 App 的秒一经编辑就丢)。max = 弹窗打开时刻,选择器里选不到
                      未来;键盘硬输越界时浏览器只标红不拦 onChange,所以在 onChange 里
                      再 clamp 一次。 */}
                  <Input
                    id={timeId} className="min-w-0" type="datetime-local"
                    step={1}
                    min={TRANSACTION_TIME_MIN_LOCAL}
                    max={openedAtLocal ?? undefined}
                    value={isoToDatetimeLocal(form.happened_at)}
                    onFocus={() => {
                      timeEditBaseRef.current = form.happened_at
                    }}
                    onChange={(e) => {
                      const next = e.target.value
                      if (isAfterDatetimeLocal(next, openedAtLocal)) {
                        // 越界:丢弃这次编辑,回到进入时间控件时的值。没拿到焦点事件就退回
                        // 当前表单值。DOM 里已经是越界值,受控值不变时不会重渲染,必须手动写回。
                        const original = timeEditBaseRef.current ?? form.happened_at
                        e.target.value = isoToDatetimeLocal(original)
                        if (original !== form.happened_at) {
                          onFormChange({ ...form, happened_at: original })
                        }
                        return
                      }
                      onFormChange({
                        ...form,
                        happened_at: datetimeLocalToIso(next, form.happened_at)
                      })
                    }}
                  />
                </div>
                <div className="space-y-1">
                  <Label htmlFor={noteId}>{t('transactions.table.note')}</Label>
                  <Input id={noteId} aria-keyshortcuts="Alt+M" title={t('transactions.table.note') + ' (Alt+M)'}
                    enterKeyHint="done" placeholder={t('transactions.placeholder.note')} value={form.note}
                    onChange={(e) => onFormChange({ ...form, note: e.target.value })} />
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  {!hideRecordingTags && (
                    <Button type="button" size="sm" className="gap-1.5" variant={selectedTags.length ? 'secondary' : 'outline'}
                      disabled={dictionariesLoading} title={t('transactions.placeholder.tags')}
                      aria-label={t('transactions.placeholder.tags')} aria-pressed={selectedTags.length > 0}
                      onClick={() => setTagPickerOpen(true)}><Tag size={16} aria-hidden />{t('detail.transaction.tags')}</Button>
                  )}
                  {form.tx_type === 'expense' && (
                    <Button type="button" size="sm" className="gap-1.5" variant={financial.reimbursable ? 'secondary' : 'outline'}
                      title={t('recording.reimburse')} aria-label={t('recording.reimburse')} aria-pressed={financial.reimbursable}
                      onClick={() => onFormChange({ ...form, financial_details: { ...financial, reimbursable: !financial.reimbursable, reimbursement_closed: false } })}>
                      <Receipt size={16} aria-hidden />{t('recording.reimburse')}
                    </Button>
                  )}
                  {isTransfer && (
                    <Button type="button" size="sm" className="gap-1.5" variant={financial.fee_minor ? 'secondary' : 'outline'}
                      title={t('recording.fee')} aria-label={t('recording.fee')} aria-pressed={financial.fee_minor > 0}
                      onClick={() => openAdjustment('fee_minor')}><Coins size={16} aria-hidden />{t('recording.fee')}
                      {financial.fee_minor > 0 && <span className="text-expense">{(financial.fee_minor / 100).toFixed(2)}</span>}</Button>
                  )}
                  {form.tx_type !== 'income' && (
                    <Button type="button" size="sm" className="gap-1.5" variant={financial.discount_minor ? 'secondary' : 'outline'}
                      title={t('recording.discount')} aria-label={t('recording.discount')} aria-pressed={financial.discount_minor > 0}
                      onClick={() => openAdjustment('discount_minor')}><TicketPercent size={16} aria-hidden />{t('recording.discount')}
                      {financial.discount_minor > 0 && (financial.discount_minor / 100).toFixed(2)}</Button>
                  )}
                  {form.tx_type === 'expense' && <ExpenseAllocation form={form} categories={pickerCategories} onChange={onFormChange} />}
                  {(financial.discount_minor > 0 || financial.fee_minor > 0) && (
                    <span className="w-full text-sm text-muted-foreground" aria-live="polite">
                      {amounts
                        ? `${t('recording.actualDebit')} ${amounts.debit.toFixed(2)}${isTransfer ? ` · ${t('recording.received')} ${amounts.amount.toFixed(2)}` : ''}`
                        : t('transactions.error.amountInvalid')}
                    </span>
                  )}
                </div>
                {!hideRecordingTags && selectedTags.length > 0 && (
                  <div className="flex flex-wrap gap-1.5">
                    {selectedTags.map((name) => (
                      <TagChip key={name} name={name} color={tags.find((tag) => tag.name === name)?.color} />
                    ))}
                  </div>
                )}
                {!isTransfer && (
                  <div className="flex flex-wrap gap-2">
                    {(['exclude_from_stats', 'exclude_from_budget'] as const).map((flag) => {
                      if (flag === 'exclude_from_budget' && form.tx_type !== 'expense') return null
                      const label = t(flag === 'exclude_from_stats' ? 'txFlagExcludeFromStats' : 'txFlagExcludeFromBudget')
                      return (
                        <button key={flag} type="button" role="switch" aria-checked={form[flag]}
                          onClick={() => onFormChange({ ...form, [flag]: !form[flag] })}
                          className="flex flex-auto items-center justify-between gap-2 rounded-lg bg-muted/40 px-3 py-2 text-sm hover:bg-muted">
                          {label}
                          <span aria-hidden className={`relative inline-flex h-5 w-9 shrink-0 items-center rounded-full transition-colors ${form[flag] ? 'bg-primary' : 'bg-muted-foreground/30'}`}>
                            <span className={`inline-block h-4 w-4 rounded-full bg-white shadow transition-transform ${form[flag] ? 'translate-x-[18px]' : 'translate-x-0.5'}`} />
                          </span>
                        </button>
                      )
                    })}
                  </div>
                )}
                {open ? <TransactionAttachmentEditor
                  key={form.editingId || 'new'}
                  ledgerId={writeLedgerId}
                  ref={attachmentEditor}
                  attachments={form.attachments}
                  disabled={!canWrite || saving || selectingImages || !writeLedgerId}
                  onSelectingChange={setSelectingImages}
                  localOnly={form.editingId?.startsWith('local:')}
                  upload={onUploadAttachment}
                  resolvePreview={resolveAttachmentPreviewUrl}
                /> : null}
              </div>
            </fieldset>
          </div>
          <DialogFooter className="shrink-0 flex-wrap gap-1.5 border-t border-border bg-card px-3 py-3 sm:gap-2 md:px-6 md:py-4">
            <span className="mr-auto hidden flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground sm:flex">
              <span className="inline-flex items-center gap-1"><kbd className="rounded border px-1.5 py-0.5">Enter</kbd>{t('common.save')}</span>
              {allowAgain && <span className="inline-flex items-center gap-1">
                <kbd className="rounded border px-1.5 py-0.5">Ctrl / ⌘ + Enter</kbd>{t('transactions.button.saveNext')}
              </span>}
            </span>
            <Button
              variant="outline"
              className="px-2.5 sm:px-4"
              disabled={saving}
              onClick={() => {
                onReset()
                setOpen(false)
              }}
            >
              {t('dialog.cancel')}
            </Button>
            {allowAgain && (
              <Button type="button" variant="secondary" className="px-2.5 sm:px-4"
                disabled={!canSubmit || !amounts} onClick={() => submit(true)} aria-keyshortcuts="Control+Enter Meta+Enter">
                {t('transactions.button.saveNext')}
              </Button>
            )}
            <Button className="px-2.5 sm:px-4" disabled={!canSubmit || !amounts} onClick={() => submit()} aria-keyshortcuts="Enter">
              {form.editingId ? t('transactions.button.update') : t('transactions.button.create')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={adjustment !== null} onOpenChange={(open) => { if (!open) setAdjustment(null) }}>
        <DialogContent className="max-w-xs" onCloseAutoFocus={focusAmountOnDesktop}>
          <DialogHeader><DialogTitle>{adjustmentLabel}</DialogTitle></DialogHeader>
          <Input aria-label={adjustmentLabel} inputMode="decimal" enterKeyHint="done" value={adjustmentValue}
            onKeyDown={event => {
              if (transactionShortcut(event.nativeEvent, true) !== 'save') return
              event.preventDefault()
              if (validAdjustment) saveAdjustment(parsedAdjustment)
            }}
            className={adjustment === 'fee_minor' ? 'text-expense' : undefined}
            onChange={(event) => setAdjustmentValue(event.target.value.trim())} />
          {adjustment === 'fee_minor' && (
            <label className="flex items-center gap-2 text-sm">
              <input type="checkbox" checked={deductFee} onChange={(event) => setDeductFee(event.target.checked)} />
              {t('recording.deductFee')}
            </label>
          )}
          <DialogFooter>
            <Button variant="ghost" onClick={() => setAdjustment(null)}>{t('common.cancel')}</Button>
            <Button variant="outline" onClick={() => saveAdjustment(0)}>{t('recording.clear')}</Button>
            <Button disabled={!validAdjustment} onClick={() => saveAdjustment(parsedAdjustment)}>{t('recording.confirm')}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* 标签 picker —— chip 多选,跟 TagsPanel 卡片视觉一致。 */}
      <TagPickerDialog
        open={tagPickerOpen}
        onClose={() => setTagPickerOpen(false)}
        onCloseAutoFocus={focusAmountOnDesktop}
        tags={tags}
        selectedNames={selectedTags}
        onChange={(names) => onFormChange({ ...form, tags: names })}
        onClearAll={() => onFormChange({ ...form, tags: [] })}
      />

    </>
  )
}

/**
 * 每次打开弹窗或再记一笔时定格「打开时刻」(datetime-local 的本地字符串,精确到秒),作为时间
 * 控件的上限 —— 选不到未来时间,对齐 App 记账转盘的 `maxDate: DateTime.now()`。
 * 弹窗开着期间不随时间推进(App 同样是打开即定格);关闭时清空。
 *
 * 用「渲染期间调整 state」而不是 ref:首帧就要拿到定格值,否则刚打开的那一帧 max
 * 还是上一次的旧值。
 */
function useOpenedAtLocal(draft: number | null): string | null {
  const [openedAt, setOpenedAt] = useState<string | null>(null)
  const [previous, setPrevious] = useState<number | null>(null)
  if (draft !== previous) {
    setPrevious(draft)
    setOpenedAt(draft !== null ? isoToDatetimeLocal(new Date().toISOString()) : null)
  }
  return openedAt
}
