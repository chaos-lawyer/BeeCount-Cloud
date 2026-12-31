import { lazy, Suspense, useEffect, useMemo, useRef, useState } from 'react'
import { readDebt, readReimbursementBatch, readSettlement, resolveApiUrl, updateTransaction, type DebtSummary, type AttachmentRef, type ReadLedger, type SettlementSummary, type WorkspaceTag, type WorkspaceTransaction } from '@beecount/api-client'
import {
  Button,
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  useT,
  useToast,
} from '@beecount/ui'
import { buildTagColorMap, formatTransactionTime, settlementTitle, TagChip, transactionAmountClass, transactionTypeKey, TransactionDateButton } from '@beecount/web-features'
import { Calendar, ChevronLeft, ChevronRight, Edit3, Hash, ImageOff, Tag, Trash2, User, Wallet, X } from 'lucide-react'

import { useAmountVisibility } from '../AmountVisibility'
import { useDialogAmounts } from '../tx-batch/useDialogAmounts'
import { useAttachmentPreview } from '../../context/AttachmentPreviewContext'
import { useAttachmentCache } from '../../context/AttachmentCacheContext'
import { useToken } from '../../context/AuthContext'
import { followSettlement, loadSettlementTarget, type SettlementTarget } from '../../lib/settlementNavigation'
import { settlementPrefill } from '../../lib/settlementDefaults'
import { getLocalSync } from '../../local/store'
import { OriginalTransactionLink, ReimbursementList, SettlementRecords, type OpenSettlement } from './SettlementLinks'
import { splitNet } from '../../lib/categoryPosting'
import { dispatchOpenNewTx } from '../../lib/txDialogEvents'
import './transaction-detail.css'

const ReimbursementDialog = lazy(() => import('../tx-batch/ReimbursementDialog')
  .then(m => ({ default: m.ReimbursementDialog })))

interface Props {
  onAddForDate?: (day: string) => void
  tx: WorkspaceTransaction | null
  ledger?: ReadLedger
  onBatchSaved?: (count: number, book: string) => void
  /** 当前用户对该交易是否有写权限(决定 edit 按钮是否启用) */
  canManage?: boolean
  /** ledger tags 列表 — 用于按 name 查 color 给 chip 上色,跟 TransactionRow 一致 */
  tags?: WorkspaceTag[]
  onClose: () => void
  onEdit: (tx: WorkspaceTransaction) => void
  onDelete: (tx: WorkspaceTransaction) => void
}

/**
 * 交易详情弹窗 — 只读视图 + Edit / Delete 入口。
 *
 * 跟 mobile 端的 TxDetailPage 对齐:不直接 inline 编辑表单(跟编辑弹窗
 * 重复),而是作为一个聚合页,展示完整字段 + 让用户按需进编辑。
 *
 * 信息层级:
 *   1) 头部:大金额 + 类型色 + 日期
 *   2) 主体:分类 / 账户 / 备注 / 标签 / 附件 / 创建者
 *   3) 底部:删除(左下,destructive)+ 关闭 / 编辑(右下)
 */
export function TransactionDetailDialog(props: Props) {
  const tx = props.tx
  if (!tx) return null
  return <TransactionViewer key={JSON.stringify([tx.ledger_id, tx.id, !!tx.reimbursement_group?.length])}
    {...props} tx={tx} />
}

