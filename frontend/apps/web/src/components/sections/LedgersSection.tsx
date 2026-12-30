import { useEffect, useState } from 'react'
import { useNavigate } from 'react-router-dom'

import { BarChart3, BookOpen, Ellipsis, Image, Pencil, Star, Trash2, TrendingDown, TrendingUp, Upload, UserPlus, Users } from 'lucide-react'

import type { ReadLedger } from '@beecount/api-client'
import {
  Button,
  Card,
  CardContent,
  CardHeader,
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
  useT,
} from '@beecount/ui'
import {
  AccountGroupIcon,
  AccountIconPicker,
  Amount,
  isValidAccountIcon,
  CurrencySelectorTrigger,
  formatIsoDateTime,
  loadRatesToBase,
} from '@beecount/web-features'

import { useNavigationPreferences } from '../../layout/NavigationPreferences'
import type { LedgerForm } from '../../lib/ledgerEdit'
import { useLedgers } from '../../context/LedgersContext'
import { useAuth } from '../../context/AuthContext'
import { JoinSharedLedgerDialog } from '../JoinSharedLedgerDialog'
import { SharedLedgerManageDialog } from '../SharedLedgerManageDialog'
import { SharedLedgerStatsDialog } from '../SharedLedgerStatsDialog'

interface Props {
  /** 点击账本卡片(整张卡)的回调。当前实现里:打开编辑 dialog,不切换
   *  active ledger 也不跳转 —— 切账本仍走顶部 ledger picker / 其它入口。 */
  onEdit: (ledger: ReadLedger) => void
  onCreate: () => void
  /** 点删除按钮的回调 — page 端弹独立确认弹窗 + 调 deleteLedger。
   *  不传则卡片上不展示删除按钮(viewer 视角 / page 还没实现时兜底)。 */
  onDelete?: (ledger: ReadLedger) => void
}

/**
 * 账本列表 section。
 *
 * 信息密度分三层:
 *   - 头部:个人图标或首字母 + 大号账本名 + 徽章
 *   - 统计:tx 数 / 收入 / 支出 三栏
 *   - 底部:净值 + 最近更新时间
 *
 * 顶部右侧 "新建账本" 按钮。点击账本卡片 → 编辑 dialog。
 */
export function LedgersSection({ onEdit, onCreate, onDelete }: Props) {
  const t = useT()
  const { ledgers, activeLedgerId } = useLedgers()
  const [joinOpen, setJoinOpen] = useState(false)
  const [manageLedger, setManageLedger] = useState<ReadLedger | null>(null)
  const [statsLedger, setStatsLedger] = useState<ReadLedger | null>(null)

  return (
    <div className="space-y-4">
      <Card className="bc-panel">
        <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-3 space-y-0">
          <h1 className="text-xl font-semibold tracking-tight sm:text-2xl">{t('ledgers.title')}</h1>
          <div className="flex gap-2">
            {/* §7 共享账本:全局"加入共享账本"入口 — 跟 mobile 设置页一致 */}
            <Button size="sm" variant="outline" onClick={() => setJoinOpen(true)}>
              <UserPlus className="mr-1 h-3.5 w-3.5" />
              {t('sharedLedger.joinAction')}
            </Button>
            <Button size="sm" onClick={onCreate}>
              {t('ledgers.button.create')}
            </Button>
          </div>
        </CardHeader>
        <CardContent>
          <p className="mb-4 text-xs text-muted-foreground">
            {t('ledgers.subtitle')}
          </p>
          {ledgers.length === 0 ? (
            <p className="text-sm text-muted-foreground">{t('ledgers.empty')}</p>
          ) : (
            <LedgerGrid
              ledgers={ledgers}
              activeLedgerId={activeLedgerId}
              onEdit={onEdit}
              onDelete={onDelete}
              onManageMembers={(l) => setManageLedger(l)}
              onOpenStats={(l) => setStatsLedger(l)}
            />
          )}
        </CardContent>
      </Card>
      <JoinSharedLedgerDialog open={joinOpen} onOpenChange={setJoinOpen} />
      <SharedLedgerManageDialog
        open={manageLedger != null}
        onOpenChange={(o) => { if (!o) setManageLedger(null) }}
        ledgerId={manageLedger?.ledger_id || ''}
        ledgerName={manageLedger?.ledger_name || ''}
        isOwner={manageLedger?.role === 'owner'}
      />
      <SharedLedgerStatsDialog
        open={statsLedger != null}
        onOpenChange={(o) => { if (!o) setStatsLedger(null) }}
        ledgerId={statsLedger?.ledger_id || ''}
        ledgerName={statsLedger?.ledger_name || ''}
      />
    </div>
  )
}

