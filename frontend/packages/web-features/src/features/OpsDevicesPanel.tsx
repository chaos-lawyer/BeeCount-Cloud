import { Trash2 } from 'lucide-react'
import { useMemo, useState } from 'react'

import {
  Badge,
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  useT
} from '@beecount/ui'

import type { AdminDevice } from '@beecount/api-client'

import { formatIsoDateTimeLocal } from '../format'

// 根据 platform 选一个图标 + 语义色。
function deviceIcon(row: AdminDevice): { glyph: string; color: string } {
  const platform = (row.platform || '').toLowerCase()
  if (platform === 'web') return { glyph: '🌐', color: '#3b82f6' }
  if (platform === 'ios') return { glyph: '📱', color: '#8b5cf6' }
  if (platform === 'android') return { glyph: '🤖', color: '#22c55e' }
  if (platform === 'macos' || platform === 'darwin') return { glyph: '💻', color: '#64748b' }
  if (platform === 'windows') return { glyph: '🪟', color: '#06b6d4' }
  return { glyph: '📟', color: '#94a3b8' }
}

// 相对时间。用闭包形式接受 i18n t() 做 lookup,这样组件切语言时自动跟随。
type TFn = (key: string) => string
function makeTimeAgo(t: TFn) {
  return (iso: string): string => {
    const ts = Date.parse(iso)
    if (!Number.isFinite(ts)) return '-'
    const diffSec = (Date.now() - ts) / 1000
    if (diffSec < 60) return t('time.justNow')
    if (diffSec < 3600) return `${Math.floor(diffSec / 60)}${t('time.minutesAgo')}`
    if (diffSec < 86400) return `${Math.floor(diffSec / 3600)}${t('time.hoursAgo')}`
    if (diffSec < 86400 * 30) return `${Math.floor(diffSec / 86400)}${t('time.daysAgo')}`
    if (diffSec < 86400 * 365) return `${Math.floor(diffSec / 86400 / 30)}${t('time.monthsAgo')}`
    return `${Math.floor(diffSec / 86400 / 365)}${t('time.yearsAgo')}`
  }
}

type OpsDevicesPanelProps = {
  rows: AdminDevice[]
  sessionUserId?: string | null
  onRemove?: (device: AdminDevice) => Promise<boolean>
  onReload: () => void
  recommendedAppVersion?: string | null
}