function TransactionViewer(props: Props & { tx: WorkspaceTransaction }) {
  const t = useT()
  const token = useToken()
  const [hidden] = useAmountVisibility()
  const { masked: hideAmounts, toggle } = useDialogAmounts(hidden)
  const [history, setHistory] = useState([props.tx])
  const [loading, setLoading] = useState(false)
  const [unavailable, setUnavailable] = useState(false)
  const request = useRef(0)
  const current = history[history.length - 1]
  const previous = history[history.length - 2]
  const members = props.tx.reimbursement_group
  const showingList = Boolean(current.reimbursement_group?.length)
  const [editingBatch, setEditingBatch] = useState(false)
  const [batchMemberId, setBatchMemberId] = useState('')
  const { ledger, onBatchSaved } = props
  const receiptId = (showingList && members?.[0]?.id) || current.id
  const knownGroup = !!members?.some(row => row.id === receiptId)
  const canEditBatch = !!(props.canManage && onBatchSaved && ledger && ledger.ledger_id === current.ledger_id &&
    (ledger.role === 'owner' || ledger.role === 'editor') && !receiptId.startsWith('local:') &&
    (knownGroup || current.financial_details?.settlement_kind === 'reimbursement_receipt'))

  // 账户、日期或搜索条件可能让整批只显示一条。单笔报销也有批次号，须查到其他成员才显示入口。
  useEffect(() => {
    setBatchMemberId('')
    if (!canEditBatch || knownGroup) return
    const controller = new AbortController()
    void readReimbursementBatch(token, current.ledger_id, receiptId, controller.signal).then(rows => {
      if (!controller.signal.aborted && rows.length > 1) setBatchMemberId(receiptId)
    }).catch(() => { /* 单笔详情仍然可用 */ })
    return () => controller.abort()
  }, [canEditBatch, knownGroup, token, current.ledger_id, receiptId])

  const editBatch = canEditBatch && (knownGroup || batchMemberId === receiptId) ? () => setEditingBatch(true) : undefined
  if (editingBatch && canEditBatch && ledger && onBatchSaved) {
    return <Suspense fallback={<Dialog open><DialogContent><DialogTitle>{t('common.loading')}</DialogTitle></DialogContent></Dialog>}>
      <ReimbursementDialog hideAmounts={hideAmounts} ledgers={[ledger]} activeId={ledger.ledger_id}
        editReceiptId={receiptId} onClose={() => setEditingBatch(false)} onSaved={onBatchSaved} />
    </Suspense>
  }

  function back() {
    request.current++
    setLoading(false)
    setUnavailable(false)
    setHistory(items => items.slice(0, -1))
  }

  async function openLinked(target: SettlementTarget) {
    const seq = ++request.current
    setLoading(true)
    setUnavailable(false)
    try {
      const next = await loadSettlementTarget(token, props.tx.ledger_id, target)
      if (seq !== request.current) return
      if (next) setHistory(items => followSettlement(items, next))
      else setUnavailable(true)
    } catch {
      if (seq === request.current) setUnavailable(true)
    } finally {
      if (seq === request.current) setLoading(false)
    }
  }

  return (
    <Dialog open onOpenChange={(open) => !open && props.onClose()}>
      <DialogContent aria-describedby={undefined}
        className="tx-detail-sheet left-auto right-0 top-0 flex h-[100dvh] w-full max-w-none translate-x-0 translate-y-0 flex-col gap-0 overflow-hidden rounded-none border-y-0 border-r-0 p-0 sm:max-w-[460px]">
        <DialogHeader className="border-b border-border/60 px-5 py-4 pr-10">
          <div className="flex flex-wrap items-center gap-3">
            {previous && (
              <button type="button" onClick={back} className="inline-flex items-center gap-1 text-xs font-medium hover:underline">
                <ChevronLeft size={15} aria-hidden />
                {t(previous.reimbursement_group?.length ? 'settlementView.backToList' : 'settlementView.back')}
              </button>
            )}
            <DialogTitle className="text-lg font-semibold">
              {t(showingList ? 'settlementView.list' : 'detail.transaction.title')}
            </DialogTitle>
            {toggle}
            {loading && <span role="status" className="text-xs text-muted-foreground">{t('common.loading')}</span>}
          </div>
        </DialogHeader>
        {unavailable && <p role="alert" className="px-5 pt-3 text-sm text-destructive">{t('settlementView.unavailable')}</p>}
        {/* Keep the list mounted so going back preserves the position in a long batch. */}
        {!!members?.length && (
          <div className={showingList ? 'flex min-h-0 flex-col' : 'hidden'}>
            <ReimbursementList hideAmounts={hideAmounts} members={members} onOpen={openLinked} onAddForDate={props.onAddForDate} />
          </div>
        )}
        {showingList && editBatch && <DialogFooter className="border-t px-5 py-4">
          <Button disabled={loading} onClick={editBatch}>
            <Edit3 size={16} aria-hidden />{t('batchReimbursement.edit')}
          </Button>
        </DialogFooter>}
        {!showingList && <TransactionContent key={current.id} {...props} tx={current} hideAmounts={hideAmounts}
          onEditBatch={editBatch} onOpen={openLinked} />}
      </DialogContent>
    </Dialog>
  )
}

