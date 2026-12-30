import { ChevronRight } from 'lucide-react'
import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'

import { fetchWorkspaceTransactions, type ReadCategory, type ReadLedger, type ReadTransaction, type WorkspaceTransaction } from '@beecount/api-client'
import { useT } from '@beecount/ui'
import { TransactionList, TransactionTable } from '@beecount/web-features'
import { useAttachmentCache } from '../../context/AttachmentCacheContext'
import { useAuth } from '../../context/AuthContext'
import { usePageCache } from '../../context/PageDataCacheContext'
import { useSyncRefresh } from '../../context/SyncSocketContext'
import { useShowTransactionTime } from '../../hooks/useShowTransactionTime'
import { addTransactionForDate, dispatchOpenDetailTx } from '../../lib/txDialogEvents'

const limit = 5

export function OverviewRecentTransactions({ledger, categories, hidden}: {
  ledger: ReadLedger
  categories: ReadCategory[]
  hidden: boolean
}) {
  const t = useT()
  const { token, sessionUserId, profileMe } = useAuth()
  const showTransactionTime = useShowTransactionTime()
  const { previewMap } = useAttachmentCache()
  const id = ledger.ledger_id
  const [rows, setRows] = usePageCache<WorkspaceTransaction[] | null>('overview:' + id + ':recent', null)
  const [failed, setFailed] = useState(false)
  const [revision, setRevision] = useState(0)
  const retry = () => setRevision(value => value + 1)
  useSyncRefresh(retry)

  useEffect(() => {
    const controller = new AbortController()
    const query = { ledgerId: id, limit, signal: controller.signal }
    setFailed(false)
    fetchWorkspaceTransactions(token, query).then(result => {
      if (!controller.signal.aborted) setRows(result.items.filter(row => row.ledger_id === id).slice(0, limit))
    }).catch(() => {
      if (!controller.signal.aborted) setFailed(true)
    })
    return () => controller.abort()
  }, [id, token, revision, setRows])

  const shared = {
    categories, iconPreviewUrlByFileId: previewMap, showTransactionTime,
    currentUserId: sessionUserId, showCreator: !!ledger.is_shared, hideAmounts: hidden,
    onAddForDate: addTransactionForDate(ledger),
    onSelect: (tx: ReadTransaction) => {
      const transaction = rows?.find(item => item.id === tx.id)
      if (transaction) dispatchOpenDetailTx(transaction)
    },
  }
  return <section className="overflow-hidden rounded-[14px] border bg-card">
    <div className="flex min-h-[60px] items-center justify-between gap-2 px-4 lg:px-[22px]">
      <h2 className="text-[17px] font-semibold">{t('overview.recent.title')}</h2>
      <Link className="flex items-center gap-1 text-[13px] font-semibold text-primary hover:underline"
        to="/app/transactions">{t('home.recentAll')}<ChevronRight size={16} aria-hidden /></Link>
    </div>
    {failed && <div role="alert" className="border-t px-5 py-3 text-sm text-muted-foreground">
      {t('home.recentError')}
      <button onClick={retry} className="ml-2 font-medium text-primary underline">{t('recon.retry')}</button>
    </div>}
    {rows?.length ? <>
      <TransactionTable {...shared} rows={rows} currency={ledger.currency} selectionMode={false} />
      <div className="border-t md:hidden">
        <TransactionList {...shared} items={rows} canManage={false} variant="compact"
          noteDisplayMode={profileMe?.appearance?.note_display_mode} ledgerCurrencyFor={() => ledger.currency} />
      </div>
    </> : !failed && (
      <div role="status" className="grid min-h-28 place-items-center border-t text-sm text-muted-foreground">
        {t(rows ? 'overview.recent.empty' : 'common.loading')}
      </div>
    )}
  </section>
}
