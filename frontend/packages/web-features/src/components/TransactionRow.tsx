import { ArrowLeftRight, ReceiptText, Undo2 } from 'lucide-react'
import type { AttachmentRef, ReadCategory, ReadTag, ReadTransaction } from '@beecount/api-client'
import { useT } from '@beecount/ui'

import { Amount } from './Amount'
import { TransactionAccount, transactionAmountClass } from './TransactionPresentation'
import { ReimbursementGroupRow } from './ReimbursementGroupRow'
import { rowTimestamp } from './TransactionDateButton'
import { transactionTypeKey } from '../lib/transactionRepayment'
import { fullRefund, settlementOriginal, settlementTitle, transactionListAmounts } from '../lib/transactionSettlements'
import { CategoryIcon } from './CategoryIcon'
import { TagChip } from './TagChip'
import { currencySymbol } from '../lib/currencies'
import { composeTransactionRowTitle, type NoteDisplayMode } from '../lib/transactionRowTitle'
import { formatTransactionTime } from '../lib/transactionTime'

export type TransactionRowVariant = 'default' | 'compact'

type CommonProps = {
  row: ReadTransaction
  hideAmounts?: boolean
  variant?: TransactionRowVariant
  /** §7 共享账本:开启后会在 meta 行渲染"XX 创建 · YY 编辑"chip(带头像)。
   *  默认 false(单人账本不需要显示创建人)。 */
  showCreator?: boolean
  /** §7 共享账本:当前 caller user_id,用来过滤掉"自己创建+自己编辑"的 tx —
   *  这种 tx 在共享账本里也不显示 chip,避免噪声。 */
  currentUserId?: string | null
  /** 标签配色字典：tagName.lowercase → color，渲染 tag badge 用。 */
  tagColorByName?: Map<string, string>
  /** 分类字典：category_id → ReadCategory，渲染分类图标用。不传 → 不渲染图标。 */
  categoryById?: Map<string, ReadCategory>
  /** 自定义分类图标的预签预览 URL 字典(`icon_cloud_file_id → blob URL`)。
   *  透传给 CategoryIcon,custom icon 才能出图;material icon 不需要。 */
  iconPreviewUrlByFileId?: Record<string, string>
  /** 点编辑 / 删除 的回调；不传则隐藏对应按钮。 */
  onEdit?: (row: ReadTransaction) => void
  onDelete?: (row: ReadTransaction) => void
  canManage?: boolean
  /** 附件预览入口：点行内 📎 chip 时触发。接收整组 attachments + 起始 index，
   *  让预览 Dialog 能做 prev/next 轮播。单附件时传 [attachment], 0 即可。 */
  onPreviewAttachment?: (
    refs: AttachmentRef[],
    startIndex: number
  ) => Promise<void>
  /** 点标签可以 emit 让外层打开标签详情弹窗或过滤。 */
  onClickTag?: (tagName: string) => void
  /** 行整体点击(空白处)→ 打开详情弹窗。Edit / Delete / Tag / Attachment
   *  按钮已 stopPropagation,不会触发本回调。 */
  onSelect?: (row: ReadTransaction) => void
  onAddForDate?: (day: string) => void
  /** 额外的 className，外层可以加边距 / 分隔线。 */
  className?: string
  /** 批量选择模式 —— 行首渲染 checkbox,点行整体切换选中状态而不是 onSelect。 */
  selectionMode?: boolean
  /** 当前是否选中(selectionMode=true 时生效)。 */
  selected?: boolean
  /** 切换选中。event 透传给上层判断 shift / meta 键(范围选 / 增量选)。 */
  onToggleSelect?: (row: ReadTransaction, event: React.MouseEvent) => void
  /** 跨账本场景(详情弹窗 scope='all')—— 在 meta 行追加账本名 chip,帮用户
   *  区分同一分类/标签/账户在不同账本里的记录。同账本场景不传,避免噪声。 */
  showLedger?: boolean
  /** 备注显示方式:'note' = 备注优先(有备注显示备注);默认 'category' = 分类 + 备注括号。 */
  noteDisplayMode?: NoteDisplayMode
  /** 「显示交易时间」偏好:开启 → meta 行时间显示 `YYYY-MM-DD HH:mm:ss`;关闭(默认,
   *  与 App 偏好默认值一致)→ 只显示日期 `YYYY-MM-DD`。 */
  showTransactionTime?: boolean
  omitDate?: boolean
  /** 账户详情中的转账金额按该账户显示正负方向；不传时显示交易金额。 */
  currentAccountId?: string
  /** Single-ledger views can show explicit currency codes and missing conversions. */
  ledgerCurrency?: string
  extraMeta?: React.ReactNode
}