function TransactionContent({
  tx,
  canManage = true,
  onAddForDate,
  tags,
  onClose,
  onEdit,
  onEditBatch,
  onDelete,
  onOpen,
  hideAmounts,
}: Props & { tx: WorkspaceTransaction; hideAmounts: boolean; onOpen: OpenSettlement; onEditBatch?: () => void }) {
  const t = useT()
  const token = useToken()
  const toast = useToast()
  const localOnly = tx.id.startsWith('local:')
  const originalId = !localOnly && tx.tx_type === 'expense' && tx.amount > 0 ? tx.id : null
  const ledgerId = tx.ledger_id
  const [settlement, setSettlement] = useState<SettlementSummary | null>(null)
  const [settlementError, setSettlementError] = useState(false)
  const [savingSettlement, setSavingSettlement] = useState(false)
  const [revision, setRevision] = useState(tx.revision)
  useEffect(() => {
    let current = true
    setSettlement(null)
    setSettlementError(false)
    if (ledgerId && originalId && token) {
      void readSettlement(token, ledgerId, originalId).then(
        (value) => { if (current) setSettlement(value) },
        () => { if (current) setSettlementError(true) },
      )
    }
    return () => { current = false }
  }, [ledgerId, originalId, token])

  const debtKind = tx.financial_details?.debt_kind
  const debtId = !localOnly && (debtKind === 'borrow' || debtKind === 'lend') ? tx.id : undefined
  const [debt, setDebt] = useState<DebtSummary | null>(null)
  useEffect(() => {
    let current = true
    setDebt(null)
    if (ledgerId && debtId && token) {
      void readDebt(token, ledgerId, debtId).then(
        (value) => { if (current) setDebt(value) }, () => null,
      )
    }
    return () => { current = false }
  }, [ledgerId, debtId, token])

  function recordDebtPayment() {
    if (!ledgerId || !debtId) return
    onClose()
    dispatchOpenNewTx({
      ledgerId,
      currency: tx.currency_code || undefined,
      debtPayment: {
        kind: debtKind === 'borrow' ? 'repay' : 'collect',
        originalId: debtId,
        fromAccount: tx.to_account_name || '',
        toAccount: tx.from_account_name || '',
      },
    })
  }

  function recordReceipt(kind: 'refund' | 'reimbursement_receipt') {
    if (!ledgerId || !originalId) return
    onClose()
    dispatchOpenNewTx({
      ledgerId,
      currency: tx.currency_code || undefined,
      settlement: settlementPrefill(tx, kind, settlement, getLocalSync().operations),
    })
  }

  async function toggleClosure() {
    if (!tx.financial_details || !ledgerId || !originalId || !settlement) return
    setSavingSettlement(true)
    try {
      const saved = await updateTransaction(token, ledgerId, originalId, tx.last_change_id ?? 0, {
        expected_revision: revision,
        financial_details: { ...tx.financial_details, reimbursement_closed: !settlement.reimbursement_closed },
      })
      if (saved.pending) {
        toast.info(t('localSync.saved'))
        onClose()
        return
      }
      setRevision(saved.new_change_id)
      setSettlement(await readSettlement(token, ledgerId, originalId))
      setSettlementError(false)
    } catch {
      setSettlementError(true)
    } finally {
      setSavingSettlement(false)
    }
  }

  // tag name(lowercased)→ color 字典,跟 TransactionRow 用同样模式
  const tagColorByName = useMemo(() => buildTagColorMap(tags), [tags])

  const sign = tx.tx_type === 'expense' ? '−' : tx.tx_type === 'income' ? '+' : ''
  const receiptKind = tx.financial_details?.settlement_kind
  const tone = transactionAmountClass(tx, hideAmounts)
  const typeLabel = settlementTitle(tx, t) || t(transactionTypeKey(tx))
  const accountText = tx.tx_type === 'transfer'
    ? `${tx.from_account_name || '-'} → ${tx.to_account_name || '-'}`
    : tx.account_name || '-'
  const attachments = Array.isArray(tx.attachments) ? tx.attachments : []
  const tagsList =
    tx.tags_list && tx.tags_list.length > 0
      ? tx.tags_list
      : (tx.tags || '')
          .split(',')
          .map((s) => s.trim())
          .filter((s) => s.length > 0)

  return (
    <>
      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
        {/* 大金额 */}
        <div className="flex flex-col gap-1.5 border-b border-border/60 px-6 py-5">
          <span className="break-words text-sm font-medium text-muted-foreground">
            {typeLabel}
          </span>
          <span className={`break-words text-[30px] font-semibold tracking-tight tabular-nums sm:text-[34px] ${tone}`}>
            {hideAmounts ? '••••••' : sign + tx.amount.toLocaleString('zh-CN', {
              minimumFractionDigits: 2,
              maximumFractionDigits: 2,
            })}
            {tx.currency_code && (receiptKind || (tx.native_amount != null && tx.native_amount !== tx.amount)) ? (
              <span className="ml-2 align-middle text-sm font-medium text-muted-foreground">
                {tx.currency_code}
              </span>
            ) : null}
          </span>
          {/* 交易级多币种:外币交易显示折账本本位币快照(记账时汇率) */}
          {!hideAmounts && tx.currency_code && tx.native_amount != null && tx.native_amount !== tx.amount ? (
            <span
              className="text-sm tabular-nums text-muted-foreground"
              title={t('transactions.convertedToBase')}
            >
              ≈ {tx.native_amount.toLocaleString('zh-CN', {
                minimumFractionDigits: 2,
                maximumFractionDigits: 2,
              })}
            </span>
          ) : null}
          {/* 详情始终显示到秒(与 App 详情页一致),不受「显示交易时间」偏好影响。 */}
          <span className="text-xs text-muted-foreground">
            <TransactionDateButton day={formatTransactionTime(tx.happened_at, 'date')} onAddForDate={onAddForDate}>
              <Calendar className="mr-1 inline h-3 w-3" />
              {formatTransactionTime(tx.happened_at, 'datetime')}
            </TransactionDateButton>
          </span>
        </div>

        {/* 字段列表 */}
        <div className="flex flex-col divide-y divide-border/40 px-6">
          {tx.financial_details?.reimbursable && (
            <DetailRow icon={<Hash className="h-4 w-4" />}
              label={t('recording.reimburse')}
              value={t(settlement?.reimbursement_closed || settlement?.remaining_minor === 0
                ? 'recording.closedReimbursement' : 'recording.pendingReimbursement')} />
          )}
          {(tx.financial_details?.discount_minor ?? 0) > 0 && (
            <DetailRow icon={<Hash className="h-4 w-4" />} label={t('recording.discount')}
              value={hideAmounts ? '••••••' : ((tx.financial_details?.discount_minor ?? 0) / 100).toFixed(2)} />
          )}
          {(tx.financial_details?.fee_minor ?? 0) > 0 && (
            <DetailRow icon={<Hash className="h-4 w-4" />} label={t('recording.fee')}
              value={hideAmounts ? '••••••' : <span className="text-expense">{((tx.financial_details?.fee_minor ?? 0) / 100).toFixed(2)}</span>} />
          )}
          {!tx.financial_details?.splits?.length && <DetailRow
            icon={<Hash className="h-4 w-4" />}
            label={t('detail.transaction.category')}
            value={tx.tx_type === 'transfer' ? typeLabel : tx.category_name || (receiptKind ? typeLabel : '—')}
          />}
          <AllocationRows hideAmounts={hideAmounts} tx={tx} settlement={settlement} />
          <DetailRow
            icon={<Wallet className="h-4 w-4" />}
            label={
              tx.tx_type === 'transfer'
                ? t('detail.transaction.transferRoute')
                : t('detail.transaction.account')
            }
            value={accountText}
          />
          {tx.note ? (
            <DetailRow
              icon={<Edit3 className="h-4 w-4" />}
              label={t('detail.transaction.note')}
              value={tx.note}
            />
          ) : null}
          {tagsList.length > 0 ? (
            <DetailRow
              icon={<Tag className="h-4 w-4" />}
              label={t('detail.transaction.tags')}
              value={
                <div className="flex flex-wrap justify-end gap-1">
                  {tagsList.map((name) => (
                    <TagChip
                      key={name}
                      name={name}
                      color={tagColorByName.get(name.trim().toLowerCase())}
                    />
                  ))}
                </div>
              }
            />
          ) : null}
          {attachments.length > 0 ? (
            <AttachmentRow attachments={attachments} />
          ) : null}
          {tx.created_by_email ? (
            <DetailRow
              icon={<User className="h-4 w-4" />}
              label={t('detail.transaction.createdBy')}
              value={
                <UserBadge
                  displayName={tx.created_by_display_name}
                  email={tx.created_by_email}
                  avatarUrl={tx.created_by_avatar_url}
                />
              }
            />
          ) : null}
          {/* §7 共享账本:tx 被他人编辑过(last_edited_by_user_id 不等于
              creator)就额外显示一行。同一人创建并编辑则不冗余显示。 */}
          {tx.last_edited_by_email &&
          tx.last_edited_by_user_id &&
          tx.last_edited_by_user_id !== tx.created_by_user_id ? (
            <DetailRow
              icon={<Edit3 className="h-4 w-4" />}
              label={t('detail.transaction.lastEditedBy')}
              value={
                <UserBadge
                  displayName={tx.last_edited_by_display_name}
                  email={tx.last_edited_by_email}
                  avatarUrl={tx.last_edited_by_avatar_url}
                />
              }
            />
          ) : null}
        </div>
        {(originalId || tx.financial_details?.settlement_kind) && (
          <div className="mx-6 my-4 grid gap-2 border-t pt-3">
            {receiptKind && <OriginalTransactionLink hideAmounts={hideAmounts} receipt={tx} onOpen={onOpen} onAddForDate={onAddForDate} />}
            {onEditBatch && <Button variant="outline" size="sm" onClick={onEditBatch}>
              <Edit3 size={16} aria-hidden />{t('batchReimbursement.edit')}
            </Button>}
            {settlement && (settlement.reimbursable || settlement.receipts.length > 0) && (
              <SettlementRecords hideAmounts={hideAmounts} original={tx} summary={settlement} onOpen={onOpen} onAddForDate={onAddForDate} />
            )}
            {settlementError && <p role="alert" className="text-sm text-destructive">{t('recording.settlementError')}</p>}
            {canManage && originalId && ledgerId && (
              <div className="flex flex-wrap gap-2">
                <Button variant="outline" size="sm" onClick={() => recordReceipt('refund')}>
                  {t('recording.registerRefund')}
                </Button>
                {tx.financial_details?.reimbursable && (
                  <>
                    <Button variant="outline" size="sm" onClick={() => recordReceipt('reimbursement_receipt')}>
                      {t('recording.registerReimbursement')}
                    </Button>
                    <Button variant="outline" size="sm" disabled={!settlement || savingSettlement} onClick={() => void toggleClosure()}>
                      {t(settlement?.reimbursement_closed ? 'recording.reopenReimbursement' : 'recording.closeReimbursement')}
                    </Button>
                  </>
                )}
              </div>
            )}
          </div>
        )}
      </div>

      {debt ? (
        <div className="flex items-center justify-between gap-2 border-t border-border/60 px-6 py-3 text-sm">
          <span>{t('recording.debtRemaining')} {hideAmounts ? '••••••' : (debt.remaining_minor / 100).toFixed(2)}</span>
          {canManage && debt.remaining_minor > 0 ? (
            <Button size="sm" variant="outline" onClick={recordDebtPayment}>
              {t(debt.kind === 'borrow' ? 'recording.debt.repay' : 'recording.debt.collect')}
            </Button>
          ) : null}
        </div>
      ) : null}
      <DialogFooter className="flex shrink-0 flex-row flex-wrap items-center justify-end gap-2 border-t border-border/60 px-5 py-4">
        {canManage ? (
          <Button className="mr-auto text-destructive hover:text-destructive" variant="ghost" size="sm"
            disabled={savingSettlement} onClick={() => onDelete(tx)}>
            <Trash2 aria-hidden className="mr-1 h-3.5 w-3.5" />
            {t('common.delete')}
          </Button>
        ) : null}
        <Button variant="outline" size="sm" onClick={onClose}>
          {t('common.close')}
        </Button>
        <Button
          size="sm"
          disabled={!canManage || savingSettlement}
          onClick={() => onEdit(tx)}
        >
          <Edit3 className="mr-1 h-3.5 w-3.5" />
          {t('common.edit')}
        </Button>
      </DialogFooter>
    </>
  )
}