function _parseSemver(raw: string | null | undefined): [number, number, number] | null {
  if (!raw) return null
  const match = raw.trim().match(/^v?(\d+)\.(\d+)\.(\d+)(?:$|[+\-\s(])/i)
  if (!match) return null
  return [Number(match[1]), Number(match[2]), Number(match[3])]
}

function _isOutdatedMobileApp(
  row: AdminDevice,
  recommendedAppVersion?: string | null
): boolean {
  if ((row.platform || '').trim().toLowerCase() === 'web') return false
  const cur = _parseSemver(row.app_version)
  const rec = _parseSemver(recommendedAppVersion)
  if (!cur || !rec) return false
  for (let i = 0; i < 3; i += 1) {
    if (cur[i] !== rec[i]) return cur[i] < rec[i]
  }
  return false
}

type DeviceRow = AdminDevice & {
  sessions: AdminDevice[]
}

function _normalizeFingerprintPart(value: string | null): string {
  return (value || '').trim().toLowerCase() || '__empty__'
}

function _deviceFingerprint(row: AdminDevice): string {
  return JSON.stringify([
    row.user_id,
    _normalizeFingerprintPart(row.name),
    _normalizeFingerprintPart(row.platform),
    _normalizeFingerprintPart(row.device_model),
    _normalizeFingerprintPart(row.os_version),
    _normalizeFingerprintPart(row.app_version),
  ])
}

function _safeTimestamp(value: string): number {
  const ts = Date.parse(value)
  return Number.isFinite(ts) ? ts : 0
}

export function OpsDevicesPanel({
  rows,
  sessionUserId,
  onRemove,
  onReload,
  recommendedAppVersion,
}: OpsDevicesPanelProps) {
  const t = useT()
  const timeAgo = useMemo(() => makeTimeAgo(t), [t])
  const [target, setTarget] = useState<DeviceRow | null>(null)
  const [showAllSessions, setShowAllSessions] = useState(false)

  const dedupedRows = useMemo<DeviceRow[]>(() => {
    const grouped = new Map<string, AdminDevice[]>()
    for (const row of rows) {
      const key = _deviceFingerprint(row)
      const bucket = grouped.get(key)
      if (bucket) {
        bucket.push(row)
      } else {
        grouped.set(key, [row])
      }
    }

    const out: DeviceRow[] = []
    for (const bucket of grouped.values()) {
      bucket.sort((a, b) => _safeTimestamp(b.last_seen_at) - _safeTimestamp(a.last_seen_at))
      const primary = bucket[0]
      out.push({
        ...primary,
        sessions: bucket,
      })
    }
    out.sort((a, b) => _safeTimestamp(b.last_seen_at) - _safeTimestamp(a.last_seen_at))
    return out
  }, [rows])

  const visibleRows = useMemo<DeviceRow[]>(
    () => (showAllSessions ? rows.map((row) => ({ ...row, sessions: [row] })) : dedupedRows),
    [showAllSessions, rows, dedupedRows]
  )

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-base font-semibold">{t('ops.devices.title')}</h2>
        <div className="flex items-center gap-2">
          <Button
            size="sm"
            variant={showAllSessions ? 'outline' : 'default'}
            onClick={() => setShowAllSessions(false)}
          >
            {t('ops.devices.view.deduped')}
          </Button>
          <Button
            size="sm"
            variant={showAllSessions ? 'default' : 'outline'}
            onClick={() => setShowAllSessions(true)}
          >
            {t('ops.devices.view.allSessions')}
          </Button>
          <Button size="sm" variant="outline" onClick={onReload}>
            {t('shell.refresh')}
          </Button>
        </div>
      </div>

      {visibleRows.length === 0 ? (
        <div className="py-10 text-center text-sm text-muted-foreground">{t('table.empty')}</div>
      ) : (
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
          {visibleRows.map((row) => {
                const { glyph, color } = deviceIcon(row)
                const current = row.sessions.some(item => item.is_current)
                const canRemove = onRemove && sessionUserId && row.user_id === sessionUserId &&
                  row.sessions.some(item => item.is_current === false)
                return (
                  <div
                    key={row.id}
                    className="relative overflow-hidden rounded-xl border border-border/60 bg-card p-4 transition-shadow hover:shadow-md"
                    style={{ borderLeftColor: color, borderLeftWidth: 3 }}
                  >
                    <div
                      className="pointer-events-none absolute -right-10 -top-10 h-24 w-24 rounded-full blur-3xl"
                      style={{ background: color, opacity: 0.1 }}
                      aria-hidden
                    />
                    <div className="relative flex h-full flex-col gap-3">
                      <div className="flex items-start gap-3">
                        <div
                          className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl text-xl"
                          style={{ background: `${color}20` }}
                        >
                          {glyph}
                        </div>
                        <div className="min-w-0 flex-1">
                          <div className="truncate text-sm font-semibold">
                            {row.name || (row.device_model || row.platform || t('ops.device.unknownName'))}
                          </div>
                          <div className="truncate text-[11px] text-muted-foreground">
                            {row.user_email || row.user_id}
                          </div>
                        </div>
                        <Badge
                          variant={row.is_online ? 'default' : 'secondary'}
                          className="shrink-0 text-[10px]"
                        >
                          {row.is_online ? t('ops.devices.online') : t('ops.devices.offline')}
                        </Badge>
                      </div>

                      <div className="grid grid-cols-2 gap-2 text-[11px]">
                        <div className="rounded-md bg-muted/30 px-2 py-1">
                          <div className="text-muted-foreground">{t('ops.device.header.platform')}</div>
                          <div className="font-medium">{row.platform || '-'}</div>
                        </div>
                        <div className="rounded-md bg-muted/30 px-2 py-1">
                          <div className="text-muted-foreground">{t('ops.device.header.version')}</div>
                          <div className="flex flex-wrap items-center gap-1 font-medium">
                            <span>{row.app_version || '-'}</span>
                            {_isOutdatedMobileApp(row, recommendedAppVersion) ? (
                              <Badge
                                variant="secondary"
                                className="bg-amber-500/15 px-1.5 py-0 text-[10px] font-medium text-amber-700 dark:text-amber-300"
                              >
                                {t('ops.device.outdatedApp')}
                              </Badge>
                            ) : null}
                          </div>
                        </div>
                        <div className="rounded-md bg-muted/30 px-2 py-1">
                          <div className="text-muted-foreground">{t('ops.device.header.device')}</div>
                          <div className="truncate font-medium">{row.device_model || '-'}</div>
                        </div>
                        <div className="rounded-md bg-muted/30 px-2 py-1">
                          <div className="text-muted-foreground">{t('ops.device.header.os')}</div>
                          <div className="truncate font-medium">{row.os_version || '-'}</div>
                        </div>
                      </div>

                      <div className="flex-1 space-y-1 text-[11px] text-muted-foreground">
                        <div className="flex items-center justify-between gap-2">
                          <span>{t('ops.device.header.lastSeen')}</span>
                          <span
                            className="font-medium text-foreground"
                            title={formatIsoDateTimeLocal(row.last_seen_at)}
                          >
                            {timeAgo(row.last_seen_at)}
                          </span>
                        </div>
                        <div className="flex items-center justify-between gap-2">
                          <span>{t('ops.device.header.firstSeen')}</span>
                          <span title={formatIsoDateTimeLocal(row.created_at)}>
                            {timeAgo(row.created_at)}
                          </span>
                        </div>
                        {row.last_ip ? (
                          <div className="flex items-center justify-between gap-2">
                            <span>IP</span>
                            <span className="font-mono text-[10px]">{row.last_ip}</span>
                          </div>
                        ) : null}
                        {showAllSessions && (
                          <div className="flex items-center justify-between gap-2">
                            <span>ID</span>
                            <span className="font-mono text-[10px]" title={row.id}>{row.id.slice(-8)}</span>
                          </div>
                        )}
                        {!showAllSessions && row.sessions.length > 1 ? (
                          <div className="flex items-center justify-between gap-2">
                            <span>{t('ops.device.header.sessions')}</span>
                            <Badge variant="secondary" className="text-[10px]">
                              {t('ops.devices.sessionCount', { count: row.sessions.length })}
                            </Badge>
                          </div>
                        ) : null}
                      </div>
                      {(current || canRemove) && (
                        <div className="flex min-h-9 flex-wrap items-center gap-1 border-t border-border/60 pt-2">
                          {current && <Badge variant="secondary">{t('ops.devices.current')}</Badge>}
                          {canRemove && (
                            <Button
                              variant="ghost"
                              size="sm"
                              className="ml-auto h-8 gap-1.5 px-2 text-xs text-destructive hover:bg-destructive/10 hover:text-destructive"
                              onClick={() => setTarget(row)}
                            >
                              <Trash2 className="h-3.5 w-3.5" aria-hidden />
                              {t(row.sessions.length > 1 ? 'ops.devices.removeSession' : 'ops.devices.remove')}
                            </Button>
                          )}
                        </div>
                      )}
                    </div>
                  </div>
                )
              })}
        </div>
      )}
      {target && onRemove && (
        <RemoveDeviceDialog row={target} onRemove={onRemove} onClose={() => setTarget(null)} />
      )}
    </div>
  )
}