/**
 * 两个密度的交易列表共用同一布局。左侧显示分类、备注和时间，右侧显示金额和账户。
 */
export function TransactionRow({
  row,
  variant = 'default',
  hideAmounts,
  showCreator = false,
  currentUserId,
  tagColorByName,
  categoryById,
  iconPreviewUrlByFileId,
  onEdit,
  onDelete,
  canManage = true,
  onPreviewAttachment,
  onClickTag,
  onSelect,
  onAddForDate,
  className,
  selectionMode = false,
  selected = false,
  onToggleSelect,
  showLedger = false,
  noteDisplayMode = 'category',
  showTransactionTime = false,
  omitDate = false,
  currentAccountId,
  ledgerCurrency,
  extraMeta,
}: CommonProps) {
  const t = useT()
  const happenedAt = row.reimbursement_group?.[0]?.happened_at || row.happened_at
  const addForDate = omitDate || selectionMode ? undefined : onAddForDate
  const timestamp = omitDate
    ? showTransactionTime ? formatTransactionTime(happenedAt, 'time') : ''
    : rowTimestamp(happenedAt, formatTransactionTime(happenedAt, showTransactionTime ? 'datetime' : 'date'), addForDate)
  if (row.reimbursement_group?.length) {
    return <ReimbursementGroupRow hideAmounts={hideAmounts} ledgerCurrency={ledgerCurrency} row={row} compact={variant === 'compact'}
      timestamp={timestamp} showLedger={showLedger}
      onOpen={onSelect ? () => onSelect(row) : undefined} />
  }
  const receiptTitle = settlementTitle(row, t)
  const { amount, nativeAmount } = transactionListAmounts(row)
  const refund = row.tx_type === 'expense' ? row.settlement_totals?.refund_minor || 0 : 0
  const reimbursed = row.tx_type === 'expense' ? row.settlement_totals?.reimbursement_minor || 0 : 0
  const attachments = Array.isArray(row.attachments) ? row.attachments : []

  const amountClass = transactionAmountClass(row, hideAmounts)
  const FallbackIcon = row.tx_type === 'transfer' ? ArrowLeftRight
    : row.financial_details?.settlement_kind === 'refund' ? Undo2 : receiptTitle ? ReceiptText : null
  const transferOut = Boolean(currentAccountId && row.from_account_id === currentAccountId)
  const transferIn = Boolean(currentAccountId && row.to_account_id === currentAccountId)
  const sign = row.tx_type === 'expense' ? (amount > 0 ? '-' : '') : row.tx_type === 'income' ? '+'
    : transferOut !== transferIn ? (transferOut ? '-' : '+') : ''
  const currency = row.currency_code?.toUpperCase() || ledgerCurrency
  const isForeignCurrency = ledgerCurrency
    ? currency !== ledgerCurrency.toUpperCase()
    : !!currency && row.native_amount != null && row.native_amount !== row.amount
  const fee = row.tx_type === 'transfer' ? row.financial_details?.fee_minor || 0 : 0
  const categoryText = row.tx_type === 'transfer' ? t(transactionTypeKey(row))
    : row.financial_details?.splits?.map(p => p.category_name).join(' + ') || row.category_name || '-'
  const rowTitle = receiptTitle ? {
    primary: receiptTitle,
    parenNote: row.note || settlementOriginal(row)?.note,
  } : composeTransactionRowTitle({
    mode: noteDisplayMode,
    categoryName: row.tx_type === 'transfer' ? null : row.category_name,
    categoryText,
    note: row.note,
  })
  const isCompact = variant === 'compact'
  // Compact rows place actions in their own grid cell. Regular receipt rows
  // keep them below the account so the receipt title has room.
  const stackActions = !isCompact && Boolean(receiptTitle)
  // Day cards have room for the ledger under the title, even when a
  // transfer needs both account names in the opposite column.
  const stackLedger = omitDate || Boolean(receiptTitle)
  const ledgerChip = showLedger && row.ledger_name ? (
    <span
      className="inline-flex max-w-full shrink-0 items-center rounded bg-primary/10 px-1.5 py-0.5 text-[11px] font-medium leading-none text-primary"
      title={row.ledger_name}
    >
      <span className="truncate">{row.ledger_name}</span>
    </span>
  ) : null

  // 分类图标:优先按 category_id 精确匹配;匹配不到(跨账本 id 冲突 /
  // 脏数据)退化到按 name+kind 兜底,避免一整列空白。
  const categoryEntry = (() => {
    if (!categoryById) return null
    const byId = row.category_id ? categoryById.get(row.category_id) : null
    if (byId) return byId
    const original = settlementOriginal(row)
    const name = original?.category_name || row.category_name
    const kind = original?.category_name ? 'expense' : row.category_kind
    if (!name) return null
    for (const cat of categoryById.values()) {
      if (cat.name === name && cat.kind === kind) return cat
    }
    return null
  })()

  const hasAttachments = attachments.length > 0 && Boolean(onPreviewAttachment)
  const firstAttachment = attachments[0]

  // 选择模式优先于 onSelect:点行 = 切换选中,不打开详情
  const handleRowClick = (event: React.MouseEvent<HTMLDivElement>) => {
    if (selectionMode && onToggleSelect) {
      onToggleSelect(row, event)
      return
    }
    if (onSelect) onSelect(row)
  }
  const isInteractive = selectionMode || Boolean(onSelect)
  // Give details and the date independent keyboard targets. Both pointer and
  // keyboard activation of the title bubble to the existing row click handler.
  const Title = addForDate && onSelect ? 'button' : 'span'
  const focusRow = isInteractive && Title === 'span'

  // 在窄屏弹窗保留可直接操作的编辑和删除按钮。
  const actions = !selectionMode && (!isCompact || canManage) && (onEdit || onDelete) ? (
    <div className={`bc-row-actions flex items-center gap-0.5 transition-opacity ${isCompact
      ? 'col-start-2 mt-1 justify-self-end' : onSelect ? 'max-md:hidden' : ''}`}>
      {onEdit ? (
        <button
          type="button"
          disabled={!canManage}
          onClick={(event) => {
            event.stopPropagation()
            onEdit(row)
          }}
          className="rounded-md px-1.5 py-1 text-xs text-muted-foreground hover:bg-primary/15 hover:text-primary"
        >
          {t('common.edit')}
        </button>
      ) : null}
      {onDelete ? (
        <button
          type="button"
          disabled={!canManage}
          onClick={(event) => {
            event.stopPropagation()
            onDelete(row)
          }}
          className="rounded-md px-1.5 py-1 text-xs text-muted-foreground hover:bg-destructive/10 hover:text-destructive"
        >
          {t('common.delete')}
        </button>
      ) : null}
    </div>
  ) : null

  return (
    <div
      onClick={isInteractive ? handleRowClick : undefined}
      role={focusRow ? 'button' : undefined}
      tabIndex={focusRow ? 0 : undefined}
      onKeyDown={
        focusRow
          ? (e) => {
              // 附件等行内按钮保留自己的键盘操作。
              if (e.target !== e.currentTarget) return
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault()
                if (selectionMode && onToggleSelect) {
                  onToggleSelect(row, e as unknown as React.MouseEvent)
                } else if (onSelect) {
                  onSelect(row)
                }
              }
            }
          : undefined
      }
      className={`group relative flex items-start gap-3 py-2.5 ${
        isCompact ? 'px-3 sm:px-4' : 'px-4'
      } transition-colors hover:bg-muted/50 ${
        isInteractive ? 'cursor-pointer' : ''
      } ${selectionMode && selected ? 'bg-primary/8' : ''} ${className || ''}`}
    >
      {selectionMode ? (
        <div className="flex shrink-0 items-center pt-1">
          <input
            type="checkbox"
            checked={selected}
            onChange={() => undefined}
            onClick={(e) => {
              // 由父级 handleRowClick 统一处理点击 / shift / meta;阻止冒泡到行,
              // 否则 checkbox 自身 onChange 跟 row click 会双触发。
              e.stopPropagation()
              if (onToggleSelect) onToggleSelect(row, e)
            }}
            aria-label={t('common.select') as string}
            className="h-4 w-4 cursor-pointer accent-primary"
          />
        </div>
      ) : null}
      <div className={`grid min-w-0 flex-1 grid-cols-[minmax(0,1fr)_fit-content(52%)] gap-x-3 ${
        isCompact && actions ? 'bc-compact-actions' : ''
      }`}>
        {/* 左上:分类 + 备注 + 账本名(showLedger,主题色) — self-start 钉到 row 顶部 */}
        <div className="flex min-w-0 items-center gap-2 self-start">
          {categoryEntry || FallbackIcon ? (
            <span aria-hidden className={'inline-flex shrink-0 ' + amountClass}>
              {categoryEntry ? (
                <CategoryIcon icon={categoryEntry.icon} iconType={categoryEntry.icon_type}
                  iconCloudFileId={categoryEntry.icon_cloud_file_id} iconPreviewUrlByFileId={iconPreviewUrlByFileId}
                  size={isCompact ? 16 : 18} fallbackLabel={categoryEntry.name} />
              ) : FallbackIcon && <FallbackIcon size={isCompact ? 16 : 18} />}
            </span>
          ) : null}
          <Title type={Title === 'button' ? 'button' : undefined}
            className={`min-w-0 truncate text-sm font-medium ${stackLedger ? 'shrink-0 max-w-[calc(100%-26px)]' : ''}`}
            title={rowTitle.primary}>{rowTitle.primary}</Title>
          {rowTitle.parenNote ? (
            <span className="truncate text-xs text-muted-foreground">
              ({rowTitle.parenNote})
            </span>
          ) : null}
          {!stackLedger && ledgerChip}
        </div>

        {/* 右上:hover 动作 + 金额 — self-start 钉顶 */}
        <div className="flex min-w-0 items-center justify-end gap-2 self-start text-right">
          {!isCompact && !stackActions && actions}
          <span className={`min-w-0 break-words font-mono tabular-nums font-bold ${amountClass} ${isCompact || (!hideAmounts && amount >= 1e9) ? 'text-sm' : 'text-base'}`}>
            {hideAmounts ? '••••••' : <>
            {sign}
            {/* 外币显示其币种符号(JP¥/US$…,与本位币一眼区分);本位币维持纯数字 */}
            {ledgerCurrency ? `${currency} ` : isForeignCurrency ? currencySymbol(currency!) : ''}
            {amount.toLocaleString('zh-CN', {
              minimumFractionDigits: 2,
              maximumFractionDigits: 2
            })}</>}
          </span>
        </div>

        {/* 左下:时间·标签·附件 */}
        <div className={`mt-1 flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 self-start ${
          isCompact ? 'text-[11px]' : 'text-xs'
        } text-muted-foreground`}>
          {timestamp && <span className="font-mono tabular-nums">{timestamp}</span>}
          {!hideAmounts && ledgerCurrency && fee > 0 && (
            <span className="tabular-nums text-expense">
              {t('recording.fee')} {currency} {(fee / 100).toFixed(2)}
              {isForeignCurrency && row.native_amount != null && row.amount > 0 && (
                <> ≈ {ledgerCurrency} {(fee * row.native_amount / (100 * row.amount)).toFixed(2)}</>
              )}
            </span>
          )}
          {extraMeta}
          {stackLedger && ledgerChip}
          {!hideAmounts && refund > 0 && (
            <span className="inline-flex items-center gap-1">
              {t(fullRefund(row, refund) ? 'settlementView.fullRefund' : 'settlementView.refunded')}
              <Amount compact={false} size={isCompact ? 'xs' : 'sm'} tone="muted"
                value={refund / 100} currency={row.currency_code} showCurrency={!!row.currency_code} />
            </span>
          )}
          {!hideAmounts && reimbursed > 0 && (
            <span className="inline-flex items-center gap-1">
              {t('settlementView.reimbursed')}
              <Amount compact={false} size={isCompact ? 'xs' : 'sm'} tone="reimbursement_receipt"
                value={reimbursed / 100} currency={row.currency_code} showCurrency={!!row.currency_code} />
            </span>
          )}
          {row.tags_list && row.tags_list.length > 0
            ? row.tags_list.map((tagName) => (
                <TagChip
                  key={tagName}
                  name={tagName}
                  color={tagColorByName?.get(tagName.trim().toLowerCase())}
                  onClick={onClickTag}
                />
              ))
            : null}
          {hasAttachments && firstAttachment ? (
            <button
              type="button"
              onClick={(event) => {
                event.stopPropagation()
                void onPreviewAttachment?.(attachments, 0)
              }}
              className="inline-flex items-center gap-1 rounded border border-border/60 bg-muted/30 px-1.5 py-0.5 text-[11px] text-muted-foreground hover:border-primary/40 hover:text-primary"
              title={firstAttachment.originalName || firstAttachment.fileName || t('attachment.default')}
            >
              <span aria-hidden>📎</span>
              <span className="font-mono tabular-nums">{attachments.length}</span>
            </button>
          ) : null}
          {/* §4.2 标记小灰字 — 不改金额、不加图标,只在第二排尾部追加灰字标签 */}
          {row.exclude_from_stats ? (
            <span>· {t('txFlagExcludedTag')}</span>
          ) : null}
          {row.exclude_from_budget ? (
            <span>· {t('txFlagBudgetExcludedTag')}</span>
          ) : null}
          {showCreator ? (
            <CreatorEditorChip row={row} currentUserId={currentUserId} t={t} />
          ) : null}
        </div>

        {/* 右下:账户跟随金额，折算信息和行内操作独立换行。 */}
        <div className="mt-1 flex min-w-0 flex-col items-end gap-1 self-start break-words text-right">
          <TransactionAccount row={row} compact={isCompact} />
          {hideAmounts ? null : isForeignCurrency && nativeAmount == null ? (
            <span className="text-xs text-amber-700 dark:text-amber-300">{t('transactions.unconverted')}</span>
          ) : isForeignCurrency && nativeAmount != null ? (
            <span
              className={`font-mono tabular-nums text-muted-foreground ${
                isCompact ? 'text-[11px]' : 'text-xs'
              }`}
              title={t('transactions.convertedToBase')}
            >
              ≈{ledgerCurrency ? ` ${ledgerCurrency} ` : ''}{nativeAmount.toLocaleString('zh-CN', {
                minimumFractionDigits: 2,
                maximumFractionDigits: 2
              })}
            </span>
          ) : null}
          {stackActions && actions}
        </div>
        {isCompact && actions}
      </div>
    </div>
  )
}