/**
 * 共享账本 tx 创建人 / 最后编辑人 — 头像 + 名字,hover 显示邮箱。
 * 头像 fallback 到首字母色块,跟 SharedLedgerStatsDialog 风格一致。
 */
function UserBadge({
  displayName,
  email,
  avatarUrl,
}: {
  displayName: string | null | undefined
  email: string | null | undefined
  avatarUrl: string | null | undefined
}) {
  const name = displayName || email?.split('@')[0] || ''
  const resolved = resolveApiUrl(avatarUrl)
  return (
    <span
      className="inline-flex items-center gap-1.5"
      title={email || undefined}
    >
      {resolved ? (
        <img
          src={resolved}
          alt={name}
          className="h-5 w-5 rounded-full object-cover"
        />
      ) : (
        <span className="inline-flex h-5 w-5 items-center justify-center rounded-full bg-primary/20 text-[10px] font-semibold text-primary">
          {(name[0] || '?').toUpperCase()}
        </span>
      )}
      <span className="text-sm">{name}</span>
    </span>
  )
}

export function AllocationRows({ tx, settlement, hideAmounts }: {
  tx: WorkspaceTransaction
  settlement?: SettlementSummary | null
  hideAmounts?: boolean
}) {
  const t = useT()
  const detail = tx.financial_details
  if (!detail || (!detail.splits && !detail.shares && !detail.payer)) return null
  const totals = tx.settlement_totals
  const received = (totals?.refund_minor ?? 0) + (totals?.reimbursement_minor ?? 0)
  const net = (settlement?.remaining_minor ?? Math.max(0, Math.round(tx.amount * 100) - received)) / 100
  const money = (value: number) => hideAmounts ? '••••••' : (tx.currency_code ? tx.currency_code + ' ' : '') + value.toFixed(2)
  const amounts = (parts: NonNullable<typeof detail.splits>, priority?: string) => {
    const remaining = splitNet(parts, net, tx.amount, priority)
    return <ul className="space-y-2">
      {parts.map((part, index) => <li key={part.category_id}>
        <span className="break-words">{part.category_name}</span>{' '}
        <span className={`whitespace-nowrap font-medium tabular-nums ${transactionAmountClass(tx, hideAmounts)}`}>{money(part.amount_minor / 100)}</span>
        {net < tx.amount && <p className="text-xs tabular-nums text-muted-foreground">
          {t('allocationAfterReceipts')} {money(remaining[index].amount)}
        </p>}
      </li>)}
    </ul>
  }
  return <>
    {detail.splits && <DetailRow icon={<Hash size={16} />} label={t('allocationSplit')}
      value={amounts(detail.splits, detail.refund_category_id)} />}
    {detail.splits && <DetailRow icon={<Hash size={16} />} label={t('settlementView.refund')}
      value={detail.refund_category_id
        ? t('allocationPriority') + ' · ' + detail.splits.find(part => part.category_id === detail.refund_category_id)?.category_name
        : t('allocationProportional')} />}
    {detail.payer && <DetailRow icon={<User size={16} />} label={t('allocationPayer')} value={detail.payer} />}
    {detail.shares && <DetailRow icon={<User size={16} />} label={t('allocationShare')}
      value={amounts(detail.shares.map(item => ({
        category_id: item.name, category_name: item.name, amount_minor: item.amount_minor,
      })))} />}
  </>
}

