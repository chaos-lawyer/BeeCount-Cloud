import { pageKey } from '../../lib/pageShortcuts'
import { selectionLimit, selectionSnapshot, transactionQuery } from '../../lib/transactionSelection'
import { transactionAmounts, orderTransactionPage, transactionEditDraft, transactionLinks } from '@beecount/web-features'
import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react'
import { useNavigate as useNavigateRR, useSearchParams } from 'react-router-dom'

import { routePath, type AppRoute } from '../../state/router'

import { usePageCache } from '../../context/PageDataCacheContext'
import { useSyncRefresh } from '../../context/SyncSocketContext'
// AvatarDropdown / ChangelogDialog / LogsDialog / MobileBottomNav 已搬到 AppShell。
// AccountDetailDialog 现仅被 AccountsPage 使用。
// TagDetailDialog 现仅被 TagsPage 使用。
// AdminUsersSection 现仅被 AdminUsersPage 使用。
// BudgetsPanel 在 web-features 包,BudgetsPage 直接消费。
// LedgersSection 现仅被 LedgersPage 使用。
// OverviewSection 现仅被 OverviewPage 使用。
// SettingsHealthSection 现仅被 SettingsHealthPage 使用。
// SettingsProfileAppearanceSection 现仅被 SettingsProfilePage 使用。
import { useAuth } from '../../context/AuthContext'
import { useShowTransactionTime } from '../../hooks/useShowTransactionTime'
import { useLedgers } from '../../context/LedgersContext'
import { useSharedLedgerResources } from '../../context/SharedLedgerResourcesContext'
import {
  bundleToReadResources,
  isSharedEditorLedger,
} from '../../lib/shared-ledger-mappers'

import {
  Bookmark, CalendarDays, CheckSquare, ChevronDown, Download, Ellipsis, List, ListFilter,
  ListChecks, ReceiptText, Search, Table2,
} from 'lucide-react'
import { AmountVisibilityButton, useAmountVisibility } from '../../components/AmountVisibility'
import { useTransactionAccounts } from '../../hooks/useTransactionAccounts'
import { useCategoryAccount } from '../../hooks/useCategoryAccount'
import { recordingDraft, rememberTxCategory } from '../../lib/transactionCategory'
import { useTransactionView } from '../../hooks/useTransactionView'
import { claimCurrency, claimMinor, claimView } from '../../lib/reimbursementSheet'

import {
  useToast,
  Button,
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  Input,
  Label,
  usePrimaryColor,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  useLocale,
  useT
} from '@beecount/ui'

import {
  ApiError,
  batchDeleteTransactions, batchEditTransactions, type BatchEdit,
  downloadAttachment,
  type AttachmentRef,
  type ReadAccount,
  type ReadCategory,
  type ReadLedger,
  type ReadTag,
  type ReadTransaction,
  type WorkspaceTag,
  type ProfileMe,
  deleteLedger,
  createTransaction,
  type WriteCommitMeta,
  deleteTransaction,
  downloadWorkspaceTransactionsCsv,
  fetchAdminUsers,
  fetchReadLedgerDetail,
  fetchReadLedgers,
  type WorkspaceAccount,
  type WorkspaceCategory,
  type WorkspaceTransaction,
  fetchProfileMe,
  fetchWorkspaceAccounts,
  fetchWorkspaceCategories,
  fetchWorkspaceTags,
  fetchWorkspaceTransactions,
  patchProfileMe,
  updateLedgerMeta,
  updateTransaction
} from '@beecount/api-client'

import {
  resolveCurrencyFields,
  loadRatesToBase,
  CategoryPickerDialog,
  ConfirmDialog,
  TagPickerDialog,
  TransactionsPanel,
  uploadTransactionImage,
  canManageLedger,
  canWriteTransactions,
  txDefaults,
  recordingCategories,
  type TxForm
} from '@beecount/web-features'

import { useAttachmentPreview } from '../../context/AttachmentPreviewContext'
import { useAttachmentCache } from '../../context/AttachmentCacheContext'
import { ReimbursementDialog } from '../../components/tx-batch/ReimbursementDialog'
import { useDialogAmounts } from '../../components/tx-batch/useDialogAmounts'
import { SavedFilters } from '../../components/tx-batch/SavedFilters'
import { BatchEditDialog } from '../../components/tx-batch/BatchEditDialog'
import { BatchDeleteDialog } from '../../components/tx-batch/BatchDeleteDialog'
import { SelectionToolbar } from '../../components/tx-batch/SelectionToolbar'
import { localizeError } from '../../i18n/errors'
import { consumePendingShareText } from '../../lib/pwa-intake'
import { addTransactionForDate, dispatchOpenDetailTx } from '../../lib/txDialogEvents'
// AppLayout 已搬到 AppShell。
import type { AppSection } from '../../state/router'

type Notice = {
  type: 'default' | 'destructive'
  title: string
  message: string
} | null

type PendingDelete =
  | { kind: 'tx'; id: string; ledgerId: string; revision?: number }
  | { kind: 'account'; id: string }
  | { kind: 'category'; id: string }
  | { kind: 'tag'; id: string }
  | { kind: 'ledger'; id: string; ledgerId: string }
  | null


// TransactionsPage 是 /app/transactions 的独立 Page,不再接 legacy 桥 props。
// token / activeLedgerId 走 Auth/Ledgers context,route.section
// 固定为 'transactions'(外层 react-router 已经按 path 分派好了)。

const reviewFilters = ['unattached_card', 'unclassified', 'pending'] as const

type TxFilter = {
  review: string
  q: string
  txType: '' | 'expense' | 'income' | 'transfer'
  accountSyncId: string
  /** 金额下限(含),空字符串 = 不限。string 形式存以便绑 input,提交时转 number。 */
  amountMin: string
  /** 金额上限(含)。 */
  amountMax: string
  /** 日期下限(含),格式 YYYY-MM-DD,空 = 不限。 */
  dateFrom: string
  /** 日期上限(含整天)。提交时换成 next-day 00:00 传给 server 的 date_to。 */
  dateTo: string
  /** 分类 syncId 过滤。空 = 不限。 */
  categorySyncId: string
  /** 分类显示名(用来在按钮/标签上展示当前选中,UI 维度,不传给 server)。 */
  categoryName: string
  /** 是否仅看直接归属该父分类的交易（未细分）；重选/清除分类时必须复位为 false。 */
  directOnly: boolean
  /** 标签 syncId 精确过滤。空 = 不限。 */
  tagSyncId: string
  /** 标签显示名(同上,UI 维度)。 */
  tagName: string
}

const TX_PAGE_SIZE_DEFAULT = 20
// v1 → v2:加了 amount range / date range / category / tag 过滤,key 升版避免
// 旧 storage 数据 partial 回填出空字段。
const TX_FILTER_STORAGE_PREFIX = 'beecount:web:txFilter:v2'

function defaultTxFilter(): TxFilter {
  return {
    q: '',
    review: '',
    txType: '',
    accountSyncId: '',
    amountMin: '',
    amountMax: '',
    dateFrom: '',
    dateTo: '',
    categorySyncId: '',
    categoryName: '',
    directOnly: false,
    tagSyncId: '',
    tagName: '',
  }
}


function categoryFilterFromUrl(params: URLSearchParams) {
  const categorySyncId = (params.get('category_sync_id') || '').trim()
  if (!categorySyncId) return null
  const categoryName = (params.get('category_name') || '').trim()
  const directOnly = ['true', '1'].includes(params.get('direct_only') || '')
  return { categorySyncId, categoryName, directOnly }
}

function txFilterStorageKey(userId: string, ledgerFilter: string): string {
  const normalizedUserId = (userId || 'anonymous').trim() || 'anonymous'
  const normalizedLedgerFilter = (ledgerFilter || '__all__').trim() || '__all__'
  return `${TX_FILTER_STORAGE_PREFIX}:${normalizedUserId}:${normalizedLedgerFilter}`
}

function parseStoredTxFilter(raw: string | null): TxFilter | null {
  if (!raw) return null
  try {
    const parsed = JSON.parse(raw) as Partial<TxFilter>
    const txType = parsed.txType
    const normalizedTxType: TxFilter['txType'] =
      txType === 'expense' || txType === 'income' || txType === 'transfer' ? txType : ''
    return {
      q: typeof parsed.q === 'string' ? parsed.q : '',
      txType: normalizedTxType,
      review: reviewFilters.find(key => key === parsed.review) || '',
      accountSyncId: typeof parsed.accountSyncId === 'string' ? parsed.accountSyncId : '',
      amountMin: typeof parsed.amountMin === 'string' ? parsed.amountMin : '',
      amountMax: typeof parsed.amountMax === 'string' ? parsed.amountMax : '',
      dateFrom: typeof parsed.dateFrom === 'string' ? parsed.dateFrom : '',
      dateTo: typeof parsed.dateTo === 'string' ? parsed.dateTo : '',
      categorySyncId: typeof parsed.categorySyncId === 'string' ? parsed.categorySyncId : '',
      categoryName: typeof parsed.categoryName === 'string' ? parsed.categoryName : '',
      directOnly: Boolean(parsed.directOnly) && Boolean(parsed.categorySyncId),
      tagSyncId: typeof parsed.tagSyncId === 'string' ? parsed.tagSyncId : '',
      tagName: typeof parsed.tagName === 'string' ? parsed.tagName : '',
    }
  } catch {
    return null
  }
}

function sectionNeedsLedger(section: AppSection): boolean {
  // overview / budgets 必须跟账本绑定:切换账本时 refresh effect 会重新拉数据。
  // 其它(transactions/accounts/categories/tags)是跨账本聚合视图,用户切换
  // 账本时跟顶部 dropdown 不强耦合。
  return ['overview', 'budgets'].includes(section)
}

function isListSection(section: AppSection): boolean {
  return ['transactions', 'accounts', 'categories', 'tags'].includes(section)
}

// wsUrl 已搬到 SyncSocketContext。


function normalizeAttachmentRef(raw: unknown, fallbackOrder: number): AttachmentRef | null {
  if (!raw || typeof raw !== 'object') return null
  const row = raw as Record<string, unknown>
  const fileName = typeof row.fileName === 'string' ? row.fileName.trim() : ''
  if (!fileName) return null
  return {
    fileName,
    originalName: typeof row.originalName === 'string' ? row.originalName : null,
    fileSize: typeof row.fileSize === 'number' ? row.fileSize : null,
    width: typeof row.width === 'number' ? row.width : null,
    height: typeof row.height === 'number' ? row.height : null,
    sortOrder: typeof row.sortOrder === 'number' ? row.sortOrder : fallbackOrder,
    cloudFileId: typeof row.cloudFileId === 'string' ? row.cloudFileId : null,
    cloudSha256: typeof row.cloudSha256 === 'string' ? row.cloudSha256 : null
  }
}

function normalizeAttachmentRefs(raw: unknown): AttachmentRef[] {
  if (!Array.isArray(raw)) return []
  return raw
    .map((item, index) => normalizeAttachmentRef(item, index))
    .filter((item): item is AttachmentRef => Boolean(item))
    .sort((a, b) => (a.sortOrder ?? Number.MAX_SAFE_INTEGER) - (b.sortOrder ?? Number.MAX_SAFE_INTEGER))
    .map((item, index) => ({ ...item, sortOrder: index }))
}

const IMAGE_EXTENSIONS = new Set(['jpg', 'jpeg', 'png', 'webp', 'gif', 'heic'])

function isPreviewableImage(mimeType: string | null, fileName: string | null | undefined): boolean {
  if (mimeType && mimeType.toLowerCase().startsWith('image/')) {
    return true
  }
  const normalizedName = (fileName || '').trim().toLowerCase()
  const extension = normalizedName.includes('.') ? normalizedName.split('.').pop() || '' : ''
  return IMAGE_EXTENSIONS.has(extension)
}