/**
 * 共享账本 tx tile 右下角"参与者"头像组。
 *
 * 显示规则(按用户最新意图):
 * - 都是自己(creator + editor) → 不显示
 * - 同一人参与(creator == editor):
 *     - 是自己 → 不显示
 *     - 别人 → 显示 1 个头像,tooltip 「{name} 创建并编辑」
 * - 两个不同人参与:显示 2 个头像,各 tooltip
 *     - 第 1 个:「{creator} 创建」(自己则 tooltip 写"我 创建")
 *     - 第 2 个:「{editor} 最后编辑」
 * - 头像:server avatar_url 失败 fallback 首字母色块。hover 才显示 label
 *   减少视觉噪声;label 走 native title (浏览器 tooltip)。
 */
export function CreatorEditorChip({
  row,
  currentUserId,
  t,
}: {
  row: ReadTransaction
  currentUserId?: string | null
  t: (key: string, vars?: Record<string, string>) => string
}) {
  const creatorUid = row.created_by_user_id || ''
  const editorUid = row.last_edited_by_user_id || creatorUid
  if (!creatorUid && !editorUid) return null

  const isCreatorMe = !!currentUserId && creatorUid === currentUserId
  const isEditorMe = !!currentUserId && editorUid === currentUserId
  if (isCreatorMe && isEditorMe) return null

  const creatorName =
    row.created_by_display_name ||
    (row.created_by_email || '').split('@')[0] ||
    '?'
  const editorName =
    row.last_edited_by_display_name ||
    (row.last_edited_by_email || '').split('@')[0] ||
    creatorName

  const sameUser = creatorUid && editorUid && creatorUid === editorUid

  // 同一人参与(此时必然不是自己,前面已 early-return) → 单头像 + 创建并编辑 tooltip
  if (sameUser) {
    const title = t('sharedLedger.tileCreatedAndEditedBy', {
      name: creatorName,
    })
    return (
      <span title={title} className="inline-flex items-center">
        <UserMiniAvatar
          avatarUrl={row.created_by_avatar_url}
          name={creatorName}
          size={24}
        />
      </span>
    )
  }

  // 两个不同人参与 → 双头像,各自 tooltip
  return (
    <span className="inline-flex items-center -space-x-1.5">
      <span
        title={t('sharedLedger.tileCreatedBy', { name: creatorName })}
        className="inline-flex items-center ring-1 ring-background rounded-full"
      >
        <UserMiniAvatar
          avatarUrl={row.created_by_avatar_url}
          name={creatorName}
          size={24}
        />
      </span>
      <span
        title={t('sharedLedger.tileEditedBy', { name: editorName })}
        className="inline-flex items-center ring-1 ring-background rounded-full"
      >
        <UserMiniAvatar
          avatarUrl={row.last_edited_by_avatar_url}
          name={editorName}
          size={24}
        />
      </span>
    </span>
  )
}

function UserMiniAvatar({
  avatarUrl,
  name,
  size = 16,
}: {
  avatarUrl?: string | null
  name: string
  size?: number
}) {
  const letter = (name || '?').trim().slice(0, 1).toUpperCase()
  // letter 字号约头像高度的 45%,28px 头像 ~ 12.5px 字
  const style: React.CSSProperties = {
    width: size,
    height: size,
    fontSize: Math.round(size * 0.45),
  }
  if (avatarUrl) {
    return (
      <img
        src={avatarUrl}
        alt={name}
        style={{ width: size, height: size }}
        className="rounded-full object-cover"
        onError={(e) => {
          // 头像 404 时退化成首字母,避免 broken-image 图标
          ;(e.currentTarget as HTMLImageElement).style.display = 'none'
        }}
      />
    )
  }
  return (
    <span
      style={style}
      className="inline-flex items-center justify-center rounded-full bg-primary/20 font-semibold text-primary"
    >
      {letter}
    </span>
  )
}