function DetailRow({
  icon,
  label,
  value,
}: {
  icon: React.ReactNode
  label: string
  value: React.ReactNode
}) {
  return (
    <div className="flex items-start justify-between gap-3 py-3">
      <div className="flex items-center gap-2 text-xs text-muted-foreground">
        <span className="text-muted-foreground/70">{icon}</span>
        <span>{label}</span>
      </div>
      <div className="min-w-0 max-w-[60%] break-words text-right text-sm text-foreground">
        {typeof value === 'string' ? <span className="break-all">{value}</span> : value}
      </div>
    </div>
  )
}

/**
 * 附件展示行 — 缩略图 grid + 点开切换到大图覆盖层。
 *
 * 复用全局 AttachmentCache(同 fileId 进程内只下载一次,blob URL 缓存),所以
 * 在交易列表 / 详情弹窗 / 分类详情等多处场景都不会重复下载。
 *
 * cloudFileId 缺失的附件(还在 mobile 端没上传完)显示占位灰块 + 文件名,
 * 不抢眼但能看出来。
 */
function AttachmentRow({ attachments }: { attachments: AttachmentRef[] }) {
  const t = useT()
  const preview = useAttachmentPreview()
  const { previewMap, ensureLoadedMany } = useAttachmentCache()
  const ids = useMemo(() => attachments.map(ref => ref.cloudFileId || '').filter(Boolean), [attachments])
  useEffect(() => { ensureLoadedMany(ids) }, [ids, ensureLoadedMany])
  return <div className="space-y-2 py-3"><div className="text-xs text-muted-foreground">{t('detail.transaction.attachmentsCount', { count: attachments.length })}</div><div className="grid grid-cols-3 gap-2 sm:grid-cols-4">{attachments.map((ref, index) => <button type="button" key={`${ref.cloudFileId || ref.fileName}-${index}`} className="aspect-square overflow-hidden rounded-md border border-border/60 bg-muted/40 hover:border-primary" aria-label={`${t('transactions.attachment.preview')} ${ref.originalName || ref.fileName}`} onClick={() => void preview(attachments, index)}>{previewMap[ref.cloudFileId || ''] ? <img src={previewMap[ref.cloudFileId || '']} alt={ref.originalName || ref.fileName} className="h-full w-full object-cover" /> : <ImageOff className="mx-auto h-5 w-5 text-muted-foreground" />}</button>)}</div></div>
}
