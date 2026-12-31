import type { ReadBudget, ReadBudgetUsage, ReadLedger, SharedResourcesBundle, WorkspaceAccount, WorkspaceCategory, WorkspaceTag, WorkspaceTransaction } from '@beecount/api-client'
import { bundleToReadResources } from '../lib/shared-ledger-mappers'
import { adjustAccounts, localAnalytics } from './analytics'
import type { Replica, Snapshot } from './db'
import { localBudgetUsage, localCounts, localOverview } from './overview'
import { overlay } from './outbox'
import { localReimbursementBatch, queryTransactions } from './query'

const kinds = ['accounts', 'categories', 'tags'] as const
type Kind = typeof kinds[number]
type Directory = { accounts: WorkspaceAccount[]; categories: WorkspaceCategory[]; tags: WorkspaceTag[] }

export function isMember(l: ReadLedger) {
  return l.is_member ?? (l.role === 'owner' || l.role === 'editor')
}

function directoryPath(kind: Kind, id?: string) {
  return '/read/workspace/' + kind + '?' + (id ? 'ledger_id=' + encodeURIComponent(id) + '&' : '') + 'limit=5000'
}
function budgetPath(id: string) { return '/read/ledgers/' + encodeURIComponent(id) + '/budgets' }
function sharedPath(id: string) { return '/ledgers/' + encodeURIComponent(id) + '/shared-resources' }

function missingName(name: string | null) {
  const text = name?.trim()
  return !text || text === '-' || text === '—'
}

function needsAccountInfo(row: WorkspaceTransaction) {
  return (row.account_id && missingName(row.account_name)) ||
    (row.from_account_id && missingName(row.from_account_name)) ||
    (row.to_account_id && (missingName(row.to_account_name) ||
      (row.tx_type === 'transfer' && !row.financial_details?.debt_kind && row.financial_details?.is_repayment == null)))
}

export class LocalDataView {
  private records = new Map<string, Promise<WorkspaceTransaction[]>>()
  constructor(readonly db: Replica, readonly uid: string) {}

  invalidate(id?: string) {
    if (id) this.records.delete(id)
    else this.records.clear()
  }

  private rows(id: string) {
    let rows = this.records.get(id)
    if (!rows) {
      rows = this.db.rows(id).catch(err => { this.records.delete(id); throw err })
      this.records.set(id, rows)
    }
    return rows
  }

  async cached<T>(path: string) { return (await this.db.get<Snapshot<T>>(path))?.value }

  // 旧副本的游标可能一直不变。在查询时补名称和转入账户类型，不改 IndexedDB 中的原单或待同步操作。
  private async withAccountInfo(ledger: ReadLedger, rows: WorkspaceTransaction[]) {
    if (!rows.some(needsAccountInfo)) return rows
    const directory = new Map<string, { name: string | null; account_type: string | null }>()
    if (ledger.role === 'owner') {
      const accounts = await this.cached<WorkspaceAccount[]>(directoryPath('accounts', ledger.ledger_id))
        ?? await this.cached<WorkspaceAccount[]>(directoryPath('accounts'))
      for (const account of accounts ?? []) {
        if (account.created_by_user_id === this.uid) directory.set(account.id, account)
      }
    } else {
      // 加入的账本只使用该账本共享的账户，不能取登录人的同 ID 账户。
      const bundle = await this.cached<SharedResourcesBundle>(sharedPath(ledger.ledger_id))
      for (const account of bundle?.accounts ?? []) {
        directory.set(account.sync_id, account)
      }
    }
    if (!directory.size) return rows
    const resolve = (id: string | null | undefined, name: string | null) =>
      id && missingName(name) ? directory.get(id)?.name || name : name
    return rows.map(row => needsAccountInfo(row) ? {
      ...row,
      account_name: resolve(row.account_id, row.account_name),
      from_account_name: resolve(row.from_account_id, row.from_account_name),
      to_account_name: resolve(row.to_account_id, row.to_account_name),
      to_account_type: directory.get(row.to_account_id || '')?.account_type ?? row.to_account_type,
    } : row)
  }

  async warm(id: string | undefined, shared: boolean, load: (path: string) => Promise<unknown>) {
    // 账户等字典是用户维度，账本视图还带本账本统计。按账本串行，限制并发。
    const paths = kinds.map(kind => directoryPath(kind, id))
    if (id) {
      paths.push(budgetPath(id))
      if (shared) paths.push(sharedPath(id))
    }
    for (let i = 0; i < paths.length; i += 3) await Promise.all(paths.slice(i, i + 3).map(load))
  }