function LedgerGrid({
  ledgers,
  activeLedgerId,
  onEdit,
  onDelete,
  onManageMembers,
  onOpenStats,
}: {
  ledgers: ReadLedger[]
  activeLedgerId: string | null
  onEdit: (ledger: ReadLedger) => void
  onDelete?: (ledger: ReadLedger) => void
  onManageMembers: (ledger: ReadLedger) => void
  onOpenStats: (ledger: ReadLedger) => void
}) {
  const t = useT()
  const navigate = useNavigate()
  return (
    <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
      {ledgers.map((ledger) => (
        <LedgerCard
          key={ledger.ledger_id}
          ledger={ledger}
          isActive={activeLedgerId === ledger.ledger_id}
          onEdit={() => onEdit(ledger)}
          onDelete={onDelete ? () => onDelete(ledger) : undefined}
          onImport={() =>
            navigate(`/app/import?ledger=${encodeURIComponent(ledger.ledger_id)}`)
          }
          onManageMembers={() => onManageMembers(ledger)}
          onOpenStats={() => onOpenStats(ledger)}
          roleLabel={roleLabelOf(ledger.role, t)}
        />
      ))}
    </div>
  )
}

function roleLabelOf(role: ReadLedger['role'], t: (key: string) => string): string {
  if (role === 'owner') return t('ledgers.role.owner')
  if (role === 'editor') return t('ledgers.role.editor')
  return t('ledgers.role.viewer')
}

const ACCENT_PALETTE = [
  { bg: 'from-amber-400/20 to-amber-500/5', solid: 'bg-amber-500', text: 'text-amber-600 dark:text-amber-400' },
  { bg: 'from-sky-400/20 to-sky-500/5', solid: 'bg-sky-500', text: 'text-sky-600 dark:text-sky-400' },
  { bg: 'from-violet-400/20 to-violet-500/5', solid: 'bg-violet-500', text: 'text-violet-600 dark:text-violet-400' },
  { bg: 'from-emerald-400/20 to-emerald-500/5', solid: 'bg-emerald-500', text: 'text-emerald-600 dark:text-emerald-400' },
  { bg: 'from-rose-400/20 to-rose-500/5', solid: 'bg-rose-500', text: 'text-rose-600 dark:text-rose-400' },
  { bg: 'from-cyan-400/20 to-cyan-500/5', solid: 'bg-cyan-500', text: 'text-cyan-600 dark:text-cyan-400' },
  { bg: 'from-fuchsia-400/20 to-fuchsia-500/5', solid: 'bg-fuchsia-500', text: 'text-fuchsia-600 dark:text-fuchsia-400' },
  { bg: 'from-teal-400/20 to-teal-500/5', solid: 'bg-teal-500', text: 'text-teal-600 dark:text-teal-400' },
  { bg: 'from-indigo-400/20 to-indigo-500/5', solid: 'bg-indigo-500', text: 'text-indigo-600 dark:text-indigo-400' }
]

function accentFor(name: string) {
  let h = 0
  for (let i = 0; i < name.length; i += 1) {
    h = (h * 31 + name.charCodeAt(i)) | 0
  }
  return ACCENT_PALETTE[Math.abs(h) % ACCENT_PALETTE.length]
}

interface LedgerCardProps {
  ledger: ReadLedger
  isActive: boolean
  roleLabel: string
  onEdit: () => void
  /** undefined 时不展示删除按钮(viewer / 非 owner / page 没接 handler 时) */
  onDelete?: () => void
  onImport: () => void
  onManageMembers: () => void
  onOpenStats: () => void
}