export function TransactionsPage() {
  const _navigate = useNavigateRR()
  // 兼容 legacy 内部代码的 `onNavigate({ kind: 'app', section })` 调用:
  // 转成 react-router 的 push。只在本文件内部用,不外泄。
  const onNavigate = useCallback(
    (next: AppRoute, options?: { replace?: boolean }) => {
      _navigate(routePath(next), { replace: options?.replace })
    },
    [_navigate]
  )
  // route 固定为 transactions(路径已由外层 Route 分派),保留这个字段名
  // 是为了最小化 legacy 函数体内部 route.section 判断的改动。
  const route: Extract<AppRoute, { kind: 'app' }> = useMemo(
    () => ({ kind: 'app', ledgerId: '', section: 'transactions' }),
    []
  )
  const { token } = useAuth()
  const t = useT()
  const { locale } = useLocale()
  // mobile 推过来的主题色偏好:本地没 override 时跟随 server。
  // profileMe 订阅:主题色/收支配色 apply 现在由 AppShell 负责;这里仅保留
  // usePrimaryColor 是因为早期代码里有些 WS 事件路径还需要本地短路应用。
  const { applyServerColor: applyServerPrimaryColor } = usePrimaryColor()

  // AppShell 提供的数据 —— AppPage 不再自己 fetch ledgers / profileMe。
  const {
    profileMe,
    sessionUserId,
    isAdmin: isAdminUser,
    isAdminResolved,
    refreshProfile,
  } = useAuth()
  // 「显示交易时间」偏好(#166):直接读 profile,切换后列表立即跟随。
  const showTransactionTime = useShowTransactionTime()
  const {
    ledgers,
    activeLedgerId,
    setActiveLedgerId,
    refreshLedgers,
  } = useLedgers()

  const txFilterRestoreInProgressRef = useRef(false)
  const txAttachmentPreviewUrlByFileIdRef = useRef<Record<string, string>>({})

  // 原来用 Notice 顶栏显示成功/失败,改成 toast 后不再需要这个 state。
  const [baseChangeId, setBaseChangeId] = useState(0)

  const [txPage, setTxPage] = useState(1)
  const [txPageSize, setTxPageSize] = useState(TX_PAGE_SIZE_DEFAULT)
  // accounts / categories / tags 是全局字典,用于 form 下拉选项,跨页面共享一份。
  const [accounts, setAccounts] = usePageCache<ReadAccount[]>('transactions:accounts', [])
  const [categories, setCategories] = usePageCache<ReadCategory[]>('transactions:categories', [])
  const [tags, setTags] = usePageCache<WorkspaceTag[]>('transactions:tags', [])
  // budgets state 已迁到 BudgetsPage。
  // analyticsData / analyticsIncomeRanks 已迁到 OverviewPage。
  // 首页 Hero 支持 月/年/汇总 三个视角切换：预先一次性把三个 scope 拉回来，
  // 切换视角只在前端改 state，不再发请求。
  // currentMonth / currentYear / allTime 系列 summary + series 已迁到 OverviewPage。
  // 账本级 counts（对齐 mobile `getCountsForLedger`）——首页 Hero "记账笔数 /
  // 记账天数" 的权威来源，跟 analytics scope 没关系。
  // ledgerCounts 已迁到 OverviewPage。
  // 本月支出分类排行（scope=month&metric=expense 的 category_ranks），给
  // HomeMonthCategoryDonut 用。
  // currentMonthCategoryRanks 已迁到 OverviewPage。
  // profileMe / isAdminUser / isAdminResolved 已由 AppShell 通过 AuthContext 注入,
  // 不再在 AppPage 本地维护。profileDisplayName 还留下是因为 display_name 编辑
  // 表单用,后续跟 SettingsProfilePage 一起迁走。
  const [profileDisplayName, setProfileDisplayName] = useState('')
  // adminUsers 全局 state 已消失 —— admin-users / settings-devices 各自 fetch。
  // adminDevices state 已迁到 SettingsDevicesPage。
  // adminOverview / adminHealth state 已迁到 SettingsHealthPage。
  // logsOpen / changelogOpen 已搬到 AppShell。
  const [txDictionaryLoading, setTxDictionaryLoading] = useState(false)
  const [txDictionaryAccounts, setTxDictionaryAccounts] = useState<ReadAccount[]>([])
  const [txDictionaryCategories, setTxDictionaryCategories] = useState<{
    userId?: string
    rows: ReadCategory[]
  }>({ rows: [] })
  const [txDictionaryTags, setTxDictionaryTags] = useState<ReadTag[]>([])
  // 标签详情弹窗：点击标签卡片时打开，内部用 TransactionList 无限滚动加载
  // 该标签关联的交易。
  // tagDetail * state + TAG_DETAIL_PAGE_SIZE 已迁到 TagsPage。
  // 账户详情弹窗：点击账户卡片（资产页）时打开。
  // accountDetail * state 已迁到 AccountsPage。

  const [listUserFilter, setListUserFilter] = useState('__all__')
  // 支持 ?q=xxx 深链预填 —— Overview 点 TopCategory 跳过来时带上分类名。
  // 只取一次初值(search param 同步由 App 内部 setListQuery 自己走),避免
  // 每次 listQuery 改都跟 URL 双向拉扯。
  const [searchParams, setSearchParams] = useSearchParams()
  const initialSearchQ = searchParams.get('q') || ''
  const [listQuery, setListQueryRaw] = useState(() => initialSearchQ)
  const [searchInput, setSearchInput] = useState(() => initialSearchQ)
  const searchComposingRef = useRef(false)
  const searchId = useId()
  useEffect(() => {
    const focusSearch = (event: KeyboardEvent) => {
      if (!pageKey(event, '/')) return
      const input = document.getElementById(searchId) as HTMLInputElement | null
      if (!input) return
      event.preventDefault()
      input.focus()
      input.select()
    }
    window.addEventListener('keydown', focusSearch)
    return () => window.removeEventListener('keydown', focusSearch)
  }, [searchId])
  const setListQuery = useCallback(
    (next: string) => {
      setSearchInput(next)
      setListQueryRaw(next)
    },
    []
  )
  // 输入防抖(220ms):避免每敲一个字符都发后端检索请求,IME 中文合成期间不触发。
  useEffect(() => {
    if (searchComposingRef.current) return
    if (searchInput === listQuery) return
    const timer = window.setTimeout(() => {
      setListQueryRaw(searchInput)
    }, 220)
    return () => window.clearTimeout(timer)
  }, [searchInput, listQuery])
  // URL → state 同步:CmdK / 其它入口 navigate 到 `?q=xxx` 时,如果当前页
  // 已挂载(useState 初值不会重跑),需要在这里把 URL 的 q 写入 listQuery,
  // 否则搜索结果对了但输入框还是空的(用户感知就是"搜索框没填上")。
  // 只在 URL 有非空 q 时同步 — URL 被清掉时不要把输入框也清空(用户可能
  // 正在打字)。
  useEffect(() => {
    const urlQ = searchParams.get('q')
    if (urlQ && urlQ !== listQuery) {
      setSearchInput(urlQ)
      setListQueryRaw(urlQ)
    }
    const category = categoryFilterFromUrl(searchParams)
    if (category) {
      const applyCategory = (filter: TxFilter) =>
        filter.categorySyncId === category.categorySyncId &&
        filter.categoryName === category.categoryName &&
        filter.directOnly === category.directOnly
          ? filter
          : { ...filter, ...category }
      setTxFilterApplied(applyCategory)
      setTxFilterDraft(applyCategory)
      setTxPage(1)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [searchParams])

  // 用户手动输入 -> 清掉 URL 上的 q 参数,避免刷新后又自动回到旧预填值。
  // 只在 URL 里当前有 q 且跟 state 不一致时触发一次删除。
  useEffect(() => {
    if (searchParams.has('q') && searchParams.get('q') !== listQuery) {
      const next = new URLSearchParams(searchParams)
      next.delete('q')
      setSearchParams(next, { replace: true })
    }
  }, [listQuery, searchParams, setSearchParams])
  // 批量选择模式 —— 桌面端独占。entry 按钮 + toolbar 都用 hidden md:flex
  // CSS gating,小屏既不暴露入口也无法切换。Esc 退出 + 当前页 ledger 切换
  // 时自动清空。lastClickIndex 用于 ⇧ + Click 范围选(Gmail 风格)。
  const [selectionMode, setSelectionMode] = useState(false)
  const [selectedRows, setSelectedRows] = useState<Map<string, ReadTransaction>>(new Map())
  const selectedTxIds = useMemo(() => new Set(selectedRows.keys()), [selectedRows])
  const lastClickIndexRef = useRef<number | null>(null)
  const [reimburseOpen, setReimburseOpen] = useState(false)
  const [savedFiltersOpen, setSavedFiltersOpen] = useState(false)
  const [hideAmounts, toggleAmounts] = useAmountVisibility()
  const [failedScope, setFailedScope] = useState<string | null>(null)
  const [batchEditOpen, setBatchEditOpen] = useState(false)
  const [batchDeleteOpen, setBatchDeleteOpen] = useState(false)
  const [batchSaving, setBatchSaving] = useState(false)

  const [adminUserStatusFilter, setAdminUserStatusFilter] = useState<'enabled' | 'disabled' | 'all'>('enabled')
  // devicesWindowDays state 已迁到 SettingsDevicesPage。
  // activeLedgerId / setActiveLedgerId 由 AppShell 提供(useLedgers 已在
  // 顶部解构),含 localStorage 持久化 + 跨账本变更自动 reconcile。

  const [txWriteLedgerId, setTxWriteLedgerId] = useState('')

  const initialTxFilter = () => ({
    ...defaultTxFilter(),
    ...categoryFilterFromUrl(searchParams),
  })
  const [txFilterApplied, setTxFilterApplied] = useState<TxFilter>(initialTxFilter)
  const [txFilterDraft, setTxFilterDraft] = useState<TxFilter>(initialTxFilter)
  const txUserId = isAdminUser && listUserFilter !== '__all__' ? listUserFilter : undefined
  const txReadScope = JSON.stringify([
    sessionUserId,
    activeLedgerId,
    txUserId,
    listQuery,
    txFilterApplied.txType,
    txFilterApplied.review,
    txFilterApplied.accountSyncId,
    txFilterApplied.categorySyncId,
    txFilterApplied.directOnly,
    txFilterApplied.tagSyncId,
    txFilterApplied.amountMin,
    txFilterApplied.amountMax,
    txFilterApplied.dateFrom,
    txFilterApplied.dateTo,
    txPage,
    txPageSize,
    selectionMode,
  ])
  const txRequest = useRef({ scope: txReadScope, sequence: 0 })
  const txAbortRef = useRef<AbortController | null>(null)
  txRequest.current.scope = txReadScope
  const [txResult, setTxResult] = usePageCache<{
    scope: string
    ledgerId: string
    items: ReadTransaction[]
    total: number
  } | null>(`transactions:${activeLedgerId || '__none__'}:result`, null)
  // 同一账本内翻页/搜索期间保留上一帧列表(keepPreviousData),避免输入或翻页时瞬间清空闪烁。
  const txResultMatchesLedger =
    txResult != null && (txResult.ledgerId === undefined || txResult.ledgerId === (activeLedgerId || ''))
  const transactions = txResultMatchesLedger ? txResult.items : []
  const txTotal = txResultMatchesLedger ? txResult.total : 0
  const [txFilterOpen, setTxFilterOpen] = useState(false)
  // filter dialog 内嵌的 category / tag picker。这两个 dialog 跟 filter dialog
  // 同级渲染(filter dialog z-index 之外),避免嵌套 dialog 导致 portal 抖动。
  const [txFilterCategoryPickerOpen, setTxFilterCategoryPickerOpen] = useState(false)
  const [txFilterTagPickerOpen, setTxFilterTagPickerOpen] = useState(false)

  const [txDraft, setTxForm] = useState<TxForm>(txDefaults)
  // tx dialog 显隐 lift 到 page,这样"新建交易"按钮可以跟搜索/筛选放同一
  // 行(panel 自己不再渲染按钮 + dialog state)。编辑流程通过 onEdit 回调
  // 设 form 后 page 这里 setOpen(true)。
  const [txDialogOpen, setTxDialogOpen] = useState(false)
  // CSV 导出 in-flight 标记 — 大账本流式下载 1-3s,期间按钮 disabled + 防重复点击
  const [exportingCsv, setExportingCsv] = useState(false)
  // accountForm state 已迁到 AccountsPage。
  // categoryForm state 已迁到 CategoriesPage。
  // tagForm state 已迁到 TagsPage。
  const [pendingDelete, setPendingDelete] = useState<PendingDelete>(null)

  // adminCreate* 表单状态已迁到 AdminUsersPage。
  // 分类自定义图标的预览 URL 走全局 AttachmentCache(跟 CategoriesPage /
  // BudgetsPage 共享),避免每次进入交易页都重新拉一遍 → 之前的视觉「闪现」
  // 是因为本地 state 每次进页面都从 {} 起步,所有图标都要再跑一次 fetch。
  const { previewMap: categoryIconPreviewByFileId, ensureLoadedMany: ensureIconsLoaded } =
    useAttachmentCache()
  const onPreviewTxAttachment = useAttachmentPreview()

  // Web 不再支持新建账本 —— 账本是 user-global 跨端同步的核心实体,
  // 建账本走 mobile app 更自然(首次 welcome 页就会引导建),避免 web/mobile
  // 双路径对初始化逻辑产生冲突。editLedger 还保留,只改名字和币种不建新账本。
  const [createCurrency] = useState('CNY')
  const [editLedgerName, setEditLedgerName] = useState('')
  const [editCurrency, setEditCurrency] = useState('CNY')

  const selectedLedger = useMemo(
    () => ledgers.find((ledger) => ledger.ledger_id === activeLedgerId) || null,
    [activeLedgerId, ledgers]
  )
  const view = useTransactionView(sessionUserId || 'anonymous', selectedLedger?.ledger_id)
  const txFilterPersistKey = useMemo(
    () => txFilterStorageKey(sessionUserId || 'anonymous', activeLedgerId || '__all__'),
    [sessionUserId, activeLedgerId]
  )
  const txWritableLedgers = useMemo(
    () => ledgers.filter((ledger) => ledger.role !== 'viewer' && canWriteTransactions(ledger.role)),
    [ledgers]
  )
  const ownerLedgers = useMemo(
    () => ledgers.filter((ledger) => canManageLedger(ledger.role)),
    [ledgers]
  )
  const canWriteTx = txWritableLedgers.length > 0
  const canManageAnyLedgerMeta = ownerLedgers.length > 0
  const canManageSelectedLedger = canManageLedger(selectedLedger?.role)
  const ledgerOptions = useMemo(
    () => ledgers.map((ledger) => ({ ledger_id: ledger.ledger_id, ledger_name: ledger.ledger_name })),
    [ledgers]
  )
  const txWriteLedgerOptions = useMemo(
    () => txWritableLedgers.map((ledger) => ({ ledger_id: ledger.ledger_id, ledger_name: ledger.ledger_name })),
    [txWritableLedgers]
  )
  const newTxLedgerId = activeLedgerId && txWriteLedgerOptions.some(option => option.ledger_id === activeLedgerId)
    ? activeLedgerId : txWriteLedgerOptions[0]?.ledger_id || ''
  // 交易可选账户：与"当前写入账本"币种一致。统一账户体系下全部 14 种账户类型
  // 均可参与收支与转账，不再屏蔽原估值类账户。
  const txWriteLedgerCurrency = useMemo(() => {
    const hit = ledgers.find((ledger) => ledger.ledger_id === (txWriteLedgerId || activeLedgerId))
    return (hit?.currency || 'CNY').trim().toUpperCase()
  }, [ledgers, txWriteLedgerId, activeLedgerId])
  // v30 多币种:币种选择弹窗展示各币种对账本主币种的汇率(弹窗开时拉,5min 缓存)。
  const [txCurrencyRates, setTxCurrencyRates] = useState<Record<string, number>>({})
  useEffect(() => {
    if (!token || !txDialogOpen) return
    let cancelled = false
    loadRatesToBase(token, txWriteLedgerCurrency)
      .then((m) => {
        if (!cancelled) setTxCurrencyRates(m)
      })
      .catch(() => {})
    return () => {
      cancelled = true
    }
  }, [token, txDialogOpen, txWriteLedgerCurrency])
  // §7 共享账本:当前编辑/查看的账本若是共享账本(Editor 视角),走独立
  // SharedLedgerResources state(Owner 的 user-global 资源镜像),否则走
  // 用户自己的 user-global 字典。逻辑对齐 mobile picker filter。
  const txContextLedgerId = txDialogOpen ? txWriteLedgerId || activeLedgerId : activeLedgerId
  const txContextLedger = useMemo(
    () => ledgers.find((l) => l.ledger_id === txContextLedgerId) || null,
    [ledgers, txContextLedgerId],
  )
  const txIsSharedEditor = isSharedEditorLedger(txContextLedger)
  const { bundle: sharedBundle, isLoading: sharedResourcesLoading } = useSharedLedgerResources(
    txIsSharedEditor ? txContextLedgerId : null,
  )
  const sharedAsRead = useMemo(
    () => bundleToReadResources(sharedBundle),
    [sharedBundle],
  )
  // 编辑他人交易后新建，或切到共享账本时，不能沿用上一个用户的分类。
  const txDictionaryUserId = isAdminUser
    ? (txDraft.editingId && txDraft.editingOwnerUserId.trim()) || txUserId || sessionUserId || undefined
    : undefined
  // 分类和账户由同一次请求更新。切换用户时不能复用旧字典。
  const dictionaryReady = txDictionaryCategories.userId === txDictionaryUserId
  const txAllCategories = txIsSharedEditor
    ? sharedAsRead.categories
    : dictionaryReady ? txDictionaryCategories.rows : []
  const txWriteCategories = useMemo(
    () => recordingCategories(txAllCategories, txContextLedger?.category_preferences),
    [txAllCategories, txContextLedger?.category_preferences],
  )
  const txPreferenceUser = !txDictionaryUserId || txDictionaryUserId === sessionUserId ? sessionUserId : null
  const categorizedDraft = useMemo(
    () => txDialogOpen ? recordingDraft(txPreferenceUser, txWriteLedgerId, txDraft, txWriteCategories) : txDraft,
    [txDialogOpen, txPreferenceUser, txWriteLedgerId, txDraft, txWriteCategories],
  )

  const txFormCurrency = (categorizedDraft.currency || txWriteLedgerCurrency).toUpperCase()
  const txWriteAccounts = useTransactionAccounts({
    accounts: txIsSharedEditor ? sharedAsRead.accounts : dictionaryReady ? txDictionaryAccounts : [],
    form: categorizedDraft,
    currency: txFormCurrency,
    isSharedEditor: txIsSharedEditor,
    dictionaryUserId: txDictionaryUserId,
  })
  const { form: txForm, remember: rememberCategoryAccount } = useCategoryAccount(
    categorizedDraft, txWriteAccounts, txWriteLedgerId, txFormCurrency,
    txDialogOpen && !!txPreferenceUser,
  )
  const txWriteTags =
    txIsSharedEditor && sharedBundle ? sharedAsRead.tags : txDictionaryTags
  const txFilterAccountOptions = useMemo(() => {
    const source = txIsSharedEditor && sharedBundle ? sharedAsRead.accounts : accounts
    return [...new Map(source.filter(row => row.id && row.name).map(row => [row.id, row])).values()]
      .sort((a, b) => a.name.localeCompare(b.name))
  }, [txIsSharedEditor, sharedBundle, sharedAsRead.accounts, accounts])
  // visibleNavGroups 已搬到 AppHeader。
  // headerCoreItems / headerMoreGroups / avatarMenuItems / moreMenuActive
  // 已搬到 AppHeader。visibleNavGroups 目前还没人用到,保留 —— 后续如有
  // 非 header 场景再决定是否删。

  // 统一 UI 提示通过右上角 toast 呈现，替换原来的顶部 Alert 横幅。
  // 保留函数名以避免修改几十处调用点。
  const toast = useToast()
  const setErrorNotice = (message: string) => {
    toast.error(message, t('notice.failed'))
  }
  const setSuccessNotice = (message: string) => {
    toast.success(message, t('notice.success'))
  }

  const handleTopLevelLoadError = (err: unknown) => {
    setErrorNotice(renderError(err))
  }

  const syncRouteWithLedgers = (rows: ReadLedger[]) => {
    if (rows.length === 0) {
      if (sectionNeedsLedger(route.section)) {
        onNavigate({ kind: 'app', ledgerId: '', section: 'transactions' }, { replace: true })
      }
      setActiveLedgerId('')
      setTxWriteLedgerId('')
      return ''
    }

    if (activeLedgerId && rows.some((row) => row.ledger_id === activeLedgerId)) {
      return activeLedgerId
    }

    const firstId = rows[0].ledger_id
    const firstTxWritableId = rows.find((row) => canWriteTransactions(row.role))?.ledger_id || ''
    setActiveLedgerId(firstId)
    setTxWriteLedgerId((prev) => prev || firstTxWritableId)
    return firstId
  }

  // loadLedgers / loadProfile / applyIncomeColorScheme 已移到 AppShell。
  // 这里保留两个 thin adapter,让 AppPage 原有调用点(WS profile push /
  // profileMe patch 成功 / onRefresh)不用大面积改。
  const loadLedgers = async (): Promise<string> => {
    await refreshLedgers()
    // 兼容旧调用者:返回当前 active ledger id(AppShell 已帮忙 reconcile)。
    return activeLedgerId || ''
  }
  const loadProfile = async (): Promise<void> => {
    await refreshProfile()
  }

  const loadLedgerBase = async (ledgerId: string) => {
    if (!ledgerId) {
      setBaseChangeId(0)
      return 0
    }
    const detail = await fetchReadLedgerDetail(token, ledgerId)
    setBaseChangeId(detail.source_change_id)
    return detail.source_change_id
  }

  const refreshSectionData = async (ledgerId: string, section: AppSection) => {
    if (sectionNeedsLedger(section) && !ledgerId) {
      return
    }

    // Overview / 首页：交易按当前账本筛，账户 / 标签是用户级（所有账本共享同
    // 一套），不跟账本 scope 绑定。
    // overview 的 fetch 已由 OverviewPage 自持。

    if (section === 'transactions') {
      // 交易是账本内的,按 ledger 过滤;账户/分类/标签都是 **用户全局**
      // (Flutter schema:Categories/Accounts/Tags 表都没 ledger_id 字段,一套
      // 跨所有账本共享)—— 拉字典不要按 ledger 过滤,避免多账本下漏数据。
      // An earlier navigation or refresh callback can resume after the active filters change.
      if (txRequest.current.scope !== txReadScope) return
      const sequence = ++txRequest.current.sequence
      txAbortRef.current?.abort()
      const controller = new AbortController()
      txAbortRef.current = controller
      let txPageResult
      try {
        txPageResult = await fetchWorkspaceTransactions(token, {
          ledgerId: ledgerId || undefined,
          ...transactionQuery(txFilterApplied, listQuery, txUserId),
          // Batch actions must select real IDs, never a group representative.
          groupReimbursements: !selectionMode,
          limit: txPageSize,
          offset: (txPage - 1) * txPageSize,
          signal: controller.signal
        })
      } catch (err) {
        if (controller.signal.aborted || (err instanceof DOMException && err.name === 'AbortError')) {
          return
        }
        throw err
      }
      if (txRequest.current.scope !== txReadScope || txRequest.current.sequence !== sequence) return
      setTxResult({
        scope: txReadScope,
        ledgerId: ledgerId || '',
        items: txPageResult.items,
        total: txPageResult.total
      })
      if (txPageResult.total > 0 && txPage > 1 && txPageResult.items.length === 0) {
        const lastPage = Math.max(1, Math.ceil(txPageResult.total / txPageSize))
        if (lastPage !== txPage) {
          setTxPage(lastPage)
          return
        }
      }
      return
    }

    // section === 'admin-users' 已由 AdminUsersPage 自持 fetch,不在 shared
    // refreshSectionData 里处理。

    // accounts / categories / tags 是用户全局的(Flutter schema 里表都没
    // ledger_id),跨账本共享一套。拉列表不要按 ledger 过滤,否则切账本会
    // 看到"分类没了"的假象。
    const userGlobalUserId = isAdminUser && listUserFilter !== '__all__' ? listUserFilter : undefined

    if (section === 'accounts') {
      setAccounts(
        await fetchWorkspaceAccounts(token, {
          userId: userGlobalUserId,
          q: listQuery || undefined,
          limit: 500
        })
      )
      return
    }

    if (section === 'categories') {
      setCategories(
        await fetchWorkspaceCategories(token, {
          userId: userGlobalUserId,
          q: listQuery || undefined,
          limit: 500
        })
      )
      return
    }

    if (section === 'tags') {
      setTags(
        await fetchWorkspaceTags(token, {
          userId: userGlobalUserId,
          q: listQuery || undefined,
          limit: 500
        })
      )
      return
    }

    // budgets 的 fetch 已由 BudgetsPage 自持。

    // settings-devices 的 fetch 已由 SettingsDevicesPage 自持。

    // settings-health 的 fetch 已由 SettingsHealthPage 自持。

    if (section === 'settings-profile') {
      await loadProfile()
      return
    }

  }

  const refreshCurrent = async (preferredSection?: AppSection) => {
    const firstLedgerId = await loadLedgers()
    const section = preferredSection || route.section
    const effectiveLedgerId = activeLedgerId || firstLedgerId
    if (sectionNeedsLedger(section) && effectiveLedgerId) {
      await loadLedgerBase(effectiveLedgerId)
    } else if (!sectionNeedsLedger(section)) {
      setBaseChangeId(0)
    }
    await refreshSectionData(effectiveLedgerId, section)
  }

  // WS / polling 事件触发时用这个：不止刷当前 section，也把 tags/categories/accounts
  // 都重新拉一遍。否则用户停留在"交易"页看不到新建的标签，切过去时仍是旧缓存。
  // 交易数据在 section='transactions' 分支里已经并行 fetch 了四类；这里补齐非交易
  // 活动页时其他三类的兜底。
  const refreshAllSections = async () => {
    const firstLedgerId = await loadLedgers()
    const section = route.section
    const effectiveLedgerId = activeLedgerId || firstLedgerId
    if (sectionNeedsLedger(section) && effectiveLedgerId) {
      await loadLedgerBase(effectiveLedgerId)
    }
    await Promise.all([
      refreshSectionData(effectiveLedgerId, section),
      section === 'tags' ? Promise.resolve() : refreshSectionData(effectiveLedgerId, 'tags'),
      section === 'categories' ? Promise.resolve() : refreshSectionData(effectiveLedgerId, 'categories'),
      section === 'accounts' ? Promise.resolve() : refreshSectionData(effectiveLedgerId, 'accounts'),
    ])
  }

  // 首次挂载不再单独调用 refreshCurrent()，避免与下方 filter/page effect 重复拉取交易。
  useEffect(() => {
    return () => {
      txAbortRef.current?.abort()
    }
  }, [])


  // profileMe 初次拉取已由 AppShell 负责,这里只在 isAdmin 解析完后
  // 同步 profileDisplayName(待 SettingsProfilePage 迁走后可连 displayName
  // 一起删掉)。
  useEffect(() => {
    setProfileDisplayName(profileMe?.display_name || '')
  }, [profileMe])

  // admin 用户列表 fetch 已分发到 AdminUsersPage / SettingsDevicesPage 各自的 effect。

  // 非 admin 误入 /app/admin/* 的兜底跳转已由 AppShell 处理,这里保留一份
  // 兼容老 onNavigate 路径的兜底(section 驱动,跟 shell 的路径驱动不重复)。
  useEffect(() => {
    if (!isAdminResolved) return
    if (route.section === 'admin-users' && !isAdminUser) {
      onNavigate({ kind: 'app', ledgerId: '', section: 'transactions' }, { replace: true })
    }
  }, [isAdminResolved, isAdminUser, onNavigate, route.section])

  useEffect(() => {
    if (!selectedLedger) {
      setEditLedgerName('')
      setEditCurrency('CNY')
      return
    }
    setEditLedgerName(selectedLedger.ledger_name)
    setEditCurrency(selectedLedger.currency)
  }, [selectedLedger])

  // WS / polling / drain 全部搬到 AppShell 的 SyncSocketProvider。本页只订阅
  // 数据类事件触发自己的 refresh。profile_change 由 AppShell 自己 refreshProfile,
  // 此处不用订。
  const refreshAllSectionsRef = useRef(refreshAllSections)
  refreshAllSectionsRef.current = refreshAllSections
  useSyncRefresh(() => {
    // 写入后的显式刷新会单独提示失败。并行的同步通知保留已有列表，等待下次刷新。
    void refreshAllSectionsRef.current().catch(() => undefined)
  })

  useEffect(() => {
    if (route.section !== 'transactions') return
    if (typeof window === 'undefined') return
    txFilterRestoreInProgressRef.current = true
    const stored = parseStoredTxFilter(window.localStorage.getItem(txFilterPersistKey))
    const nextFilter = stored ?? defaultTxFilter()
    // URL `?q=xxx` / `?category_sync_id=...&direct_only=true` 优先 —— 从 CmdK /
    // Overview / CategoryDetail 跳过来时 URL 参数必须生效,不能被 localStorage 盖掉。
    const urlQ = searchParams.get('q')
    const effectiveQ = urlQ && urlQ.trim().length > 0 ? urlQ : nextFilter.q
    const mergedFilter: TxFilter = {
      ...nextFilter,
      ...categoryFilterFromUrl(searchParams),
      q: effectiveQ,
    }
    setListQuery(effectiveQ)
    setTxFilterApplied(mergedFilter)
    setTxFilterDraft(mergedFilter)
    setTxPage(1)
    queueMicrotask(() => {
      txFilterRestoreInProgressRef.current = false
    })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [route.section, txFilterPersistKey])

  useEffect(() => {
    if (route.section !== 'transactions') return
    if (typeof window === 'undefined') return
    if (txFilterRestoreInProgressRef.current) return
    const payload: TxFilter = {
      ...txFilterApplied,
      q: listQuery,
    }
    window.localStorage.setItem(txFilterPersistKey, JSON.stringify(payload))
  }, [route.section, txFilterPersistKey, listQuery, txFilterApplied])

  // PWA shortcut / share target / file handler 触发的 URL action 消费:
  //   action=quick-add  → 自动弹「新建交易」对话框,且若 pwa-intake 单例里
  //                       有 share target 投递的文本(标题/正文/URL),按
  //                       「标题 - 正文 url」拼成 note 预填(≤60 字符截断)
  //   range=today       → 把日期筛选预设为今天(「今日账单」shortcut)
  // 消费后一次性 strip URL 参数,避免刷新或下次 effect 重触发。canWriteTx
  // 还没就绪(ledger 还在加载)时 quick-add 留着不消费,deps 变化时再次跑
  // 直到 ledger 加载完 —— 这样用户不会因为时序差就丢掉 shortcut intent。
  const lastQuickAdd = useRef<URLSearchParams | null>(null)
  useEffect(() => {
    if (route.section !== 'transactions') return
    const action = searchParams.get('action')
    const range = searchParams.get('range')
    if (!action && !range) return

    const consumed: string[] = []

    if (action === 'quick-add' && canWriteTx && lastQuickAdd.current !== searchParams) {
      // StrictMode 重放 effect 时不能用空表单覆盖刚消费的分享备注。
      lastQuickAdd.current = searchParams
      // 优先消费 share target 投递的文本,拼成 note 预填(≤60 chr 截断,
      // 避免长 URL 撑爆 textarea)
      const shareText = consumePendingShareText()
      const note = shareText ? [shareText.title, shareText.text, shareText.url]
        .map((s) => (s || '').trim()).filter(Boolean).join(' ').slice(0, 60) : ''
      setTxWriteLedgerId(newTxLedgerId)
      setTxForm({ ...txDefaults(), note })
      setTxDialogOpen(true)
      consumed.push('action')
    }

    if (range === 'today') {
      const now = new Date()
      const todayStr = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`
      setTxFilterApplied((prev) => ({ ...prev, dateFrom: todayStr, dateTo: todayStr }))
      setTxFilterDraft((prev) => ({ ...prev, dateFrom: todayStr, dateTo: todayStr }))
      consumed.push('range')
    }

    if (consumed.length === 0) return

    const next = new URLSearchParams(searchParams)
    consumed.forEach((k) => next.delete(k))
    next.delete('source')
    setSearchParams(next, { replace: true })
  }, [route.section, searchParams, canWriteTx, newTxLedgerId, setSearchParams])

  // 列表类 section / admin / 设备 / 健康 页的数据加载。合并了"filter 变化
  // 刷新" + "切账本刷新" 两条触发路径 —— 原来分两个 useEffect 都调同一个
  // refreshSectionData,StrictMode 双击下刷新分类页会看到 5 次重复请求。
  // 现在单 effect + loadLedgerBase 串行,deps 汇到一起,一次 render 只发一轮。
  useEffect(() => {
    const section = route.section
    if (
      !isListSection(section) &&
      section !== 'admin-users' &&
      section !== 'settings-devices' &&
      section !== 'settings-health'
    ) {
      return
    }
    // 需要 ledger 的 section(用户还没选/没拉到 ledger 列表时静默等待)
    if (sectionNeedsLedger(section) && !activeLedgerId) return

    let cancelled = false
    const run = async () => {
      try {
        // 切账本 / 进页面时要更新 base_change_id 给写操作用。section 不需要
        // ledger 时(admin-users 等)不调,避免无意义请求。
        if (sectionNeedsLedger(section) && activeLedgerId) {
          await loadLedgerBase(activeLedgerId)
        }
        if (cancelled) return
        setFailedScope(null)
        await refreshSectionData(activeLedgerId || '', section)
      } catch (err) {
        if (!cancelled) {
          setFailedScope(txReadScope)
          setErrorNotice(renderError(err))
        }
      }
    }
    void run()
    return () => {
      cancelled = true
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    listUserFilter,
    listQuery,
    txFilterApplied,
    route.section,
    isAdminUser,
    activeLedgerId,
    txPage,
    txPageSize,
    selectionMode
  ])

  useEffect(() => {
    if (route.section !== 'transactions') return
    if (txPage !== 1) {
      setTxPage(1)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeLedgerId, listUserFilter, listQuery, txFilterApplied.txType, txFilterApplied.accountSyncId, route.section])

  useEffect(() => {
    if (route.section !== 'transactions' || !isAdminResolved) return
    let cancelled = false
    const run = async () => {
      try {
        await loadTxDictionaries(() => cancelled)
      } catch (err) {
        if (!cancelled) {
          setErrorNotice(renderError(err))
        }
      }
    }
    void run()
    return () => {
      cancelled = true
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [route.section, isAdminResolved, isAdminUser, listUserFilter, txForm.editingId, txForm.editingOwnerUserId, sessionUserId])

  useEffect(() => {
    const allowedIds = new Set(txWriteLedgerOptions.map((ledger) => ledger.ledger_id))
    if (txWriteLedgerId && allowedIds.has(txWriteLedgerId)) return
    setTxWriteLedgerId(newTxLedgerId)
  }, [txWriteLedgerId, txWriteLedgerOptions, newTxLedgerId])

  const resolveWorkspaceTargetUserId = (editingOwnerUserId?: string): string | undefined => {
    if (isAdminUser) {
      if (editingOwnerUserId && editingOwnerUserId.trim()) return editingOwnerUserId.trim()
      if (listUserFilter !== '__all__') return listUserFilter
    }
    return sessionUserId || undefined
  }

  const loadTxDictionaries = async (cancelled: () => boolean) => {
    const targetUserId = txDictionaryUserId
    // 账户 / 分类 / 标签在本产品里是"用户级"的 —— 一个用户的所有账本共享一套，
    // 所以这里拉全量，不按 ledger 过滤。具体哪些账户能在某个账本做交易的校验
    // 交给下面 useMemo（同币种 + 非估值账户）。
    setTxDictionaryLoading(true)
    try {
      const [accountRows, categoryRows, tagRows] = await Promise.all([
        fetchWorkspaceAccounts(token, {
          userId: targetUserId,
          limit: 2000
        }),
        fetchWorkspaceCategories(token, {
          userId: targetUserId,
          limit: 5000
        }),
        fetchWorkspaceTags(token, {
          userId: targetUserId,
          limit: 2000
        })
      ])
      if (cancelled()) return
      setTxDictionaryAccounts(accountRows)
      setTxDictionaryCategories({ userId: targetUserId, rows: categoryRows })
      setTxDictionaryTags(tagRows)
      // 与筛选器共用同一份字典，避免每次检索/翻页重复拉 accounts/categories/tags。
      setAccounts(accountRows)
      setCategories(categoryRows)
      setTags(tagRows)
    } finally {
      if (!cancelled()) setTxDictionaryLoading(false)
    }
  }

  const renderError = (err: unknown): string => localizeError(err, t)

  const fetchBaseChangeId = async (ledgerId: string): Promise<number> => {
    const detail = await fetchReadLedgerDetail(token, ledgerId)
    return detail.source_change_id
  }

  /**
   * Run a write that takes a base_change_id, auto-retrying on 409 WRITE_CONFLICT.
   * 409 almost always just means "mobile pushed a change between our base fetch
   * and our write"; the user's intent is still valid against the new head, so
   * we refetch and resubmit. Try up to 4 times (original + 3 retries) with a
   * tiny random back-off so we don't lock-step with a streaming mobile pusher.
   */
  const retryOnConflict = async <T,>(
    ledgerId: string,
    submit: (baseChangeId: number) => Promise<T>
  ): Promise<T> => {
    const maxAttempts = 4
    let lastErr: unknown
    for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
      const base = await fetchBaseChangeId(ledgerId)
      try {
        return await submit(base)
      } catch (err) {
        if (!(err instanceof ApiError) || err.code !== 'WRITE_CONFLICT') throw err
        lastErr = err
        if (attempt < maxAttempts - 1) {
          await new Promise((r) => setTimeout(r, 50 + Math.random() * 100))
        }
      }
    }
    throw lastErr
  }

  const handleWriteFailure = async (
    err: unknown,
    refreshTo: AppSection,
    ledgerId?: string
  ): Promise<boolean> => {
    if (!(err instanceof ApiError) || (err.code !== 'WRITE_CONFLICT' && err.code !== 'REVISION_CONFLICT')) return false
    if (!ledgerId) return false
    await loadLedgerBase(ledgerId)
    await refreshSectionData(ledgerId, refreshTo)
    setErrorNotice(localizeError(err, t))
    return true
  }

  const onRefresh = async () => {
    try {
      await Promise.all([refreshCurrent(), loadProfile()])
    } catch (err) {
      setErrorNotice(renderError(err))
    }
  }

  // loadTagDetailPage 已迁到 TagsPage。

  // loadAccountDetailPage 已迁到 AccountsPage。

  const onSaveProfileDisplayName = async () => {
    const nextName = profileDisplayName.trim()
    if (!nextName) {
      setErrorNotice(t('profile.error.displayNameRequired'))
      return
    }
    try {
      await patchProfileMe(token, { display_name: nextName })
      await refreshProfile()
      setSuccessNotice(t('notice.profileUpdated'))
      await refreshSectionData(activeLedgerId || '', route.section)
    } catch (err) {
      setErrorNotice(renderError(err))
    }
  }

  const activeTxQuery = listQuery
  // 任何 filter 字段非空 = 1 个激活点。按钮上小圆点徽章靠它显隐;计数本身
  // 不展示具体数字(够用即可,具体是哪几个看 dialog 里勾选状态)。
  const txFilterActiveCount =
    Number(Boolean(activeTxQuery)) +
    Number(Boolean(txFilterApplied.review)) +
    Number(Boolean(txFilterApplied.txType)) +
    Number(Boolean(txFilterApplied.accountSyncId)) +
    Number(Boolean(txFilterApplied.amountMin)) +
    Number(Boolean(txFilterApplied.amountMax)) +
    Number(Boolean(txFilterApplied.dateFrom)) +
    Number(Boolean(txFilterApplied.dateTo)) +
    Number(Boolean(txFilterApplied.categorySyncId)) +
    Number(Boolean(txFilterApplied.tagSyncId))

  const filterAmounts = useDialogAmounts(hideAmounts, txFilterOpen)
  const onOpenTxFilter = () => {
    // draft 必须 mirror 全部 applied 字段(原版只搬 q/txType/accountSyncId,
    // 现在加了 amount/date/category/tag,漏一个就会被默认空值覆盖,等于关闭
    // 弹窗就把已应用过滤丢了)。
    setTxFilterDraft({
      ...txFilterApplied,
      q: listQuery,
    })
    setTxFilterOpen(true)
  }

  const clearCategoryUrlParams = useCallback(() => {
    if (
      !searchParams.has('category_sync_id') &&
      !searchParams.has('category_name') &&
      !searchParams.has('direct_only')
    ) {
      return
    }
    const next = new URLSearchParams(searchParams)
    next.delete('category_sync_id')
    next.delete('category_name')
    next.delete('direct_only')
    setSearchParams(next, { replace: true })
  }, [searchParams, setSearchParams])

  const onApplyTxFilter = () => {
    const next: TxFilter = {
      ...txFilterDraft,
      directOnly: Boolean(txFilterDraft.categorySyncId) && Boolean(txFilterDraft.directOnly),
    }
    // 整体替换 applied(不再 spread prev),保证 draft 里清掉的字段也真的清掉。
    setTxFilterApplied(next)
    setListQuery(next.q)
    setTxPage(1)
    setTxFilterOpen(false)
    clearCategoryUrlParams()
  }

  const onResetTxFilter = () => {
    const next = defaultTxFilter()
    setTxFilterDraft(next)
    setTxFilterApplied(next)
    setListQuery('')
    setTxPage(1)
    setTxFilterOpen(false)
    clearCategoryUrlParams()
  }

  const resolveTxAttachmentPreviewUrl = useCallback(
    async (attachment: AttachmentRef): Promise<string | null> => {
      const fileId = attachment.cloudFileId?.trim()
      if (!fileId) return null
      const cached = txAttachmentPreviewUrlByFileIdRef.current[fileId]
      if (cached) return cached

      try {
        const response = await downloadAttachment(token, fileId)
        const fileName =
          response.fileName ||
          attachment.originalName ||
          attachment.fileName ||
          `attachment-${fileId}`
        if (!isPreviewableImage(response.mimeType, fileName)) return null

        const blobUrl = URL.createObjectURL(response.blob)
        const latest = txAttachmentPreviewUrlByFileIdRef.current[fileId]
        if (latest) {
          URL.revokeObjectURL(blobUrl)
          return latest
        }
        txAttachmentPreviewUrlByFileIdRef.current[fileId] = blobUrl
        return blobUrl
      } catch {
        return null
      }
    },
    [token]
  )

  // ensureCategoryIconPreview 已合并到全局 AttachmentCache.ensureLoadedMany 里,
  // 不再每个页面手动维护 inflight 去重。下面这个 noop 只是为了向下兼容
  // 保留旧调用点签名(其中一个 attachment 预览 fallback 还会调到)。
  const ensureCategoryIconPreview = async (fileId: string) => {
    const normalized = fileId.trim()
    if (!normalized) return
    ensureIconsLoaded([normalized])
  }

  const onUpdateLedgerMeta = async () => {
    if (!activeLedgerId) return
    try {
      const response = await retryOnConflict(activeLedgerId, (base) =>
        updateLedgerMeta(token, activeLedgerId, base, {
          ledger_name: editLedgerName,
          currency: editCurrency
        })
      )
      setBaseChangeId(response.new_change_id)
      await refreshCurrent('overview')
      setSuccessNotice(t('notice.ledgerUpdated'))
    } catch (err) {
      if (await handleWriteFailure(err, 'overview', activeLedgerId)) return
      setErrorNotice(renderError(err))
    }
  }

  const afterTransactionWrite = (ledgerId: string, result: WriteCommitMeta, message: string) => {
    if (result.pending) toast.info(t('localSync.saved'))
    else {
      if (activeLedgerId === ledgerId) setBaseChangeId(result.new_change_id)
      setSuccessNotice(message)
    }
    // 列表刷新失败不影响已保存的修改，不能让用户再次提交同一笔。
    void refreshSectionData(activeLedgerId || ledgerId, 'transactions').catch(() => {
      toast.warning(t('transactions.notice.savedRefreshFailed'))
    })
  }

  const onSaveTransaction = async (attachments = txForm.attachments): Promise<boolean> => {
    const ledgerId = txWriteLedgerId.trim()
    if (!ledgerId || (txForm.editingLedgerId && txForm.editingLedgerId !== ledgerId)) {
      setErrorNotice(t('transactions.error.ledgerRequired'))
      return false
    }
    const adjustment = transactionAmounts(txForm, txWriteAccounts)
    if (!adjustment) {
      setErrorNotice(t('transactions.error.amountInvalid'))
      return false
    }
    // 非转账交易必须选分类(transfer 自动归虚拟"转账"分类,server 处理)。
    // mobile 端 transaction_editor_page 也强制必选,跨端一致避免 ungrouped tx
    // 污染分类统计。
    if (txForm.tx_type !== 'transfer' && !txForm.financial_details?.settlement_kind && !txForm.category_name.trim()) {
      setErrorNotice(t('transactions.error.categoryRequired'))
      return false
    }
    if (txForm.financial_details?.settlement_kind && !txForm.account_name.trim()) {
      setErrorNotice(t('recording.receivingAccountRequired'))
      return false
    }
    if (txForm.tx_type === 'transfer') {
      // 转账必须两边都选且不同 —— 否则语义无法表达。
      if (!txForm.from_account_name.trim() || !txForm.to_account_name.trim()) {
        setErrorNotice(t('transactions.error.transferAccountsRequired'))
        return false
      }
      if (txForm.from_account_name.trim() === txForm.to_account_name.trim()) {
        setErrorNotice(t('transactions.error.transferAccountsDifferent'))
        return false
      }
    }
    // 非转账交易允许不选账户（mobile 端 accountId 本来就是 nullable），之前 web
    // 强制校验导致 mobile 导入的无账户交易在 web 上无法编辑。

    try {
      const isTransfer = txForm.tx_type === 'transfer'
      // v30 多币种:共享 helper(手动 override > 自动源;编辑模式币种未变
      // 返回 null 不发字段 —— 金额变化由 server L14 按隐含汇率联动,避免
      // 「只改备注被今日汇率重算」的快照漂移;改回本位币显式发 base+amount)。
      // 两个转账账户按同一币种筛选。不得用 1:1 替代缺失的汇率。
      let currencyFields: { currency_code?: string; native_amount?: number } = {}
      const submitAmount = adjustment.amount
      try {
        const resolved = await resolveCurrencyFields({
          token,
          ledgerBase: txWriteLedgerCurrency,
          currency: txFormCurrency,
          amount: submitAmount,
          originalCurrency: txForm.editingId ? txForm.original_currency : undefined
        })
        if (resolved) currencyFields = resolved
      } catch {
        setErrorNotice(t('transactions.error.rateMissing'))
        return false
      }

      const payload = {
        tx_type: txForm.tx_type,
        amount: submitAmount,
        financial_details: adjustment.details,
        happened_at: txForm.happened_at || new Date().toISOString(),
        note: txForm.note || null,
        ...transactionLinks(txForm, txWriteAccounts, txAllCategories, txWriteTags),
        attachments,
        // §三 标记按 type 条件落库:转账两者都 false;收入只允许 stats;支出两者都允许。
        exclude_from_stats: isTransfer ? false : txForm.exclude_from_stats,
        exclude_from_budget: txForm.tx_type === 'expense' ? txForm.exclude_from_budget : false,
        ...currencyFields
      }
      const res = await retryOnConflict(ledgerId, (base) =>
        txForm.editingId
          ? updateTransaction(token, ledgerId, txForm.editingId, base, {
              ...payload, expected_revision: txForm.editingRevision,
            })
          : createTransaction(token, ledgerId, base, payload)
      )
      rememberTxCategory(txPreferenceUser, ledgerId, txForm, payload.category_id)
      rememberCategoryAccount(payload.account_id)
      afterTransactionWrite(ledgerId, res, t(txForm.editingId ? 'notice.txUpdated' : 'notice.txCreated'))
    } catch (err) {
      if (await handleWriteFailure(err, 'transactions', ledgerId).catch(() => false)) return false
      setErrorNotice(renderError(err))
      return false
    }

    return true
  }

  const onDeleteTransaction = async (txId: string, ledgerId: string, revision?: number) => {
    if (!ledgerId) return
    const res = await retryOnConflict(ledgerId, (base) =>
      deleteTransaction(token, ledgerId, txId, base, revision)
    )
    afterTransactionWrite(ledgerId, res, t('notice.txDeleted'))
  }

  // onSaveAccount 已迁到 AccountsPage。onDeleteAccount 走下面的 pendingDelete 链路。

  // onSaveCategory 已迁到 CategoriesPage。

  // onDeleteCategory 已迁到 CategoriesPage(走自己的 ConfirmDialog)。

  // onSaveTag / onDeleteTag 已迁到 TagsPage。

  // admin-users 的所有 CRUD handler 已迁到 AdminUsersPage。

  const onDeleteLedger = async (ledgerId: string) => {
    await deleteLedger(token, ledgerId)
    void refreshLedgers(ledgerId).catch(handleTopLevelLoadError)
    setSuccessNotice(t('notice.ledgerDeleted'))
  }

  const onConfirmDelete = async () => {
    if (!pendingDelete) return
    try {
      if (pendingDelete.kind === 'tx') await onDeleteTransaction(pendingDelete.id, pendingDelete.ledgerId, pendingDelete.revision)
      // pendingDelete.kind === 'account' 分支已删 —— AccountsPage 不走 pendingDelete;
      //   web AccountsPanel 根本不暴露 onDelete,按产品约定只能在 mobile 删账户。
      // category 删除已走 CategoriesPage 自带 ConfirmDialog,不再进 AppPage pendingDelete。
      // tag 删除走 TagsPage 自带 ConfirmDialog,不进 AppPage pendingDelete。
      if (pendingDelete.kind === 'ledger') await onDeleteLedger(pendingDelete.ledgerId)
    } catch (err) {
      if (
        pendingDelete.kind === 'tx' &&
        (await handleWriteFailure(err, route.section, pendingDelete.ledgerId))
      ) {
        return
      }
      setErrorNotice(renderError(err))
    } finally {
      setPendingDelete(null)
    }
  }

  useEffect(() => {
    // 把当前 categories 里所有 cloud icon fileId 一次性扔给全局 cache 预热。
    // ensureLoadedMany 内部去重 + dedupe inflight,重复调用零开销。
    // 这样切换 section 时图标不会"闪一下" — 切回来时 previewMap 还在。
    const sectionsNeedingIcons: Array<typeof route.section> = [
      'categories',
      'transactions',
      'budgets',
      'overview'
    ]
    if (!sectionsNeedingIcons.includes(route.section)) return
    const ids = categories
      .map((row) => row.icon_cloud_file_id || '')
      .filter((value) => value.trim().length > 0)
    if (ids.length > 0) ensureIconsLoaded(ids)
  }, [route.section, categories, ensureIconsLoaded])

  // 「新建交易」全局事件已交给 GlobalEditDialogs 处理(详情→编辑链 + 新建链
  // 都在 AppShell 顶层,任何页面派发都能接住,不需要先 navigate 到本页)。
  // 本页保留独立 dialog 状态供页面内 「+ 新建交易」按钮使用。

  useEffect(() => {
    return () => {
      Object.values(txAttachmentPreviewUrlByFileIdRef.current).forEach((url) => {
        URL.revokeObjectURL(url)
      })
      txAttachmentPreviewUrlByFileIdRef.current = {}
    }
  }, [])

  // Overview 图表 fetch 已迁到 OverviewPage。


  // tagStatsById 已迁到 TagsPage。


  // ──────────────── 批量选择 ────────────────
  // Pagination/search may hide rows, but never alter their identity, amount or revision.
  const scopeReady = txResult?.scope === txReadScope && searchInput === listQuery
  const selection = useMemo(() => selectionSnapshot(selectedRows, transactions), [selectedRows, transactions])
  const allVisibleSelected = transactions.length > 0 && transactions.every(row => selectedRows.has(row.id))
  const selectionCurrency = ledgers.find(ledger => ledger.ledger_id === activeLedgerId)?.currency || 'CNY'

  const canSelect = !!selectedLedger && txWritableLedgers.some(item => item.ledger_id === selectedLedger.ledger_id)
  const orderedRows = useMemo(() => view.table
    ? orderTransactionPage(transactions, selectionCurrency, view.order)
    : transactions, [transactions, selectionCurrency, view.table, view.order])
  const reimbursementView = selection.items.length ? claimView(selection.items[0]) : null
  const canReimburseSelection = selection.valid && reimbursementView &&
    selection.items.every(row => row.ledger_id === activeLedgerId && claimView(row) === reimbursementView &&
      claimMinor(row, reimbursementView) > 0 &&
      claimCurrency(row, selectionCurrency) === claimCurrency(selection.items[0], selectionCurrency))
  const exitSelection = useCallback(() => {
    setBatchEditOpen(false)
    setBatchDeleteOpen(false)
    setSelectionMode(false)
    setSelectedRows(new Map())
    lastClickIndexRef.current = null
  }, [])

  useEffect(() => {
    exitSelection()
    setReimburseOpen(false)
  }, [exitSelection, route.section, activeLedgerId, sessionUserId, txUserId])
  useEffect(() => {
    lastClickIndexRef.current = null
  }, [txReadScope, view.order])
  useEffect(() => {
    if (typeof window.matchMedia === 'undefined') return
    const media = window.matchMedia('(min-width: 768px)')
    const leaveNarrow = () => { if (!media.matches && !batchSaving && !reimburseOpen) exitSelection() }
    leaveNarrow()
    media.addEventListener('change', leaveNarrow)
    return () => media.removeEventListener('change', leaveNarrow)
  }, [exitSelection, batchSaving, reimburseOpen])

  const enterSelection = () => {
    if (canSelect) setSelectionMode(true)
  }

  const selectRows = (rows: ReadTransaction[], remove: boolean) => {
    if (!canSelect || !scopeReady || batchSaving || batchDeleteOpen) return
    // A merged receipt represents several IDs. Request ungrouped records before selecting.
    if (rows.some(row => row.reimbursement_group?.length)) {
      enterSelection()
      return
    }
    const next = new Map(selectedRows)
    for (const row of rows) {
      if (remove) next.delete(row.id)
      else if (!next.has(row.id)) next.set(row.id, row)
    }
    if (next.size > selectionLimit) {
      toast.error(t('txBatch.limit', { count: selectionLimit }))
      return
    }
    setSelectedRows(next)
    if (next.size) enterSelection()
    else if (view.table) exitSelection()
  }

  const handleToggleSelect = (row: ReadTransaction, event: React.MouseEvent) => {
    const idx = orderedRows.findIndex(item => item.id === row.id)
    if (!scopeReady || idx < 0) return
    const start = lastClickIndexRef.current
    if (event.shiftKey && start !== null) {
      selectRows(orderedRows.slice(Math.min(start, idx), Math.max(start, idx) + 1), false)
    } else {
      selectRows([row], selectedRows.has(row.id))
      lastClickIndexRef.current = idx
    }
  }

  useEffect(() => {
    if (!selectionMode || batchSaving || batchEditOpen || batchDeleteOpen || txFilterOpen || reimburseOpen || savedFiltersOpen) return
    const handler = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !document.querySelector('[role="dialog"],[role="menu"]')) exitSelection()
    }
    // Radix closes dialogs during capture. A newly installed bubbling listener
    // must not also consume the same Escape and clear the user's selection.
    window.addEventListener('keydown', handler, true)
    return () => window.removeEventListener('keydown', handler, true)
  }, [selectionMode, batchSaving, batchEditOpen, batchDeleteOpen, txFilterOpen, reimburseOpen, savedFiltersOpen, exitSelection])

  const handleBatchExport = async () => {
    if (!activeLedgerId || !selection.valid || !scopeReady || batchSaving) return
    setBatchSaving(true)
    try {
      await downloadWorkspaceTransactionsCsv(token, {
        ledgerId: activeLedgerId,
        userId: txUserId,
        txIds: selection.ids,
        txRevisions: selection.revisions,
        lang: locale,
      })
      toast.success(t('export.csv.success'))
    } catch (err) {
      toast.error(err instanceof ApiError && err.code === 'REVISION_CONFLICT'
        ? t('txBatch.changed') : localizeError(err, t))
    } finally {
      setBatchSaving(false)
    }
  }

  const handleBatchEdit = async (patch: BatchEdit) => {
    if (!activeLedgerId || !selection.valid || !scopeReady || batchSaving) return
    setBatchSaving(true)
    try {
      await batchEditTransactions(token, activeLedgerId,
        Object.fromEntries(selection.items.map(row => [row.id, row.revision!])), patch, selection.baseChangeId)
      toast.success(t('txBatch.saved'))
      exitSelection()
      void onRefresh()
    } catch (err) {
      toast.error(err instanceof ApiError && (err.code === 'REVISION_CONFLICT' || err.code === 'WRITE_CONFLICT')
        ? t('txBatch.changed') : localizeError(err, t))
      void onRefresh()
    } finally {
      setBatchSaving(false)
    }
  }

  const handleBatchDeleteConfirm = async () => {
    if (!activeLedgerId || !selection.valid || !scopeReady || batchSaving) return
    setBatchSaving(true)
    try {
      const result = await batchDeleteTransactions(token, {
        ledgerId: activeLedgerId,
        txIds: selection.ids,
        baseChangeId: selection.baseChangeId,
        expectedRevisions: Object.fromEntries(selection.items.map(row => [row.id, row.revision!])),
      })
      const deleted = result.deleted_tx_ids.length
      const failed = result.failed.length
      if (failed > 0) {
        if (deleted) {
          toast.error(t('txBatch.deleteResult.partial', { deleted, failed }))
        } else {
          toast.error(t(result.failed.some(item => item.message === 'linked_receipts')
            ? 'txBatch.linked' : 'txBatch.changed'))
        }
        setSelectedRows(new Map(selection.items.filter(row =>
          result.failed.some(item => item.tx_id === row.id)).map(row => [row.id, row])))
        setBatchDeleteOpen(false)
      } else {
        toast.success(t('txBatch.deleteResult.ok', { count: deleted }))
        exitSelection()
      }
      void onRefresh()
    } catch (err) {
      if (err instanceof ApiError && (err.code === 'WRITE_CONFLICT' || err.code === 'REVISION_CONFLICT')) {
        setBatchDeleteOpen(false)
        toast.error(t('txBatch.changed'))
        void onRefresh()
      } else {
        toast.error(localizeError(err, t))
      }
    } finally {
      setBatchSaving(false)
    }
  }
  // ──────────────────────────────────────────

  return (
    <>
        <div className="space-y-4 pb-20 md:pb-0">
          {/* overview 已迁出到 OverviewPage */}

          {route.section === 'transactions' ? (
            <section className="min-w-0 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <h1 className="text-xl font-semibold tracking-tight sm:text-2xl">{t('txViews.title')}</h1>
                  <AmountVisibilityButton hidden={hideAmounts} onToggle={toggleAmounts} />
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  {ledgers.length > 0 && !selectionMode && (
                    <Button type="button" variant="outline" size="sm" className="gap-2 bg-card"
                      onClick={() => setReimburseOpen(true)}>
                      <ReceiptText size={16} aria-hidden />{t('claimSheet.entry')}
                    </Button>
                  )}
                  <Button type="button" variant="outline" size="sm" className="gap-2 bg-card" onClick={onOpenTxFilter}>
                    <CalendarDays size={16} aria-hidden />
                    {[txFilterApplied.dateFrom, txFilterApplied.dateTo].filter(Boolean).join(' – ') || t('txViews.allDates')}
                    <ChevronDown size={15} aria-hidden />
                  </Button>
                </div>
              </div>
              <div className="min-w-0 overflow-hidden rounded-[15px] border bg-card">
              <div className="flex flex-wrap items-center gap-2 p-3 sm:px-5 sm:py-4">
                <div className="relative min-w-0 flex-1 sm:max-w-[280px]">
                  <Search className="pointer-events-none absolute left-3 top-2.5 size-4 text-muted-foreground" aria-hidden />
                  <Input
                    className="h-9 min-w-0 w-full bg-card pl-9"
                    id={searchId} aria-keyshortcuts="/" title={t('txViews.search') + ' (/)'}
                    aria-label={t('txViews.search')}
                    placeholder={t('txViews.search')}
                    value={searchInput}
                    onCompositionStart={() => {
                      searchComposingRef.current = true
                    }}
                    onCompositionEnd={(event) => {
                      searchComposingRef.current = false
                      setSearchInput(event.currentTarget.value)
                    }}
                    onKeyDown={(event) => {
                      if (event.key === 'Enter' && !searchComposingRef.current && !event.nativeEvent.isComposing && event.nativeEvent.keyCode !== 229) {
                        setListQueryRaw(event.currentTarget.value)
                      }
                    }}
                    onChange={(event) => setSearchInput(event.target.value)}
                  />
                </div>
                <Button type="button" size="sm" variant="outline" aria-label={t('shell.filter.title')}
                  className="shrink-0 gap-2 px-2 sm:px-3" onClick={onOpenTxFilter}>
                  <ListFilter size={16} aria-hidden />
                  <span className="hidden sm:inline">{t('txViews.filters')}</span>
                  {txFilterActiveCount > 0 ? <span className="rounded-md bg-secondary px-1.5 text-xs text-secondary-foreground">{txFilterActiveCount}</span>
                    : <ChevronDown size={14} aria-hidden className="hidden sm:block" />}
                </Button>
                {txFilterActiveCount > 0 && (
                  <Button type="button" variant="ghost" size="sm" className="px-2 text-muted-foreground"
                    onClick={onResetTxFilter}>{t('shell.filter.reset')}</Button>
                )}
                <div className="ml-auto flex items-center gap-2">
                  {view.table && !selectionMode && (
                    <Button type="button" variant="outline" size="sm" className="gap-2"
                      aria-pressed={view.dense} onClick={view.toggleDensity}>
                      <List size={16} aria-hidden />{t(view.dense ? 'txViews.standard' : 'txViews.dense')}
                    </Button>
                  )}
                  <DropdownMenu modal={false}>
                    <DropdownMenuTrigger asChild>
                      <Button type="button" size="icon" variant="ghost" className="size-9" aria-label={t('shell.more')}>
                        <Ellipsis size={20} />
                      </Button>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="end" className="max-h-[75dvh] min-w-48 overflow-y-auto [&_[role^=menuitem]]:gap-2">
                      {view.available && <DropdownMenuItem onSelect={view.toggleTable}>
                        {view.table ? <List size={16} /> : <Table2 size={16} />}
                        {t(view.table ? 'txViews.list' : 'txViews.compact')}
                      </DropdownMenuItem>}
                      {canSelect && !selectionMode && <DropdownMenuItem className="hidden md:flex" onSelect={enterSelection}>
                        <CheckSquare size={16} />{t('txBatch.entryTooltip')}
                      </DropdownMenuItem>}
                      {activeLedgerId && <DropdownMenuItem disabled={exportingCsv || !scopeReady}
                      onSelect={async () => {
                        if (!activeLedgerId) return
                        setExportingCsv(true)
                        try {
                          await downloadWorkspaceTransactionsCsv(token, {
                            ledgerId: activeLedgerId,
                            ...transactionQuery(txFilterApplied, listQuery, txUserId),
                            lang: locale,
                          })
                          toast.success(t('export.csv.success'))
                        } catch (err) {
                          toast.error(localizeError(err, t))
                        } finally {
                          setExportingCsv(false)
                        }
                      }}
                      >
                        <Download size={16} />
                        {exportingCsv ? t('export.csv.loading') : t('txBatch.exportFiltered')}
                      </DropdownMenuItem>}
                      <DropdownMenuItem onSelect={() => setSavedFiltersOpen(true)}>
                        <Bookmark size={16} />{t('txViews.savedFilters')} · {t('txViews.save')}
                      </DropdownMenuItem>
                      <DropdownMenuSeparator />
                      {reviewFilters.map(key => <DropdownMenuItem key={key} disabled={batchSaving}
                        className={txFilterApplied.review === key ? 'bg-muted' : undefined}
                        onSelect={() => {
                          const filter = { ...defaultTxFilter(), review: key === txFilterApplied.review ? '' : key }
                          clearCategoryUrlParams()
                          setTxFilterApplied(filter)
                          setTxFilterDraft(filter)
                          setListQuery('')
                          setTxPage(1)
                        }}><ListChecks size={16} />{t('txViews.' + key)}</DropdownMenuItem>)}
                    </DropdownMenuContent>
                  </DropdownMenu>
                </div>
              </div>
              <Dialog open={savedFiltersOpen} onOpenChange={setSavedFiltersOpen}>
                <DialogContent aria-describedby={undefined}>
                  <DialogHeader><DialogTitle>{t('txViews.savedFilters')}</DialogTitle></DialogHeader>
                  <SavedFilters key={txFilterPersistKey} storageKey={txFilterPersistKey + ':saved'}
                    ready={scopeReady && !batchSaving} query={JSON.stringify({ ...txFilterApplied, q: listQuery })}
                    onApply={raw => {
                      const filter = parseStoredTxFilter(raw)
                      if (!filter) return
                      clearCategoryUrlParams()
                      setTxFilterApplied(filter)
                      setTxFilterDraft(filter)
                      setListQuery(filter.q)
                      setTxPage(1)
                      setSavedFiltersOpen(false)
                    }} />
                </DialogContent>
              </Dialog>
              <div className="flex flex-wrap gap-2 px-3 text-xs empty:hidden sm:px-5">
                {view.table && view.order !== 'none' &&
                  <span className="mb-2 py-1 text-muted-foreground">{t('txViews.sortPage')}</span>}
                {([
                  ['review', txFilterApplied.review && t('txViews.' + txFilterApplied.review)],
                  ['accountSyncId', txFilterAccountOptions.find(row => row.id === txFilterApplied.accountSyncId)?.name || txFilterApplied.accountSyncId],
                  ['txType', txFilterApplied.txType && t(`enum.txType.${txFilterApplied.txType}`)],
                  ['categorySyncId', txFilterApplied.categorySyncId && (
                    (txFilterApplied.categoryName || categories.find(row => row.id === txFilterApplied.categorySyncId)?.name || txFilterApplied.categorySyncId) +
                    (txFilterApplied.directOnly ? ' · ' + t('analytics.category.unspecified') : ''))],
                  ['tagSyncId', txFilterApplied.tagName || txFilterApplied.tagSyncId],
                  ['dateFrom', txFilterApplied.dateFrom && '≥ ' + txFilterApplied.dateFrom],
                  ['dateTo', txFilterApplied.dateTo && '≤ ' + txFilterApplied.dateTo],
                  ['amountMin', txFilterApplied.amountMin && (hideAmounts ? t('shell.filter.amountMin') + ' ••••••' : '≥ ' + txFilterApplied.amountMin)],
                  ['amountMax', txFilterApplied.amountMax && (hideAmounts ? t('shell.filter.amountMax') + ' ••••••' : '≤ ' + txFilterApplied.amountMax)],
                ] as const).map(([field, label]) => label ? (
                  <button key={field} type="button" aria-label={t('common.remove') + ' ' + label}
                    className="mb-2 rounded-full border border-primary/30 bg-primary/10 px-2.5 py-1"
                    onClick={() => {
                      const next = { ...txFilterApplied, [field]: '' }
                      if (field === 'categorySyncId') {
                        next.categoryName = ''
                        next.directOnly = false
                        clearCategoryUrlParams()
                      }
                      if (field === 'tagSyncId') next.tagName = ''
                      setTxFilterApplied(next)
                      setTxPage(1)
                    }}>{label} ×</button>
                ) : null)}
              </div>
              {selectionMode ? (
                <SelectionToolbar
                  selectedCount={selectedTxIds.size}
                  hidden={selection.hidden}
                  valid={selection.valid}
                  onKeepVisible={() => setSelectedRows(new Map(selection.items
                    .filter(row => transactions.some(item => item.id === row.id)).map(row => [row.id, row])))}
                  allVisibleSelected={allVisibleSelected}
                  saving={batchSaving || !scopeReady}
                  onToggleAllVisible={() => selectRows(transactions, allVisibleSelected)}
                  onReimburse={canReimburseSelection ? () => setReimburseOpen(true) : undefined}
                  onEdit={() => setBatchEditOpen(true)}
                  onDelete={() => setBatchDeleteOpen(true)}
                  onExport={handleBatchExport}
                  onExit={exitSelection}
                />
              ) : null}
              {batchEditOpen && <BatchEditDialog hideAmounts={hideAmounts}
                rows={selection.items} hidden={selection.hidden} categories={txWriteCategories} tags={txWriteTags}
                disabled={batchSaving || !scopeReady || !selection.valid}
                onClose={() => { if (!batchSaving) setBatchEditOpen(false) }} onApply={handleBatchEdit} />}
              {failedScope === txReadScope && (
                <div role="alert" className="flex items-center justify-center gap-2 border-t p-4 text-sm">
                  {t('notice.failed')}
                  <Button type="button" variant="outline" size="sm" onClick={() => {
                    setFailedScope(null)
                    void refreshSectionData(activeLedgerId || '', 'transactions').catch(err => {
                      setFailedScope(txReadScope)
                      handleTopLevelLoadError(err)
                    })
                  }}>{t('shell.refresh')}</Button>
                </div>
              )}
              <TransactionsPanel
                onAddForDate={addTransactionForDate(selectedLedger)}
                embedded
                loadingRows={!scopeReady && !transactions.length && failedScope !== txReadScope}
                hideAmounts={hideAmounts}
                transactionCurrency={selectedLedger ? selectionCurrency : undefined}
                tableView={view.table ? {
                  dense: view.dense,
                  order: view.order,
                  onSort: view.toggleOrder,
                  selectionDisabled: !scopeReady || batchSaving,
                  onToggleAll: () => selectRows(transactions, allVisibleSelected),
                } : undefined}
                baseCurrency={txWriteLedgerCurrency}
                currencyRates={txCurrencyRates}
                noteDisplayMode={profileMe?.appearance?.note_display_mode ?? 'category'}
                showTransactionTime={showTransactionTime}
                selectionMode={selectionMode}
                selectedIds={selectedTxIds}
                onToggleSelect={canSelect ? handleToggleSelect : undefined}
                form={txForm}
                rows={orderedRows}
                total={txTotal}
                page={txPage}
                pageSize={txPageSize}
                accounts={txWriteAccounts}
                categories={txAllCategories}
                pickerCategories={txWriteCategories}
                iconPreviewUrlByFileId={categoryIconPreviewByFileId}
                tags={txWriteTags}
                ledgerOptions={txWriteLedgerOptions}
                writeLedgerId={txWriteLedgerId}
                onWriteLedgerIdChange={setTxWriteLedgerId}
                onPageChange={setTxPage}
                onPageSizeChange={(size) => {
                  setTxPageSize(size)
                  setTxPage(1)
                }}
                canWrite={Boolean(canWriteTx)}
                // §7 共享账本:tx 列表当前 ledger 若是共享账本,每行尾巴
                // 显示"XX 创建 · YY 编辑"chip(server 已注入 created_by_* +
                // last_edited_by_* 字段)。currentUserId 用来过滤"全是自己"
                // 的 tx 不显示 chip。
                showCreator={Boolean(txContextLedger?.is_shared)}
                currentUserId={profileMe?.user_id || null}
                dictionariesLoading={
                  txDictionaryLoading || (txIsSharedEditor && sharedResourcesLoading)
                }
                onFormChange={setTxForm}
                dialogOpen={txDialogOpen}
                onDialogOpenChange={setTxDialogOpen}
                onSave={onSaveTransaction}
                onUploadAttachment={(file) => uploadTransactionImage(token, txWriteLedgerId, file)}
                onReset={() => {
                  setTxForm(txDefaults())
                  setTxWriteLedgerId(newTxLedgerId)
                }}
                onReload={onRefresh}
                onPreviewAttachment={onPreviewTxAttachment}
                resolveAttachmentPreviewUrl={resolveTxAttachmentPreviewUrl}
                onEdit={(tx) => {
                  setTxWriteLedgerId(tx.ledger_id || txWriteLedgerOptions[0]?.ledger_id || '')
                  setTxDialogOpen(true)
                  setTxForm({
                    ...transactionEditDraft(tx),
                    attachments: normalizeAttachmentRefs(tx.attachments),
                  })
                }}
                onDelete={(row) =>
                  setPendingDelete({
                    kind: 'tx',
                    id: row.id,
                    revision: row.revision,
                    ledgerId: row.ledger_id || txWriteLedgerId || activeLedgerId || ''
                  })
                }
                onSelect={(row) => {
                  // 派发全局 detail 事件,弹窗由 GlobalEntityDialogs 渲染
                  dispatchOpenDetailTx(row as WorkspaceTransaction)
                }}
              />
              {reimburseOpen && (
                <ReimbursementDialog hideAmounts={hideAmounts} ledgers={ledgers} activeId={activeLedgerId || ''}
                  initialSelection={selectionMode ? selection.items : undefined}
                  onClose={() => setReimburseOpen(false)}
                  onSaved={(count, book) => {
                    setReimburseOpen(false)
                    exitSelection()
                    toast.success(t('batchReimbursement.saved', { count }))
                    setTxPage(1)
                    if (book !== activeLedgerId) setActiveLedgerId(book)
                    else void refreshCurrent('transactions')
                    void refreshLedgers()
                  }} />
              )}
              <BatchDeleteDialog hideAmounts={hideAmounts}
                open={batchDeleteOpen}
                items={selection.items}
                hidden={selection.hidden}
                currency={selectionCurrency}
                valid={selection.valid && scopeReady}
                saving={batchSaving}
                onConfirm={handleBatchDeleteConfirm}
                onClose={() => setBatchDeleteOpen(false)}
              />
              </div>
            </section>
          ) : null}

          {/* accounts 已迁出到 AccountsPage */}

          {/* categories 已迁出到 CategoriesPage */}

          {/* tags 已迁出到 TagsPage */}

          {/* budgets 已迁出到 BudgetsPage */}

          {/* ledgers 已迁出到 LedgersPage */}

          {/* settings-ai 已迁出到 SettingsAiPage(react-router) */}

          {/* settings-devices 已迁出到 SettingsDevicesPage */}

          {/* settings-profile / settings-appearance 已迁出到 SettingsProfilePage */}

          {/* settings-health 已迁出到 SettingsHealthPage */}

          {/* admin-users 已迁出到 AdminUsersPage */}
        </div>

      {/* TagDetailDialog 已跟 tags section 一起迁到 TagsPage */}

      {/* AccountDetailDialog 已跟 accounts section 一起迁到 AccountsPage */}

      <Dialog open={txFilterOpen} onOpenChange={setTxFilterOpen}>
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle>{t('shell.filter.title')}</DialogTitle>
          </DialogHeader>
          {/* 给控件外侧的焦点环留出空间，负外边距保持与标题和底部按钮对齐。 */}
          <div className="-m-1 grid max-h-[70vh] min-w-0 gap-3 overflow-y-auto p-1">
            <div className="space-y-1">
              <Label>{t('shell.searchTx')}</Label>
              <Input
                placeholder={t('shell.placeholder.keyword')}
                value={txFilterDraft.q}
                onChange={(event) => setTxFilterDraft((prev) => ({ ...prev, q: event.target.value }))}
              />
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1">
                <Label>{t('shell.txFilter')}</Label>
                <Select
                  value={txFilterDraft.txType || 'all'}
                  onValueChange={(value) =>
                    setTxFilterDraft((prev) => ({
                      ...prev,
                      txType: value === 'all' ? '' : (value as TxFilter['txType'])
                    }))
                  }
                >
                  <SelectTrigger>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="all">{t('shell.filter.all')}</SelectItem>
                    <SelectItem value="expense">{t('enum.txType.expense')}</SelectItem>
                    <SelectItem value="income">{t('enum.txType.income')}</SelectItem>
                    <SelectItem value="transfer">{t('enum.txType.transfer')}</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-1">
                <Label>{t('shell.accountFilter')}</Label>
                <Select
                  value={txFilterDraft.accountSyncId || '__all__'}
                  onValueChange={(value) =>
                    setTxFilterDraft((prev) => ({
                      ...prev,
                      accountSyncId: value === '__all__' ? '' : value,
                    }))
                  }
                >
                  <SelectTrigger>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="__all__">{t('shell.filter.all')}</SelectItem>
                    {txFilterAccountOptions.map(({ id, name }) => (
                      <SelectItem key={id} value={id}>
                        {name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            </div>

            {/* 日期范围 — date 输入,跟 mobile search_page 等价(start/end)。
                后端用半开区间 happened_at < dateTo,这里 dateTo 自动 +1 天。 */}
            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1">
                <Label>{t('shell.filter.dateFrom')}</Label>
                <Input
                  type="date"
                  value={txFilterDraft.dateFrom}
                  onChange={(event) =>
                    setTxFilterDraft((prev) => ({ ...prev, dateFrom: event.target.value }))
                  }
                />
              </div>
              <div className="space-y-1">
                <Label>{t('shell.filter.dateTo')}</Label>
                <Input
                  type="date"
                  value={txFilterDraft.dateTo}
                  onChange={(event) =>
                    setTxFilterDraft((prev) => ({ ...prev, dateTo: event.target.value }))
                  }
                />
              </div>
            </div>

            <div className="flex items-end gap-2">
              {(['amountMin', 'amountMax'] as const).map(field => (
                <div className="min-w-0 flex-1 space-y-1" key={field}>
                  <Label htmlFor={'filter-' + field}>{t('shell.filter.' + field)}</Label>
                  <Input
                    id={'filter-' + field}
                    type={filterAmounts.masked ? 'text' : 'number'}
                    inputMode="decimal"
                    step="0.01"
                    min="0"
                    placeholder={field === 'amountMin' ? '0' : '∞'}
                    readOnly={filterAmounts.masked}
                    value={filterAmounts.masked && txFilterDraft[field] ? '••••••' : txFilterDraft[field]}
                    onChange={event => {
                      const value = event.currentTarget.value
                      setTxFilterDraft(prev => ({ ...prev, [field]: value }))
                    }}
                  />
                </div>
              ))}
              {filterAmounts.toggle}
            </div>

            {/* 分类 + 标签 — 简单显示选中名,点 trigger 弹 picker dialog。空 =
                不限。提供"清除"按钮一键解绑。 */}
            <div className="space-y-1">
              <Label>{t('shell.filter.category')}</Label>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setTxFilterCategoryPickerOpen(true)}
                  className="flex h-10 flex-1 items-center gap-2 rounded-md border border-input bg-muted px-3 py-2 text-left text-sm shadow-sm transition-colors hover:bg-accent/40"
                >
                  <span className={`flex-1 truncate ${
                    txFilterDraft.categoryName ? '' : 'text-muted-foreground'
                  }`}>
                    {txFilterDraft.categoryName
                      ? txFilterDraft.directOnly
                        ? `${txFilterDraft.categoryName} · ${t('analytics.category.unspecified')}`
                        : txFilterDraft.categoryName
                      : t('shell.filter.all')}
                  </span>
                  <span className="text-xs text-muted-foreground opacity-60">▾</span>
                </button>
                {txFilterDraft.categorySyncId ? (
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() =>
                      setTxFilterDraft((prev) => ({
                        ...prev,
                        categorySyncId: '',
                        categoryName: '',
                        directOnly: false,
                      }))
                    }
                  >
                    {t('common.remove')}
                  </Button>
                ) : null}
              </div>
            </div>
            <div className="space-y-1">
              <Label>{t('shell.filter.tag')}</Label>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setTxFilterTagPickerOpen(true)}
                  className="flex h-10 flex-1 items-center gap-2 rounded-md border border-input bg-muted px-3 py-2 text-left text-sm shadow-sm transition-colors hover:bg-accent/40"
                >
                  <span className={`flex-1 truncate ${
                    txFilterDraft.tagName ? '' : 'text-muted-foreground'
                  }`}>
                    {txFilterDraft.tagName || t('shell.filter.all')}
                  </span>
                  <span className="text-xs text-muted-foreground opacity-60">▾</span>
                </button>
                {txFilterDraft.tagSyncId ? (
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() =>
                      setTxFilterDraft((prev) => ({
                        ...prev,
                        tagSyncId: '',
                        tagName: '',
                      }))
                    }
                  >
                    {t('common.remove')}
                  </Button>
                ) : null}
              </div>
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => void onResetTxFilter()}>
              {t('shell.filter.reset')}
            </Button>
            <Button onClick={() => void onApplyTxFilter()}>{t('shell.filter.apply')}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Filter dialog 内的"分类 / 标签 picker" — 复用统一组件,跟 transaction
          表单的选择器一致。category picker 不显示父级 0 笔限制(filter 是查询
          需求,任何已存在分类都能筛)。 */}
      <CategoryPickerDialog
        open={txFilterCategoryPickerOpen}
        onClose={() => setTxFilterCategoryPickerOpen(false)}
        kind={txFilterDraft.txType === 'income' ? 'income' : 'expense'}
        // ReadCategory shape ≈ WorkspaceCategory(后者只多 ledger_id/name/tx_count
        // 等可选字段),CategoryPicker 只用其中的 syncId/name/icon/parent_id 字段,
        // 行为兼容,这里强转避免上层换 fetch 接口。
        rows={txAllCategories as unknown as WorkspaceCategory[]}
        iconPreviewUrlByFileId={categoryIconPreviewByFileId}
        selectedId={txFilterDraft.categorySyncId || undefined}
        title={t('shell.filter.category')}
        onSelect={(cat) =>
          setTxFilterDraft((prev) => ({
            ...prev,
            categorySyncId: cat.id,
            categoryName: cat.name,
            directOnly: false,
          }))
        }
      />
      <TagPickerDialog
        open={txFilterTagPickerOpen}
        onClose={() => setTxFilterTagPickerOpen(false)}
        tags={txWriteTags}
        // filter 只支持单 tag(server tag_sync_id 是单值参数);转成单选语义:
        // selectedNames 只放当前选中的那一个。
        selectedNames={txFilterDraft.tagName ? [txFilterDraft.tagName] : []}
        onChange={(names) => {
          // 用户在 multi-select picker 里勾任意一个,我们当作"切换到这个"。
          // 取数组里最后一个非空的当作单选结果(用户最近的勾选意图)。
          const last = names.length > 0 ? names[names.length - 1] : ''
          if (!last) {
            setTxFilterDraft((prev) => ({ ...prev, tagSyncId: '', tagName: '' }))
            return
          }
          const tagRow = txWriteTags.find(
            (row) => (row.name || '').trim().toLowerCase() === last.trim().toLowerCase(),
          )
          setTxFilterDraft((prev) => ({
            ...prev,
            tagSyncId: tagRow?.id || '',
            tagName: tagRow?.name || last,
          }))
        }}
        title={t('shell.filter.tag')}
        onClearAll={() =>
          setTxFilterDraft((prev) => ({ ...prev, tagSyncId: '', tagName: '' }))
        }
      />

      <ConfirmDialog
        open={Boolean(pendingDelete)}
        title={t('dialog.delete.title')}
        description={t('dialog.delete.description')}
        cancelText={t('dialog.cancel')}
        confirmText={t('dialog.delete.confirm')}
        onCancel={() => setPendingDelete(null)}
        onConfirm={onConfirmDelete}
      />

      {/* TransactionDetailDialog 已迁到 GlobalEntityDialogs(AppShell 层)
          Edit 链路通过 dispatchOpenEditTx 事件由本页 useEffect 接管,
          不需要在这里渲染弹窗 */}

      {/* LogsDialog / ChangelogDialog / MobileBottomNav / AppLayout / header 全部迁到 AppShell。 */}
    </>
  )
}