  async query(path: string): Promise<unknown> {
    const [route, search] = path.split('?')
    const params = new URLSearchParams(search)
    const user = params.get('user_id')
    if (user && user !== this.uid) return
    const segment = /^\/read\/ledgers\/([^/]+)\/(?:(transactions|budgets|budgets\/usage|accounts|categories|tags)|reimbursements\/([^/]+))$/.exec(route)
    const workspace = /^\/read\/workspace\/(transactions|accounts|categories|tags|analytics|ledger-counts|overview)$/.exec(route)
    if (!segment && !workspace) return
    const kind = segment?.[3] ? 'reimbursements' : segment?.[2] ?? workspace![1]
    const id = segment ? decodeURIComponent(segment[1]) : params.get('ledger_id') || undefined
    const ledgers = await this.db.ledgers()
    if (!ledgers) return
    const selected = id ? ledgers.filter(l => l.ledger_id === id) : ledgers
    if (!selected.length || selected.some(l => !isMember(l))) return
    const ledger = id ? selected[0] : undefined
    const ops = await this.db.operations()
    const directory = async <K extends Kind>(type: K, scope = id) => {
      const result = await this.cached<Directory[K]>(directoryPath(type, scope || undefined))
      return result ?? (scope && ledger?.role === 'owner' ? this.cached<Directory[K]>(directoryPath(type)) : undefined)
    }
    const accounts = async (scope = id) => {
      const list = await directory('accounts', scope)
      if (!list || !ops.length) return list
      const relevant = ledgers.filter(l => scope ? l.ledger_id === scope : l.role === 'owner')
      const changed = relevant.filter(l => ops.some(op => op.ledgerId === l.ledger_id && !op.error))
      const before = await Promise.all(changed.map(l => this.rows(l.ledger_id)))
      const after = changed.map((l, i) => overlay(l, this.uid, before[i], ops))
      return adjustAccounts(list, before.flat(), after.flat())
    }
    if (kinds.includes(kind as Kind)) {
      const list = kind === 'accounts' ? await accounts() : await directory(kind as Kind)
      if (!list) return
      if (segment) return list
      const q = params.get('q')?.toLowerCase()
      const filtered = q ? list.filter(row => row.name.toLowerCase().includes(q)) : list
      const offset = Number(params.get('offset') || 0)
      return filtered.slice(offset, offset + Number(params.get('limit') || 500))
    }
    if (kind === 'budgets' && id) return this.cached<ReadBudget[]>(budgetPath(id))
    if (!ledger && kind !== 'transactions') return
    const ready = await Promise.all(selected.map(l => this.db.checkpoint(l.ledger_id)))
    if (!ready.every(Boolean)) return
    const groups = await Promise.all(selected.map(async l => {
      const items = overlay(l, this.uid, await this.rows(l.ledger_id), ops)
      return kind === 'transactions' || kind === 'reimbursements' ? this.withAccountInfo(l, items) : items
    }))
    const rows = groups.length === 1 ? groups[0] : groups.flat()
    if (segment?.[3] && ledger) return localReimbursementBatch(rows, decodeURIComponent(segment[3]), ledger.currency || 'CNY', ready[0]?.source_change_id)
    if (kind === 'ledger-counts') return localCounts(rows)
    let cats = await directory('categories')
    if (ledger?.is_shared && id) {
      const bundle = await this.cached<SharedResourcesBundle>(sharedPath(id))
      if (bundle) cats = bundleToReadResources(bundle).categories as WorkspaceCategory[]
    }
    if (kind === 'transactions') {
      const page = queryTransactions(rows, params, cats ?? [], {
        ledger, accounts: params.get('review') === 'unattached_card' ? await accounts() : undefined,
      })
      return segment ? page.items : page
    }
    if (!ledger || !id || !cats) return
    if (kind === 'analytics') return localAnalytics(rows, ledger, params, cats)
    const budgets = await this.cached<ReadBudget[]>(budgetPath(id))
    if (!budgets) return
    const recurring = params.get('include_recurring') === 'true'
    const cached = recurring ? await this.cached<ReadBudgetUsage>(path) : undefined
    if (recurring && navigator.onLine) return
    const usage = localBudgetUsage(budgets, rows, cats, ledger, cached)
    if (kind === 'budgets/usage') return usage
    const [assets, tags] = await Promise.all([accounts(''), directory('tags')])
    if (assets && tags) return localOverview(ledger, rows, params, assets, tags, cats, budgets, usage)
  }
}
