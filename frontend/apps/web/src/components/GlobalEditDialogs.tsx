import { defaultFinancialDetails, transactionAmounts, transactionEditDraft, transactionLinks } from '@beecount/web-features'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'

import {
  createCategory,
  createTransaction,
  fetchSharedResources,
  fetchWorkspaceAccounts,
  fetchWorkspaceCategories,
  fetchWorkspaceTags,
  updateCategory,
  updateTransaction,
  uploadAttachment,
  type AttachmentRef,
  type WorkspaceAccount,
  type WorkspaceCategory,
  type WorkspaceTag,
} from '@beecount/api-client'
import { useT, useToast } from '@beecount/ui'
import {
  resolveCurrencyFields,
  loadRatesToBase,
  CategoriesPanel,
  categoryDefaults,
  categoryIconForSave,
  TransactionsPanel,
  uploadTransactionImage,
  txDefaults,
  recordingCategories,
  type CategoryForm,
  type TxForm,
} from '@beecount/web-features'

import { useLedgerWrite } from '../app/useLedgerWrite'
import { useAttachmentPreview } from '../context/AttachmentPreviewContext'
import { useAttachmentCache } from '../context/AttachmentCacheContext'
import { useAuth } from '../context/AuthContext'
import { useLedgers } from '../context/LedgersContext'
import { useNotifyTransactionChange } from '../context/SyncSocketContext'
import { useTransactionAccounts } from '../hooks/useTransactionAccounts'
import { useCategoryAccount } from '../hooks/useCategoryAccount'
import { localizeError } from '../i18n/errors'
import { accountTransactionFields } from '../lib/accountTransactions'
import { recordingDraft, rememberTxCategory } from '../lib/transactionCategory'
import { rememberReimbursementAccount, settlementDraft } from '../lib/settlementDefaults'
import { useAmountVisibility } from './AmountVisibility'
import {
  bundleToReadResources,
  isSharedEditorLedger,
} from '../lib/shared-ledger-mappers'
import { onOpenEditCategory, onOpenEditTx, onOpenNewTx } from '../lib/txDialogEvents'

/**
 * 全局编辑容器 — 任何页都能触发交易/分类编辑弹窗,不需要 navigate 到对应
 * 管理页。复用 TransactionsPanel/CategoriesPanel 的 Dialog + picker
 * (传 dialogOnlyMode 跳过列表渲染)。
 *
 * 跟之前散在 *Page 各自管理 detail+edit dialog 不同,这里统一在 AppShell 顶层
 * 处理:
 *   - 监听 openEditTx / openEditCategory 全局事件
 *   - 按需 fetch 写权限的 ledger refs(accounts/categories/tags)
 *   - 调 create/updateTransaction API + 命中 useLedgerWrite 的 CAS 重试
 *   - 写成功后通过 SyncSocket bumpLedger 触发其它页 refresh
 *
 * 编辑分类暂时仍走 navigate 到 /app/categories(分类编辑表单依赖 inline form
 * 的 icon picker / parent picker,数据流复杂,后续单独再做全局化)。
 */
