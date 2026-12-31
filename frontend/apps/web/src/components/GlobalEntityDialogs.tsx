import { useCallback, useEffect, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'

import {
  ApiError,
  deleteTransaction,
  fetchSharedResources,
  fetchWorkspaceAccounts,
  fetchWorkspaceCategories,
  fetchWorkspaceTags,
  fetchWorkspaceTransactions,
  type WorkspaceAccount,
  type WorkspaceCategory,
  type WorkspaceTag,
  type WorkspaceTransaction,
} from '@beecount/api-client'
import { useT, useToast } from '@beecount/ui'
import { ConfirmDialog, formatTransactionTime, transactionTypeKey, type CreditCardStatement } from '@beecount/web-features'

import { useLedgerWrite } from '../app/useLedgerWrite'
import { useAttachmentPreview } from '../context/AttachmentPreviewContext'
import { useAttachmentCache } from '../context/AttachmentCacheContext'
import { useAuth } from '../context/AuthContext'
import { useLedgers } from '../context/LedgersContext'
import { useNotifyTransactionChange, useSyncRefresh } from '../context/SyncSocketContext'
import { localizeError } from '../i18n/errors'
import { CREDIT_ALLOCATION_CHANGED, loadCreditCardStatement } from '../lib/creditStatementLoader'
import { detailTransactionActions, loadDetailRange } from '../lib/detailTransactions'
import { sharedCategoryToReadCategory } from '../lib/shared-ledger-mappers'
import {
  addTransactionForDate,
  dispatchOpenEditAccount,
  dispatchOpenEditCategory,
  dispatchOpenNewTx,
  dispatchOpenEditTx,
  onOpenDetailAccount,
  onOpenDetailCategory,
  onOpenDetailTag,
  onOpenDetailTx,
  type AccountEditFocusField,
  type DetailScope,
} from '../lib/txDialogEvents'
import { AccountDetailDialog } from './dialogs/AccountDetailDialog'
import { accountTransactionLedger } from '../lib/accountTransactions'
import { CategoryDetailDialog } from './dialogs/CategoryDetailDialog'
import { TagDetailDialog } from './dialogs/TagDetailDialog'
import { TransactionDetailDialog } from './dialogs/TransactionDetailDialog'

const DETAIL_PAGE_SIZE = 50
// CategoryDetail 的 stats batch 上限。单账本单分类的交易量上限,950 以下场景
// 拉一次就能拿全;超过则在 UI 提示用户精度被截断。1000 是 server 的硬上限,
// 留 50 缓冲避免边界 off-by-one。
const CATEGORY_STATS_LIMIT = 1000

/**
 * 全局实体详情弹窗容器 — 监听 4 类 detail 事件,在 AppShell 顶层渲染对应弹窗。
 *
 * 之前各 *Page 自己管自己的详情弹窗,导致跨页打开(例如 health 页点 sample
 * 想看交易详情)必须先跳到目标页才能渲染,体验割裂。
 *
 * 集中管理后:
 *  - 任意页点 dispatchOpenDetailX(entity) → 弹窗在当前页面就开
 *  - tx detail 是轻量(只展示字段)直接渲染
 *  - account / category / tag 的弹窗内部带交易列表,这里在事件触发时
 *    懒拉对应交易数据
 *  - 详情 → 编辑链路:点编辑按钮 → 跳到对应 page + 派发 openEditX 事件,
 *    page 端的编辑弹窗接管
 */
export function GlobalEntityDialogs() {
  const navigate = useNavigate()
  const t = useT()
  const toast = useToast()
  const { retryOnConflict } = useLedgerWrite()
  const notifyTransactionChange = useNotifyTransactionChange()
  const { token } = useAuth()
  const { activeLedgerId, currentLedger, ledgers, currency: activeCurrency } = useLedgers()
  const { previewMap: iconPreviewByFileId, resolvePreview } = useAttachmentCache()
  const previewAttachment = useAttachmentPreview()

  // 4 个独立 state — 互不影响,可同时打开(不太可能但理论支持)
  const [tx, setTx] = useState<WorkspaceTransaction | null>(null)
  const [pendingDelete, setPendingDelete] = useState<WorkspaceTransaction | null>(null)
  const [deleting, setDeleting] = useState(false)

  const [account, setAccount] = useState<WorkspaceAccount | null>(null)
  const [accountScope, setAccountScope] = useState<DetailScope>('current')
  const [accountTxs, setAccountTxs] = useState<WorkspaceTransaction[]>([])
  const [accountTotal, setAccountTotal] = useState(0)
  const [accountOffset, setAccountOffset] = useState(0)
  const [accountLoading, setAccountLoading] = useState(false)
  const accountTxSeq = useRef(0)
  const accountRefreshSeq = useRef(0)
  const [creditStatement, setCreditStatement] = useState<CreditCardStatement | null>(null)
  const [creditStatementLoading, setCreditStatementLoading] = useState(false)
  const [creditStatementError, setCreditStatementError] = useState(false)
  const creditStatementSeq = useRef(0)

  const [category, setCategory] = useState<WorkspaceCategory | null>(null)
  const [categoryScope, setCategoryScope] = useState<DetailScope>('current')
  const [categoryDirectOnly, setCategoryDirectOnly] = useState(false)
  const [categoryCatalog, setCategoryCatalog] = useState<WorkspaceCategory[]>([])
  const [categoryTxs, setCategoryTxs] = useState<WorkspaceTransaction[]>([])
  const [categoryTotal, setCategoryTotal] = useState(0)
  const [categoryOffset, setCategoryOffset] = useState(0)
  const [categoryLoading, setCategoryLoading] = useState(false)
  const categoryTxSeq = useRef(0)
  const categoryStatsSeq = useRef(0)
  const categoryCatalogSeq = useRef(0)
  // Stats 批量数据 — 跟 categoryScope 联动:current 限当前账本,all 跨账本。
  const [categoryStatsTxs, setCategoryStatsTxs] = useState<WorkspaceTransaction[]>([])
  const [categoryStatsLoading, setCategoryStatsLoading] = useState(false)
  const [categoryStatsTruncated, setCategoryStatsTruncated] = useState(false)

  const [tag, setTag] = useState<WorkspaceTag | null>(null)
  const [tagScope, setTagScope] = useState<DetailScope>('current')
  const [tagTxs, setTagTxs] = useState<WorkspaceTransaction[]>([])
  const [tagTotal, setTagTotal] = useState(0)
  const [tagOffset, setTagOffset] = useState(0)
  const [tagLoading, setTagLoading] = useState(false)
  const tagTxSeq = useRef(0)

  // 共享 tags 字典 — 4 个详情弹窗里 TransactionList 渲染 tag chip 都要
  const [tagsDict, setTagsDict] = useState<WorkspaceTag[]>([])

  // 监听 tx detail
  useEffect(() => {
    return onOpenDetailTx((next) => {
      setTx(next)
      // 顺手拉一份 tags 字典,详情弹窗里的 tag chip 要按 color 渲染
      if (tagsDict.length === 0) {
        void fetchWorkspaceTags(token, { limit: 500 })
          .then(setTagsDict)
          .catch(() => undefined)
      }
    })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [token])

  const loadAccountTxs = useCallback(
    async (accountSyncId: string, scope: DetailScope, offset: number, limit = DETAIL_PAGE_SIZE) => {
      const seq = ++accountTxSeq.current
      setAccountLoading(true)
      try {
        // 按账户 ID 查收支和转账两端，名称模糊搜索会混入名称相近的其他账户。
        const page = await loadDetailRange(offset, limit, (start, count) => fetchWorkspaceTransactions(token, {
          accountSyncId,
          groupReimbursements: true,
          ledgerId: scope === 'current' ? activeLedgerId || undefined : undefined,
          limit: count, offset: start,
        }), () => seq === accountTxSeq.current)
        if (!page || seq !== accountTxSeq.current) return
        setAccountTxs((prev) => (offset === 0 ? page.items : [...prev, ...page.items]))
        setAccountTotal(page.total)
        setAccountOffset(offset + page.items.length)
      } catch {
        // 静默,弹窗里展示空 list 即可
      } finally {
        if (seq === accountTxSeq.current) setAccountLoading(false)
      }
    },
    [token, activeLedgerId],
  )

  const loadAccountCreditStatement = useCallback(
    async (acc: WorkspaceAccount) => {
      const seq = ++creditStatementSeq.current
      if ((acc.account_type || '') !== 'credit_card' || !acc.billing_day) {
        setCreditStatement(null)
        setCreditStatementLoading(false)
        setCreditStatementError(false)
        return
      }
      setCreditStatement(null)
      setCreditStatementLoading(true)
      setCreditStatementError(false)
      try {
        const stmt = await loadCreditCardStatement(token, acc)
        if (creditStatementSeq.current !== seq) return
        setCreditStatement(stmt)
      } catch {
        if (creditStatementSeq.current !== seq) return
        setCreditStatement(null)
        setCreditStatementError(true)
      } finally {
        if (creditStatementSeq.current === seq) {
          setCreditStatementLoading(false)
        }
      }
    },
    [token],
  )

  // 操作期间可能已切换卡片或隐藏金额，只刷新仍打开的信用卡。
  useEffect(() => {
    if (account?.account_type !== 'credit_card') return
    const changed = () => { void loadAccountCreditStatement(account) }
    window.addEventListener(CREDIT_ALLOCATION_CHANGED, changed)
    return () => window.removeEventListener(CREDIT_ALLOCATION_CHANGED, changed)
  }, [account, loadAccountCreditStatement])

  // 监听 account detail
  useEffect(() => {
    return onOpenDetailAccount((acc, defaultScope) => {
      accountRefreshSeq.current += 1
      setAccount(acc)
      setAccountScope(defaultScope)
      setAccountTxs([])
      setAccountTotal(0)
      setAccountOffset(0)
      void loadAccountTxs(acc.id, defaultScope, 0)
      void loadAccountCreditStatement(acc)
      // 同时拉一份 tags 字典(如还没拉)
      if (tagsDict.length === 0) {
        void fetchWorkspaceTags(token, { limit: 500 }).then(setTagsDict).catch(() => undefined)
      }
    })
  }, [loadAccountTxs, loadAccountCreditStatement, token, tagsDict.length])

  // 从流水进入编辑、登记退款等操作后，账户弹窗仍在后台。原位刷新已加载的
  // 范围和余额，避免关闭编辑器后看到旧账单，或被上一次切换范围的请求覆盖。
  useSyncRefresh(() => {
    if (!account) return
    const limit = Math.max(DETAIL_PAGE_SIZE, accountOffset)
    void loadAccountTxs(account.id, accountScope, 0, limit)
    const seq = ++accountRefreshSeq.current
    void fetchWorkspaceAccounts(token, { q: account.name })
      .then((rows) => {
        if (seq !== accountRefreshSeq.current) return
        const latest = rows.find((row) => row.id === account.id)
        if (!latest) return
        setAccount(latest)
        void loadAccountCreditStatement(latest)
      })
      .catch(() => undefined)
  })

  const handleAccountScopeChange = useCallback(
    (next: DetailScope) => {
      if (!account || next === accountScope) return
      setAccountScope(next)
      setAccountTxs([])
      setAccountTotal(0)
      setAccountOffset(0)
      void loadAccountTxs(account.id, next, 0)
    },
    [account, accountScope, loadAccountTxs],
  )

  const loadCategoryCatalog = useCallback(
    async (scope: DetailScope) => {
      const seq = ++categoryCatalogSeq.current
      try {
        if (scope === 'current' && activeLedgerId && currentLedger?.is_shared) {
          const bundle = await fetchSharedResources(token, activeLedgerId)
          if (seq !== categoryCatalogSeq.current) return
          setCategoryCatalog(
            bundle.categories.map(sharedCategoryToReadCategory) as unknown as WorkspaceCategory[],
          )
          return
        }
        const rows = await fetchWorkspaceCategories(token, {
          ledgerId: scope === 'current' ? activeLedgerId || undefined : undefined,
          limit: 500,
        })
        if (seq === categoryCatalogSeq.current) setCategoryCatalog(rows)
      } catch {
        // 静默降级：即使目录拉取失败，仍可按 tx 里的 category_id/name 展示明细
      }
    },
    [token, activeLedgerId, currentLedger?.is_shared],
  )

  const loadCategoryTxs = useCallback(
    async (
      categorySyncId: string,
      scope: DetailScope,
      offset: number,
      directOnly: boolean,
      limit = DETAIL_PAGE_SIZE,
    ) => {
      const seq = ++categoryTxSeq.current
      setCategoryLoading(true)
      try {
        const page = await loadDetailRange(offset, limit, (start, count) => fetchWorkspaceTransactions(token, {
          categorySyncId,
          directOnly,
          groupReimbursements: true,
          ledgerId: scope === 'current' ? activeLedgerId || undefined : undefined,
          limit: count, offset: start,
        }), () => seq === categoryTxSeq.current)
        if (!page || seq !== categoryTxSeq.current) return
        setCategoryTxs((prev) => (offset === 0 ? page.items : [...prev, ...page.items]))
        setCategoryTotal(page.total)
        setCategoryOffset(offset + page.items.length)
      } catch {
        // ignore
      } finally {
        if (seq === categoryTxSeq.current) setCategoryLoading(false)
      }
    },
    [token, activeLedgerId],
  )

  /** 拉一次大批量用于客户端聚合 KPI / 趋势 / Top / 二级分类拆解。scope=current 限定当前账本,
   *  scope=all 跨账本。cap=1000 — 超过显示截断提示,KPI 仍可用但精度下降。 */
  const loadCategoryStats = useCallback(
    async (categorySyncId: string, scope: DetailScope, directOnly: boolean) => {
      const seq = ++categoryStatsSeq.current
      setCategoryStatsLoading(true)
      setCategoryStatsTruncated(false)
      try {
        const page = await fetchWorkspaceTransactions(token, {
          categorySyncId,
          directOnly,
          ledgerId: scope === 'current' ? activeLedgerId || undefined : undefined,
          limit: CATEGORY_STATS_LIMIT,
          offset: 0,
        })
        if (seq !== categoryStatsSeq.current) return
        setCategoryStatsTxs(page.items)
        setCategoryStatsTruncated(page.total > page.items.length)
      } catch {
        if (seq === categoryStatsSeq.current) setCategoryStatsTxs([])
      } finally {
        if (seq === categoryStatsSeq.current) setCategoryStatsLoading(false)
      }
    },
    [token, activeLedgerId],
  )

  useSyncRefresh(() => {
    if (!category) return
    void loadCategoryTxs(category.id, categoryScope, 0, categoryDirectOnly, Math.max(DETAIL_PAGE_SIZE, categoryOffset))
    void loadCategoryStats(category.id, categoryScope, categoryDirectOnly)
    void loadCategoryCatalog(categoryScope)
  })

  const openCategoryDetail = useCallback(
    (cat: WorkspaceCategory, scope: DetailScope, directOnly: boolean) => {
      setCategory(cat)
      setCategoryScope(scope)
      setCategoryDirectOnly(directOnly)
      setCategoryTxs([])
      setCategoryTotal(0)
      setCategoryOffset(0)
      setCategoryStatsTxs([])
      setCategoryStatsTruncated(false)
      void loadCategoryTxs(cat.id, scope, 0, directOnly)
      void loadCategoryStats(cat.id, scope, directOnly)
      void loadCategoryCatalog(scope)
      if (tagsDict.length === 0) {
        void fetchWorkspaceTags(token, { limit: 500 }).then(setTagsDict).catch(() => undefined)
      }
    },
    [loadCategoryTxs, loadCategoryStats, loadCategoryCatalog, token, tagsDict.length],
  )

  // 监听 category detail
  useEffect(() => {
    return onOpenDetailCategory((cat, defaultScope, options) => {
      openCategoryDetail(cat, defaultScope, Boolean(options?.directOnly))
    })
  }, [openCategoryDetail])

  const handleCategoryScopeChange = useCallback(
    (next: DetailScope) => {
      if (!category || next === categoryScope) return
      openCategoryDetail(category, next, categoryDirectOnly)
    },
    [category, categoryScope, categoryDirectOnly, openCategoryDetail],
  )

  const handleCategoryDirectOnlyChange = useCallback(
    (nextDirectOnly: boolean) => {
      if (!category || nextDirectOnly === categoryDirectOnly) return
      openCategoryDetail(category, categoryScope, nextDirectOnly)
    },
    [category, categoryScope, categoryDirectOnly, openCategoryDetail],
  )

  const handleCategoryDrillDown = useCallback(
    (nextCategory: WorkspaceCategory, nextDirectOnly = false) => {
      openCategoryDetail(nextCategory, categoryScope, nextDirectOnly)
    },
    [categoryScope, openCategoryDetail],
  )

  const loadTagTxs = useCallback(
    async (tagSyncId: string, scope: DetailScope, offset: number, limit = DETAIL_PAGE_SIZE) => {
      const seq = ++tagTxSeq.current
      setTagLoading(true)
      try {
        const page = await loadDetailRange(offset, limit, (start, count) => fetchWorkspaceTransactions(token, {
          tagSyncId,
          groupReimbursements: true,
          ledgerId: scope === 'current' ? activeLedgerId || undefined : undefined,
          limit: count, offset: start,
        }), () => seq === tagTxSeq.current)
        if (!page || seq !== tagTxSeq.current) return
        setTagTxs((prev) => (offset === 0 ? page.items : [...prev, ...page.items]))
        setTagTotal(page.total)
        setTagOffset(offset + page.items.length)
      } catch {
        // ignore
      } finally {
        if (seq === tagTxSeq.current) setTagLoading(false)
      }
    },
    [token, activeLedgerId],
  )

  useSyncRefresh(() => {
    if (tag) void loadTagTxs(tag.id, tagScope, 0, Math.max(DETAIL_PAGE_SIZE, tagOffset))
  })

  // 监听 tag detail
  useEffect(() => {
    return onOpenDetailTag((nextTag, defaultScope) => {
      setTag(nextTag)
      setTagScope(defaultScope)
      setTagTxs([])
      setTagTotal(0)
      setTagOffset(0)
      void loadTagTxs(nextTag.id, defaultScope, 0)
      if (tagsDict.length === 0) {
        void fetchWorkspaceTags(token, { limit: 500 }).then(setTagsDict).catch(() => undefined)
      }
    })
  }, [loadTagTxs, token, tagsDict.length])

  const handleTagScopeChange = useCallback(
    (next: DetailScope) => {
      if (!tag || next === tagScope) return
      setTagScope(next)
      setTagTxs([])
      setTagTotal(0)
      setTagOffset(0)
      void loadTagTxs(tag.id, next, 0)
    },
    [tag, tagScope, loadTagTxs],
  )

  // 详情 → 编辑:派发事件到 GlobalEditDialogs(任何页都挂载,事件总能被
  // 接住,无需跳页)。Category 编辑暂时还要 fallback 跳页(分类编辑表单
  // 依赖 inline icon picker,数据流复杂,后续单独全局化)。
  const handleEditTx = useCallback(
    (target: WorkspaceTransaction) => {
      setTx(null)
      dispatchOpenEditTx(target)
    },
    [],
  )

  const transactionActions = detailTransactionActions(ledgers, handleEditTx, setPendingDelete)

  async function confirmDeleteTransaction() {
    if (!pendingDelete || deleting) return
    if (!transactionActions.canManage(pendingDelete)) {
      setPendingDelete(null)
      toast.error(t('error.WRITE_ROLE_FORBIDDEN'), t('notice.error'))
      return
    }
    const { id, ledger_id, revision } = pendingDelete
    // Deletion can start inside a batch or via the linked original. Close
    // that viewer, but never a different transaction opened while saving.
    const closeViewedTransaction = () => setTx((current) => current === tx ? null : current)
    setDeleting(true)
    try {
      const result = await retryOnConflict(ledger_id, (base) => deleteTransaction(token, ledger_id, id, base, revision))
      closeViewedTransaction()
      notifyTransactionChange(ledger_id)
      if (result.pending) toast.info(t('localSync.saved'))
      else toast.success(t('notice.txDeleted'), t('notice.success'))
    } catch (err) {
      if (err instanceof ApiError && (err.code === 'REVISION_CONFLICT' || err.status === 404)) {
        closeViewedTransaction()
        notifyTransactionChange(ledger_id)
      }
      toast.error(localizeError(err, t), t('notice.error'))
    } finally {
      setDeleting(false)
      setPendingDelete(null)
    }
  }

  const handleEditCategory = useCallback(
    (cat: WorkspaceCategory) => {
      setCategory(null)
      dispatchOpenEditCategory(cat)
    },
    [],
  )

  const closeAccount = useCallback(() => {
    accountTxSeq.current += 1
    accountRefreshSeq.current += 1
    creditStatementSeq.current += 1
    setAccount(null)
    setCreditStatement(null)
    setCreditStatementLoading(false)
    setCreditStatementError(false)
  }, [])

  const handleSetupCreditDates = useCallback(
    (target: WorkspaceAccount, focusField: AccountEditFocusField) => {
      closeAccount()
      dispatchOpenEditAccount(target, focusField)
      navigate('/app/accounts')
    },
    [closeAccount, navigate],
  )

  const handleJumpToTransactions = useCallback(
    (cat: WorkspaceCategory, directOnly = false) => {
      const scopeAtJump = categoryScope
      setCategory(null)
      // 跳过去的 TransactionsPage 精确携带 category_sync_id + direct_only，
      // 替代早年 ?q=cat.name 模糊搜索；ledger filter 跟当前 scope 对齐。
      const params = new URLSearchParams()
      params.set('category_sync_id', cat.id)
      params.set('category_name', cat.name)
      if (directOnly) {
        params.set('direct_only', 'true')
      }
      if (scopeAtJump === 'current' && activeLedgerId) {
        params.set('ledger', activeLedgerId)
      }
      navigate(`/app/transactions?${params.toString()}`)
    },
    [navigate, activeLedgerId, categoryScope],
  )

  // 全部账本下展示的是个人字典。按账户记账的规则选择自有账本，避免预选共享账本的同名实体。
  const detailLedger = (scope: DetailScope) => accountTransactionLedger(ledgers, activeLedgerId, scope)
  const recordLedger = account && !account.hidden ? detailLedger(accountScope) : null

  return (
    <>
      <TransactionDetailDialog
        onAddForDate={addTransactionForDate(ledgers.find(l => l.ledger_id === tx?.ledger_id))}
        tx={tx}
        ledger={ledgers.find(l => l.ledger_id === tx?.ledger_id)}
        canManage={Boolean(tx && transactionActions.canManage(tx))}
        tags={tagsDict}
        onClose={() => setTx(null)}
        onEdit={transactionActions.onEdit}
        onBatchSaved={(count, book) => {
          setTx(current => current === tx ? null : current)
          notifyTransactionChange(book)
          toast.success(t('batchReimbursement.updated', { count }))
        }}
        onDelete={transactionActions.onDelete}
      />
      <AccountDetailDialog
        onAddForDate={addTransactionForDate(recordLedger, { accountId: account?.id })}
        account={account}
        onNewTransaction={account && recordLedger
          ? () => dispatchOpenNewTx({ accountId: account.id, ledgerId: recordLedger.ledger_id })
          : undefined}
        scope={accountScope}
        onScopeChange={handleAccountScopeChange}
        transactions={accountTxs}
        transactionActions={transactionActions}
        total={accountTotal}
        offset={accountOffset}
        loading={accountLoading}
        tags={tagsDict}
        creditStatement={creditStatement}
        creditStatementLoading={creditStatementLoading}
        creditStatementError={creditStatementError}
        onRetryCreditStatement={() => {
          if (account) void loadAccountCreditStatement(account)
        }}
        onSetupCreditDates={(target, focusField) =>
          handleSetupCreditDates(target as WorkspaceAccount, focusField)
        }
        onPreviewAttachment={previewAttachment}
        resolveAttachmentPreviewUrl={ref => resolvePreview(ref.cloudFileId || '')}
        onClose={closeAccount}
        onLoadMore={(id, off) => void loadAccountTxs(id, accountScope, off)}
      />
      <CategoryDetailDialog
        onAddForDate={addTransactionForDate(detailLedger(categoryScope), { categoryId: category?.id })}
        onPreviewAttachment={previewAttachment}
        category={category}
        allCategories={categoryCatalog}
        directOnly={categoryDirectOnly}
        onDirectOnlyChange={handleCategoryDirectOnlyChange}
        onSelectCategory={handleCategoryDrillDown}
        scope={categoryScope}
        onScopeChange={handleCategoryScopeChange}
        currency={activeCurrency}
        ledgers={ledgers}
        statsTransactions={categoryStatsTxs}
        statsLoading={categoryStatsLoading}
        statsTruncated={categoryStatsTruncated}
        transactions={categoryTxs}
        transactionActions={transactionActions}
        total={categoryTotal}
        offset={categoryOffset}
        loading={categoryLoading}
        tags={tagsDict}
        iconPreviewUrlByFileId={iconPreviewByFileId}
        ledgerMonthStartDay={currentLedger?.month_start_day ?? 1}
        onClose={() => {
          setCategory(null)
          setCategoryDirectOnly(false)
        }}
        onLoadMore={(syncId, off) =>
          void loadCategoryTxs(syncId, categoryScope, off, categoryDirectOnly)
        }
        onEdit={handleEditCategory}
        onJumpToTransactions={handleJumpToTransactions}
      />
      <TagDetailDialog
        onAddForDate={addTransactionForDate(detailLedger(tagScope), { tagId: tag?.id })}
        tag={tag}
        currency={activeCurrency}
        ledgers={ledgers}
        scope={tagScope}
        onScopeChange={handleTagScopeChange}
        transactions={tagTxs}
        total={tagTotal}
        offset={tagOffset}
        loading={tagLoading}
        tags={tagsDict}
        tagStatsById={{}}
        onPreviewAttachment={previewAttachment}
        resolveAttachmentPreviewUrl={ref => resolvePreview(ref.cloudFileId || '')}
        onClose={() => setTag(null)}
        onLoadMore={(syncId, off) => void loadTagTxs(syncId, tagScope, off)}
      />
      <ConfirmDialog
        open={Boolean(pendingDelete)}
        title={t('dialog.delete.title')}
        description={pendingDelete ? [
          pendingDelete.ledger_name,
          formatTransactionTime(pendingDelete.happened_at, 'datetime'),
          t(transactionTypeKey(pendingDelete)),
          `${pendingDelete.amount.toLocaleString()} ${pendingDelete.currency_code || ''}`.trim(),
          (pendingDelete.note?.trim() || pendingDelete.category_name || '').slice(0, 64),
          t('dialog.delete.description'),
        ].filter(Boolean).join(' · ') : ''}
        confirmText={t('dialog.delete.confirm')}
        cancelText={t('dialog.cancel')}
        loading={deleting}
        onCancel={() => setPendingDelete(null)}
        onConfirm={confirmDeleteTransaction}
      />
    </>
  )
}