function LedgerCard({ ledger, isActive, roleLabel, onEdit, onDelete, onImport, onManageMembers, onOpenStats }: LedgerCardProps) {
  const t = useT()
  const accent = accentFor(ledger.ledger_name || '?')
  const initial = (ledger.ledger_name || '?').trim().slice(0, 1).toUpperCase()
  const { icons, defaultLedgerId, saveDefaultLedger } = useNavigationPreferences()
  const isDefault = ledger.is_member !== false && defaultLedgerId === ledger.ledger_id
  const icon = icons.get(ledger.ledger_id)
  const owner = ledger.role === 'owner'
  const editLabel = t(owner ? 'ledgers.edit' : 'navigation.ledgerIcon')
  const moreLabel = t('recon.more', { name: ledger.ledger_name })

  return (
    <div
      className={`group relative overflow-hidden rounded-[14px] border bg-card text-left shadow-sm transition-all duration-200 hover:-translate-y-0.5 hover:shadow-md ${
        isActive
          ? 'border-primary/60 shadow-md ring-2 ring-primary/20'
          : 'border-border/65 hover:border-primary/35'
      }`}
    >
      <button type="button" aria-label={`${editLabel} · ${ledger.ledger_name}`} onClick={onEdit}
        className="absolute inset-0 z-10 rounded-[inherit] focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring" />
      <div className={`absolute inset-x-0 top-0 h-1 ${accent.solid}`} />
      <div
        className="pointer-events-none absolute inset-x-0 top-1 h-px bg-gradient-to-r from-transparent via-foreground/10 to-transparent"
        aria-hidden
      />
      {/* 右下角极淡首字母水印 */}
      <span
        className={`pointer-events-none absolute -bottom-4 -right-1 select-none text-[84px] font-black leading-none opacity-[0.045] transition-transform duration-300 group-hover:scale-105 ${accent.text}`}
        aria-hidden
      >
        {initial}
      </span>

      <div
        className={`relative flex items-start gap-3 bg-gradient-to-br px-4 pb-3 pt-4 ${accent.bg}`}
      >
        <div
          className={`flex h-11 w-11 shrink-0 items-center justify-center rounded-xl text-lg font-bold text-white shadow-sm ring-1 ring-black/5 ${icon ? 'bg-background' : accent.solid}`}
          aria-hidden
        >
          {icon ? <AccountGroupIcon icon={icon} size={32} /> : initial}
        </div>
        <div className="min-w-0 flex-1">
          <div className="flex items-start justify-between gap-2">
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-1.5">
                <span className="truncate text-sm font-semibold">
                  {ledger.ledger_name || '—'}
                </span>
                {isActive ? (
                  <span className="h-2 w-2 shrink-0 rounded-full bg-primary shadow-[0_0_8px_hsl(var(--primary)/0.75)]" aria-hidden />
                ) : null}
              </div>
              <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-[10px]">
                <span className="rounded-md bg-background/80 px-1.5 py-0.5 font-mono text-muted-foreground shadow-sm">
                  {ledger.currency}
                </span>
                <span className="text-muted-foreground">·</span>
                <span className={`font-medium ${accent.text}`}>{roleLabel}</span>
                {isDefault && (
                  <span className="inline-flex items-center gap-1 rounded-md bg-primary/10 px-1.5 py-0.5 font-medium text-primary">
                    <Star className="size-2.5 fill-current" aria-hidden />
                    {t('ledgers.default')}
                  </span>
                )}
                {ledger.is_shared ? (
                  <span className="inline-flex items-center gap-0.5 rounded-md bg-primary/15 px-1.5 py-0.5 text-primary">
                    <Users className="h-2.5 w-2.5" />
                    {ledger.member_count || 1}
                  </span>
                ) : null}
              </div>
            </div>
            <div className="pointer-events-none relative z-20 flex shrink-0 items-center gap-0.5 rounded-lg border border-border/60 bg-background/80 p-0.5 shadow-sm backdrop-blur-md">
              <span aria-hidden className="inline-flex items-center gap-1 px-1.5 text-xs text-muted-foreground group-hover:text-primary">
                {owner ? (
                  <><Pencil size={13} /><span className="hidden min-[380px]:inline">{t('common.edit')}</span></>
                ) : <Image size={15} />}
              </span>
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <button type="button" aria-label={moreLabel} title={moreLabel}
                    className="pointer-events-auto inline-flex size-8 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring data-[state=open]:bg-muted">
                    <Ellipsis size={18} aria-hidden />
                  </button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end" className="min-w-36 rounded-xl p-1.5">
                  {ledger.is_member !== false && (
                    <DropdownMenuItem className="min-h-9 gap-2 rounded-lg"
                      onSelect={() => saveDefaultLedger(isDefault ? null : ledger.ledger_id)}>
                      <Star size={15} aria-hidden className={isDefault ? 'fill-current' : ''} />
                      {t(isDefault ? 'ledgers.action.clearDefault' : 'ledgers.action.setDefault')}
                    </DropdownMenuItem>
                  )}
                  <DropdownMenuItem onSelect={onManageMembers} className="min-h-9 gap-2 rounded-lg">
                    <Users size={15} aria-hidden />{t('sharedLedger.openManage')}
                  </DropdownMenuItem>
                  {ledger.is_shared && (
                    <DropdownMenuItem onSelect={onOpenStats} className="min-h-9 gap-2 rounded-lg">
                      <BarChart3 size={15} aria-hidden />{t('sharedLedger.statsOpen')}
                    </DropdownMenuItem>
                  )}
                  {owner && (
                    <DropdownMenuItem onSelect={onImport} className="min-h-9 gap-2 rounded-lg">
                      <Upload size={15} aria-hidden />{t('ledgers.action.import')}
                    </DropdownMenuItem>
                  )}
                  {owner && onDelete && (
                    <>
                      <DropdownMenuSeparator />
                      <DropdownMenuItem onSelect={onDelete}
                        className="min-h-9 gap-2 rounded-lg text-destructive focus:bg-destructive/10 focus:text-destructive">
                        <Trash2 size={15} aria-hidden />{t('ledgers.action.delete')}
                      </DropdownMenuItem>
                    </>
                  )}
                </DropdownMenuContent>
              </DropdownMenu>
            </div>
          </div>
        </div>
      </div>

      <div className="grid grid-cols-3 gap-2 border-t border-border/40 bg-card px-4 py-3">
        <div>
          <div className="text-[10px] uppercase tracking-wider text-muted-foreground">
            {t('ledgers.col.tx')}
          </div>
          <div className="mt-0.5 font-mono text-sm font-semibold tabular-nums">
            {ledger.transaction_count.toLocaleString()}
          </div>
        </div>
        <div>
          <div className="flex items-center gap-1 text-[10px] uppercase tracking-wider text-muted-foreground">
            <TrendingUp className="h-2.5 w-2.5 text-income" />
            {t('ledgers.col.income')}
          </div>
          <Amount
            value={ledger.income_total}
            currency={ledger.currency}
            size="xs"
            bold
            tone="positive" className="mt-0.5"
          />
        </div>
        <div>
          <div className="flex items-center gap-1 text-[10px] uppercase tracking-wider text-muted-foreground">
            <TrendingDown className="h-2.5 w-2.5 text-expense" />
            {t('ledgers.col.expense')}
          </div>
          <Amount
            value={ledger.expense_total}
            currency={ledger.currency}
            size="xs"
            bold
            tone="negative" className="mt-0.5"
          />
        </div>
      </div>

      <div className="flex items-end justify-between border-t border-border/40 bg-muted/20 px-4 py-2.5">
        <div>
          <div className="text-[10px] uppercase tracking-wider text-muted-foreground">
            {t('ledgers.col.balance')}
          </div>
          <Amount
            value={ledger.balance}
            currency={ledger.currency}
            size="md"
            bold
            tone={ledger.balance < 0 ? 'negative' : 'default'}
            className="mt-0.5"
          />
        </div>
        <div className="text-right text-[10px] text-muted-foreground">
          <div>{t('ledgers.col.updatedAt')}</div>
          <div className="mt-0.5 font-mono">
            {formatIsoDateTime(ledger.updated_at)}
          </div>
        </div>
      </div>
    </div>
  )
}