export function GlobalEditDialogs() {
  const t = useT()
  const toast = useToast()
  const { token, sessionUserId } = useAuth()
  const [hideAmounts] = useAmountVisibility()
  const { ledgers, currency, activeLedgerId } = useLedgers()
  const { previewMap: iconPreviewByFileId, resolvePreview } = useAttachmentCache()
  const previewAttachment = useAttachmentPreview()
  const { retryOnConflict, isWriteConflict } = useLedgerWrite()
  const notifyTransactionChange = useNotifyTransactionChange()

  const [editTxOpen, setEditTxOpen] = useState(false)
  const [editTxDraft, setEditTxForm] = useState<TxForm>(txDefaults)
  const [editTxLedgerId, setEditTxLedgerId] = useState('')
  const [editTxAccounts, setEditTxAccounts] = useState<WorkspaceAccount[]>([])
  const [editTxCategories, setEditTxCategories] = useState<WorkspaceCategory[]>([])
  const [editTxTags, setEditTxTags] = useState<WorkspaceTag[]>([])
  const [refsLoading, setRefsLoading] = useState(false)
  const refsRequest = useRef(0)
  const editTxPreferences = ledgers.find(l => l.ledger_id === editTxLedgerId)?.category_preferences
  const editTxChoices = useMemo(
    () => recordingCategories(editTxCategories, editTxPreferences), [editTxCategories, editTxPreferences],
  )
  const categorizedDraft = useMemo(
    () => editTxOpen ? recordingDraft(sessionUserId, editTxLedgerId, editTxDraft, editTxChoices) : editTxDraft,
    [editTxOpen, sessionUserId, editTxLedgerId, editTxDraft, editTxChoices],
  )
  // v30 多币种:编辑交易时币种弹窗展示各币种对账本主币种的汇率。
  const editTxBase = (
    ledgers.find((l) => l.ledger_id === editTxLedgerId)?.currency || 'CNY'
  )
    .trim()
    .toUpperCase()
  const editTxTargetLedger = ledgers.find(l => l.ledger_id === editTxLedgerId)
  const editCurrency = categorizedDraft.currency || editTxBase
  const filteredEditTxAccounts = useTransactionAccounts({
    accounts: editTxAccounts,
    form: categorizedDraft,
    currency: editCurrency,
    isSharedEditor: isSharedEditorLedger(editTxTargetLedger),
  })
  const { form: editTxForm, remember: rememberCategoryAccount } = useCategoryAccount(
    categorizedDraft, filteredEditTxAccounts, editTxLedgerId, editCurrency, editTxOpen,
  )
  const [editTxRates, setEditTxRates] = useState<Record<string, number>>({})
  useEffect(() => {
    if (!token || !editTxOpen) return
    let cancelled = false
    loadRatesToBase(token, editTxBase)
      .then((m) => {
        if (!cancelled) setEditTxRates(m)
      })
      .catch(() => {})
    return () => {
      cancelled = true
    }
  }, [token, editTxOpen, editTxBase])

  // 分类编辑相关
  const [editCatOpen, setEditCatOpen] = useState(false)
  const [editCatForm, setEditCatForm] = useState<CategoryForm>(categoryDefaults())
  const [editCatLedgerId, setEditCatLedgerId] = useState('')
  const [editCatRows, setEditCatRows] = useState<WorkspaceCategory[]>([])

  const notifyError = useCallback(
    (err: unknown) => toast.error(localizeError(err, t), t('notice.error')),
    [toast, t],
  )
  const notifySuccess = useCallback(
    (msg: string) => toast.success(msg, t('notice.success')),
    [toast, t],
  )

  // 该 ledger 是否对当前用户可写 — 决定 panel 的 ledgerOptions 列表
  const writableLedgers = ledgers.filter(
    (l) => l.role === 'owner' || l.role === 'editor',
  )
  const ledgerOptions = writableLedgers.map((l) => ({
    ledger_id: l.ledger_id,
    ledger_name: l.ledger_name,
  }))

  const loadRefsForLedger = useCallback(
    async (ledgerId: string) => {
      // 快速切换账本时，只能使用最后一次请求返回的分类。
      const request = ++refsRequest.current
      setEditTxCategories([])
      setEditTxAccounts([])
      setEditTxTags([])
      setRefsLoading(Boolean(ledgerId))
      if (!ledgerId) return null
      try {
        const targetLedger = ledgers.find((l) => l.ledger_id === ledgerId)
        if (isSharedEditorLedger(targetLedger)) {
          // 共享账本（非 Owner 成员）必须使用账本 Owner 的分类 / 账户 / 标签，避免混入当前 Editor 自己的资源
          const bundle = await fetchSharedResources(token, ledgerId)
          if (request !== refsRequest.current) return null
          const mapped = bundleToReadResources(bundle)
          setEditTxAccounts(mapped.accounts as unknown as WorkspaceAccount[])
          setEditTxCategories(mapped.categories as unknown as WorkspaceCategory[])
          setEditTxTags(mapped.tags as unknown as WorkspaceTag[])
          return mapped
        } else {
          const [accts, cats, tagsList] = await Promise.all([
            fetchWorkspaceAccounts(token, { ledgerId, limit: 2000 }),
            fetchWorkspaceCategories(token, { ledgerId, limit: 5000 }),
            fetchWorkspaceTags(token, { ledgerId, limit: 2000 }),
          ])
          if (request !== refsRequest.current) return null
          setEditTxAccounts(accts)
          setEditTxCategories(cats)
          setEditTxTags(tagsList)
          return { accounts: accts, categories: cats, tags: tagsList }
        }
      } catch (err) {
        if (request === refsRequest.current) notifyError(err)
        return null
      } finally {
        if (request === refsRequest.current) setRefsLoading(false)
      }
    },
    [token, ledgers, notifyError],
  )

  // 监听全局 openEditTx 事件 — 任何页 dispatch 都会被这里接住
  // 先 await fetch refs 再 open dialog,避免下拉空数据闪现
  useEffect(() => {
    return onOpenEditTx(async (tx) => {
      const ledgerId = tx.ledger_id
      if (!ledgerId || !writableLedgers.some((ledger) => ledger.ledger_id === ledgerId)) {
        notifyError(new Error(t('transactions.editor.unavailableLedger')))
        return
      }
      setEditTxLedgerId(ledgerId)
      setEditTxForm(transactionEditDraft(tx))
      // 等 refs 拉完再打开 dialog,确保 category/account/tag 下拉有数据
      if (await loadRefsForLedger(ledgerId)) setEditTxOpen(true)
    })
  }, [loadRefsForLedger, writableLedgers, notifyError, t])

  // 监听全局 openNewTx 事件 — CmdK / CalendarPage / 任意页 dispatch 都接住,
  // 不再要求触发方先 navigate 到 transactions 再 dispatch。
  // 日期入口显式传账本，普通快捷键用当前可写账本。
  useEffect(() => {
    return onOpenNewTx(async (prefill) => {
      const ledgerId =
        prefill?.ledgerId ||
        (activeLedgerId &&
        writableLedgers.some((l) => l.ledger_id === activeLedgerId)
          ? activeLedgerId
          : writableLedgers[0]?.ledger_id) ||
        ''
      const defaults = txDefaults()
      const ledger = writableLedgers.find((l) => l.ledger_id === ledgerId)
      if (!ledger) {
        notifyError(new Error(t('transactions.editor.unavailableLedger')))
        return
      }
      setEditTxLedgerId(ledgerId)
      const refs = await loadRefsForLedger(ledgerId)
      if (!refs) return
      // Use the just-loaded dictionary. React state may still belong to the
      // previous ledger, and the account may have been renamed or hidden.
      const account = prefill?.accountId
        ? accountTransactionFields(ledger, refs.accounts, prefill.accountId)
        : null
      if (prefill?.accountId && !account) {
        notifyError(new Error(t('accounts.error.recordUnavailable')))
        return
      }
      const category = prefill?.categoryId
        ? recordingCategories(refs.categories, ledger.category_preferences).find(c => c.id === prefill.categoryId)
        : undefined
      const tag = prefill?.tagId ? refs.tags.find(row => row.id === prefill.tagId) : undefined
      setEditTxForm({
        ...defaults,
        ...account,
        ...(prefill?.categoryId && { categoryPreset: true }),
        ...(category && {
          tx_type: category.kind, category_kind: category.kind,
          category_id: category.id, category_name: category.name,
        }),
        ...(tag && { tags: [tag.name] }),
        happened_at: prefill?.happenedAt || defaults.happened_at,
        ...(prefill?.settlement && settlementDraft(
          prefill.settlement, prefill.currency || '', ledger, refs.accounts, sessionUserId,
        )),
        ...(prefill?.debtPayment ? {
          tx_type: 'transfer',
          category_kind: 'transfer',
          currency: prefill.currency || '',
          from_account_name: prefill.debtPayment.fromAccount,
          to_account_name: prefill.debtPayment.toAccount,
          financial_details: {
            ...defaultFinancialDetails, debt_kind: prefill.debtPayment.kind,
            debt_origin_id: prefill.debtPayment.originalId,
          },
        } : {}),
      })
      setEditTxOpen(true)
    })
  }, [loadRefsForLedger, writableLedgers, activeLedgerId, sessionUserId, notifyError, t])

  // ledger 切换(理论上编辑模式下 ledger 不可改,新建模式下才能切)
  const handleLedgerChange = useCallback(
    (ledgerId: string) => {
      setEditTxLedgerId(ledgerId)
      void loadRefsForLedger(ledgerId)
    },
    [loadRefsForLedger],
  )

  const handleSaveTx = useCallback(async (attachments: AttachmentRef[] = editTxForm.attachments): Promise<boolean> => {
    const ledgerId = editTxLedgerId.trim()
    if (!ledgerId || (editTxForm.editingLedgerId && editTxForm.editingLedgerId !== ledgerId)) {
      notifyError(new Error(t('transactions.error.ledgerRequired')))
      return false
    }
    const adjustment = transactionAmounts(editTxForm, editTxAccounts)
    if (!adjustment) {
      notifyError(new Error(t('transactions.error.amountInvalid')))
      return false
    }
    const amountNum = adjustment.amount
    if (editTxForm.tx_type !== 'transfer' && !editTxForm.financial_details?.settlement_kind && !editTxForm.category_name.trim()) {
      notifyError(new Error(t('transactions.error.categoryRequired')))
      return false
    }
    if (editTxForm.financial_details?.settlement_kind && !editTxForm.account_name.trim()) {
      notifyError(new Error(t('recording.receivingAccountRequired')))
      return false
    }
    if (editTxForm.tx_type === 'transfer') {
      if (
        !editTxForm.from_account_name.trim() ||
        !editTxForm.to_account_name.trim()
      ) {
        notifyError(new Error(t('transactions.error.transferAccountsRequired')))
        return false
      }
      if (
        editTxForm.from_account_name.trim() ===
        editTxForm.to_account_name.trim()
      ) {
        notifyError(new Error(t('transactions.error.transferAccountsDifferent')))
        return false
      }
    }

    // v30 多币种:共享 helper(override 口径/编辑防漂移/改回本位币),与
    // TransactionsPage 提交完全同一实现。
    const ledgerBase = (
      ledgers.find((l) => l.ledger_id === ledgerId)?.currency || 'CNY'
    )
      .trim()
      .toUpperCase()
    // Transfer endpoints come from the same currency-filtered dictionary.
    // Changing the denomination must update the settlement snapshot as well.
    let currencyFields
    try {
      currencyFields = await resolveCurrencyFields({
        token, ledgerBase, currency: editTxForm.currency || ledgerBase, amount: amountNum,
        originalCurrency: editTxForm.editingId ? editTxForm.original_currency : undefined,
      })
    } catch {
      notifyError(new Error(t('transactions.error.rateMissing')))
      return false
    }
    const payload = {
      tx_type: editTxForm.tx_type,
      amount: amountNum,
      financial_details: adjustment.details,
      happened_at: editTxForm.happened_at,
      note: editTxForm.note || null,
      ...transactionLinks(editTxForm, editTxAccounts, editTxCategories, editTxTags),
      attachments,
      // §三 标记按 type 条件落库:转账两者都置 false;收入只允许 stats;支出两者都允许。
      exclude_from_stats:
        editTxForm.tx_type === 'transfer' ? false : editTxForm.exclude_from_stats,
      exclude_from_budget:
        editTxForm.tx_type === 'expense' ? editTxForm.exclude_from_budget : false,
      ...currencyFields
    }

    try {
      const result = await retryOnConflict(ledgerId, (base) =>
        editTxForm.editingId
          ? updateTransaction(token, ledgerId, editTxForm.editingId, base, {
              ...payload, expected_revision: editTxForm.editingRevision,
            })
          : createTransaction(token, ledgerId, base, payload),
      )
      if (!editTxForm.editingId && payload.financial_details?.settlement_kind === 'reimbursement_receipt' && payload.account_id) {
        rememberReimbursementAccount(sessionUserId, ledgerId, editTxForm.currency || ledgerBase, payload.account_id)
      }
      rememberTxCategory(sessionUserId, ledgerId, editTxForm, payload.category_id)
      rememberCategoryAccount(payload.account_id)
      if (result.pending) toast.info(t('localSync.saved'))
      else notifySuccess(t(editTxForm.editingId ? 'notice.txUpdated' : 'notice.txCreated'))
      notifyTransactionChange(ledgerId)
      return true
    } catch (err) {
      if (isWriteConflict(err)) {
        // 让其它页 refresh,这里只是关掉
      }
      notifyError(err)
      return false
    }
  }, [
    editTxLedgerId,
    editTxForm,
    editTxCategories,
    editTxAccounts,
    editTxTags,
    sessionUserId,
    rememberCategoryAccount,
    notifyTransactionChange,
    ledgers,
    token,
    retryOnConflict,
    isWriteConflict,
    t,
    notifyError,
    notifySuccess,
    toast,
  ])

  void currency

  // ==================== 分类编辑 ====================

  // 监听 openEditCategory:cat 自带 ledger_id,把 form 填上 + 拉一遍 ledger 内
  // 所有 categories(给 parent picker 用) + 打开
  // 同样 await 后再 open,parent picker 要的数据先到位
  useEffect(() => {
    return onOpenEditCategory(async (cat) => {
      const ledgerId = cat.ledger_id || writableLedgers[0]?.ledger_id || ''
      setEditCatLedgerId(ledgerId)
      setEditCatForm({
        editingId: cat.id,
        editingOwnerUserId: cat.created_by_user_id || '',
        name: cat.name,
        kind: cat.kind,
        level: String(cat.level ?? ''),
        sort_order: String(cat.sort_order ?? ''),
        icon: cat.icon || '',
        icon_type: cat.icon_type || 'material',
        custom_icon_path: cat.custom_icon_path || '',
        icon_cloud_file_id: cat.icon_cloud_file_id || '',
        icon_cloud_sha256: cat.icon_cloud_sha256 || '',
        parent_name: cat.parent_name || '',
        parent_sync_id: cat.parent_sync_id || '',
      })
      try {
        const cats = await fetchWorkspaceCategories(token, { ledgerId, limit: 500 })
        setEditCatRows(cats)
      } catch {
        setEditCatRows([])
      }
      setEditCatOpen(true)
    })
  }, [token, writableLedgers])

  const handleSaveCat = useCallback(async (): Promise<boolean> => {
    const ledgerId = editCatLedgerId.trim()
    if (!ledgerId) {
      notifyError(new Error(t('shell.selectLedgerFirst')))
      return false
    }
    try {
      const payload = {
        name: editCatForm.name,
        kind: editCatForm.kind,
        level: editCatForm.level ? Number(editCatForm.level) : null,
        sort_order: editCatForm.sort_order ? Number(editCatForm.sort_order) : null,
        icon: categoryIconForSave(editCatForm),
        icon_type: editCatForm.icon_type || null,
        custom_icon_path: editCatForm.custom_icon_path || null,
        icon_cloud_file_id: editCatForm.icon_cloud_file_id || null,
        icon_cloud_sha256: editCatForm.icon_cloud_sha256 || null,
        parent_name: editCatForm.parent_name || null,
        parent_sync_id: editCatForm.parent_sync_id || null,
      }
      await retryOnConflict(ledgerId, (base) =>
        editCatForm.editingId
          ? updateCategory(token, ledgerId, editCatForm.editingId, base, payload)
          : createCategory(token, ledgerId, base, payload),
      )
      notifySuccess(
        editCatForm.editingId
          ? t('notice.categoryUpdated')
          : t('notice.categoryCreated'),
      )
      return true
    } catch (err) {
      notifyError(err)
      return false
    }
  }, [
    editCatLedgerId,
    editCatForm,
    token,
    retryOnConflict,
    t,
    notifyError,
    notifySuccess,
  ])

  return (
    <>
      <TransactionsPanel
      dialogOnlyMode
      hideAmounts={hideAmounts}
      baseCurrency={editTxBase}
      currencyRates={editTxRates}
      form={editTxForm}
      rows={[]}
      total={0}
      page={1}
      pageSize={20}
      accounts={filteredEditTxAccounts}
      categories={editTxCategories}
      pickerCategories={editTxChoices}
      tags={editTxTags}
      ledgerOptions={ledgerOptions}
      writeLedgerId={editTxLedgerId}
      onWriteLedgerIdChange={handleLedgerChange}
      onPageChange={() => undefined}
      onPageSizeChange={() => undefined}
      canWrite={writableLedgers.some((ledger) => ledger.ledger_id === editTxLedgerId)}
      dictionariesLoading={refsLoading}
      onFormChange={setEditTxForm}
      dialogOpen={editTxOpen}
      onDialogOpenChange={setEditTxOpen}
      onSave={handleSaveTx}
      onUploadAttachment={(file) => uploadTransactionImage(token, editTxLedgerId, file)}
      onReset={() => setEditTxForm(txDefaults())}
      onReload={() => undefined}
      onPreviewAttachment={previewAttachment}
      resolveAttachmentPreviewUrl={(ref) => resolvePreview(ref.cloudFileId || '')}
      iconPreviewUrlByFileId={iconPreviewByFileId}
      onEdit={() => undefined}
      onDelete={() => undefined}
    />
    <CategoriesPanel
      dialogOnlyMode
      form={editCatForm}
      rows={editCatRows}
      iconPreviewUrlByFileId={iconPreviewByFileId}
      canManage
      dialogOpen={editCatOpen}
      onDialogOpenChange={setEditCatOpen}
      onFormChange={setEditCatForm}
      onSave={handleSaveCat}
      onReset={() => setEditCatForm(categoryDefaults())}
      onEdit={() => undefined}
      onDelete={() => undefined}
      onUploadIcon={async (file) => {
        const ledgerId = editCatLedgerId.trim()
        if (!ledgerId) return null
        try {
          const out = await uploadAttachment(token, { ledger_id: ledgerId, file })
          return { fileId: out.file_id, sha256: out.sha256 }
        } catch (err) {
          notifyError(err)
          return null
        }
      }}
    />
    </>
  )
}
