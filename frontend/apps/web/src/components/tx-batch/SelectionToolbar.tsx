import { Button, useT } from '@beecount/ui'
import { CheckSquare, Download, Trash2, X } from 'lucide-react'

interface Props {
  selectedCount: number
  hidden: number
  valid: boolean
  onKeepVisible: () => void
  /** 是否所有当前可见行都已选中 —— 决定全选按钮的 label / 行为。 */
  allVisibleSelected: boolean
  saving?: boolean
  onToggleAllVisible: () => void
  onReimburse?: () => void
  onEdit: () => void
  onDelete: () => void
  onExport: () => void
  onExit: () => void
}

/**
 * 桌面端批量选择 toolbar —— 列表上方 sticky,显示已选数量 + 操作按钮 + 退出。
 *
 * 设计:.docs/web-tx-batch-actions.md §2.2
 *
 * 移动端通过外层 `hidden md:flex` 完全不渲染,保证小屏既不暴露入口也没切换
 * 状态的可能。空 selection (count=0) 时操作按钮 disabled,引导用户先选行。
 */
export function SelectionToolbar({
  selectedCount,
  hidden,
  valid,
  onKeepVisible,
  allVisibleSelected,
  saving = false,
  onToggleAllVisible,
  onReimburse,
  onEdit,
  onDelete,
  onExport,
  onExit,
}: Props) {
  const t = useT()
  const noneSelected = selectedCount === 0 || !valid
  return (
    <div className="hidden flex-wrap items-center gap-2 border-t bg-muted/30 px-5 py-2 text-sm md:flex">
      <span className="font-medium text-foreground">
        {t('txBatch.selectedCount', { count: selectedCount })}
      </span>
      {hidden > 0 && !saving && (
        <>
          <span>{t('txBatch.hidden', { visible: selectedCount - hidden, hidden })}</span>
          <button type="button" className="underline" onClick={onKeepVisible}>{t('txBatch.keepVisible')}</button>
        </>
      )}
      {!saving && selectedCount > 0 && !valid && (
        <span role="alert" className="text-destructive">{t('txBatch.changed')}</span>
      )}
      <div className="ml-auto flex flex-wrap items-center gap-1.5">
        <Button
          size="sm"
          variant="ghost"
          className="h-7"
          onClick={onToggleAllVisible}
          disabled={saving}
        >
          <CheckSquare className="mr-1 h-3.5 w-3.5" />
          {allVisibleSelected
            ? t('txBatch.deselectAllVisible')
            : t('txBatch.selectAllVisible')}
        </Button>
        {onReimburse && <Button size="sm" className="h-8" onClick={onReimburse} disabled={noneSelected || saving}>
          {t('batchReimbursement.title')}
        </Button>}
        <Button size="sm" variant="outline" className="h-7" onClick={onEdit} disabled={noneSelected || saving}>
          {t('txBatch.edit')}
        </Button>
        <Button
          size="sm"
          variant="outline"
          className="h-7"
          onClick={onExport}
          disabled={noneSelected || saving}
        >
          <Download className="mr-1 h-3.5 w-3.5" />
          {t('txBatch.exportCsv')}
        </Button>
        <Button
          size="sm"
          variant="outline"
          className="h-7 border-destructive/40 text-destructive hover:bg-destructive/10 hover:text-destructive"
          onClick={onDelete}
          disabled={noneSelected || saving}
        >
          <Trash2 className="mr-1 h-3.5 w-3.5" />
          {t('txBatch.delete')}
        </Button>
        <Button
          size="sm"
          variant="ghost"
          className="h-7"
          onClick={onExit}
          aria-label={t('common.cancel') as string}
        >
          <X className="h-3.5 w-3.5" />
        </Button>
      </div>
    </div>
  )
}