function RemoveDeviceDialog({ row, onRemove, onClose }: {
  row: DeviceRow
  onRemove: (device: AdminDevice) => Promise<boolean>
  onClose: () => void
}) {
  const t = useT()
  const grouped = row.sessions.length > 1
  const [selectedId, setSelectedId] = useState(grouped ? '' : row.id)
  const [busy, setBusy] = useState(false)
  const selected = row.sessions.find(item => item.id === selectedId && item.is_current === false)

  async function confirm() {
    if (!selected || busy) return
    setBusy(true)
    if (await onRemove(selected)) onClose()
    else setBusy(false)
  }

  return (
    <Dialog open onOpenChange={open => { if (!open && !busy) onClose() }}>
      <DialogContent className="max-h-[90dvh] max-w-md overflow-y-auto" showCloseButton={!busy}>
        <DialogHeader className="pr-5">
          <DialogTitle className="break-words">
            {t('ops.devices.confirmRemove', { name: row.name || row.device_model || row.platform || t('ops.device.unknownName') })}
          </DialogTitle>
          <DialogDescription>{t('ops.devices.removeHint')}</DialogDescription>
        </DialogHeader>
        <fieldset className="min-w-0 space-y-2" disabled={busy}>
          {grouped && <legend className="text-sm font-medium">{t('ops.devices.chooseSession')}</legend>}
          <div className="max-h-[40dvh] space-y-2 overflow-y-auto">
            {row.sessions.map(item => (
              <label
                key={item.id}
                className="flex items-center gap-3 rounded-lg border p-3 text-xs has-[:checked]:border-primary has-[:disabled]:bg-muted/50"
              >
                {grouped && (
                  <input
                    type="radio"
                    name="device-session"
                    disabled={item.is_current !== false}
                    checked={selectedId === item.id}
                    onChange={() => setSelectedId(item.id)}
                  />
                )}
                <span className="min-w-0 space-y-1">
                  <span className="block">{t('ops.device.header.lastSeen')} · {formatIsoDateTimeLocal(item.last_seen_at)}</span>
                  <span className="block break-all font-mono text-muted-foreground">
                    {item.last_ip && `${item.last_ip} · `}ID {item.id.slice(-8)}
                  </span>
                </span>
                {item.is_current && <Badge className="shrink-0" variant="secondary">{t('ops.devices.current')}</Badge>}
              </label>
            ))}
          </div>
        </fieldset>
        <DialogFooter>
          <Button variant="outline" disabled={busy} onClick={onClose}>{t('common.cancel')}</Button>
          <Button variant="destructive" disabled={!selected || busy} onClick={() => void confirm()}>
            {t(busy ? 'ops.devices.removing' : 'common.delete')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