/**
 * 编辑/新建账本通用 dialog。`mode='create'` 隐藏 ledgerId 字段(server 自动生成),
 * `mode='edit'` 锁定 ledgerId 文案显示。币种走 CurrencySelector。
 */
interface LedgerEditDialogProps {
  open: boolean
  mode: 'create' | 'edit' | 'icon'
  currentIcon?: string
  form: LedgerForm
  onChange: (next: LedgerForm) => void
  onClose: () => void
  onSubmit: () => Promise<boolean> | boolean
  /** 编辑模式额外信息行,例如 ledger id / 创建者 / 角色。 */
  meta?: { label: string; value: string }[]
}

export function LedgerEditDialog({
  open,
  mode,
  currentIcon,
  form,
  onChange,
  onClose,
  onSubmit,
  meta,
}: LedgerEditDialogProps) {
  const t = useT()
  const { token } = useAuth()
  const [submitting, setSubmitting] = useState(false)
  const [uploading, setUploading] = useState(false)
  const icon = form.icon ?? currentIcon
  const iconOnly = mode === 'icon'
  // v30 多币种:币种选择弹窗展示各币种对账本主币种的汇率(1 该币种 ≈ x 主币种,含手动 override)。
  const rateBase = (form.currency || 'CNY').toUpperCase()
  const [ratesToBase, setRatesToBase] = useState<Record<string, number>>({})
  useEffect(() => {
    if (!open || !token || iconOnly) return
    let cancelled = false
    loadRatesToBase(token, rateBase)
      .then((m) => {
        if (!cancelled) setRatesToBase(m)
      })
      .catch(() => {})
    return () => {
      cancelled = true
    }
  }, [open, rateBase, token, iconOnly])
  const handleSubmit = async () => {
    setSubmitting(true)
    try {
      const ok = await onSubmit()
      if (ok) onClose()
    } finally {
      setSubmitting(false)
    }
  }
  return (
    <Dialog open={open} onOpenChange={(v) => !v && !submitting && onClose()}>
      <DialogContent className="flex max-h-[90dvh] max-w-md flex-col p-4 sm:p-6" aria-describedby={undefined}>
        <DialogHeader>
          <DialogTitle className="max-h-[24dvh] overflow-y-auto break-words pr-6">
            {iconOnly ? form.ledger_name : t(mode === 'create' ? 'ledgers.button.create' : 'ledgers.edit')}
          </DialogTitle>
        </DialogHeader>
        <div className="min-h-0 space-y-4 overflow-y-auto overscroll-contain p-1">
          {!iconOnly && (
            <>
              <div className="space-y-1">
                <Label htmlFor="ledger-name">{t('ledgers.field.name')}</Label>
                <Input
                  id="ledger-name"
                  placeholder={t('ledgers.placeholder.name')}
                  value={form.ledger_name}
                  onChange={(e) => onChange({ ...form, ledger_name: e.target.value })}
                />
              </div>
              <div className="space-y-1">
                <Label>{t('ledgers.field.currency')}</Label>
                <CurrencySelectorTrigger
                  value={form.currency || 'CNY'}
                  onChange={(code) => onChange({ ...form, currency: code })}
                  ratesToBase={ratesToBase}
                  rateBase={rateBase}
                />
              </div>
              <div className="space-y-1">
                <Label htmlFor="ledger-month-start-day">{t('ledgers.field.monthStartDay')}</Label>
                <select
                  id="ledger-month-start-day"
                  name="month_start_day"
                  className="h-9 w-full rounded-md border border-input bg-background px-3 text-sm"
                  value={form.month_start_day ?? 1}
                  onChange={(e) =>
                    onChange({ ...form, month_start_day: Number(e.target.value) })
                  }
                >
                  {Array.from({ length: 28 }, (_, i) => i + 1).map((d) => (
                    <option key={d} value={d}>
                      {d}
                    </option>
                  ))}
                </select>
                <p className="text-xs text-muted-foreground">
                  {t('ledgers.monthStartDay.hint')}
                </p>
              </div>
            </>
          )}
          <div className="space-y-2">
            <AccountIconPicker
              label={t('navigation.ledgerIcon')}
              value={icon}
              onChange={icon => onChange({ ...form, icon })}
              onUploading={setUploading}
              disabled={submitting}
              preview={icon ? <AccountGroupIcon icon={icon} size={32} /> : <BookOpen size={32} aria-hidden className="text-muted-foreground" />}
            />
            <p className="text-xs text-muted-foreground">{t('navigation.ledgerIconHint')}</p>
          </div>
          {meta && meta.length > 0 ? (
            <div className="space-y-1 rounded-md border border-border/50 bg-muted/30 px-3 py-2 text-xs">
              {meta.map((row) => (
                <div key={row.label} className="flex items-center justify-between gap-2">
                  <span className="text-muted-foreground">{row.label}</span>
                  <span className="truncate font-mono">{row.value}</span>
                </div>
              ))}
            </div>
          ) : null}
        </div>
        <DialogFooter>
          <Button variant="outline" disabled={submitting} onClick={onClose}>
            {t('dialog.cancel')}
          </Button>
          <Button disabled={submitting || uploading || !isValidAccountIcon(icon)} onClick={() => void handleSubmit()}>
            {mode === 'create' ? t('ledgers.button.create') : t('ledgers.button.update')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
