import { useState } from 'react'

import {
  Button,
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  useT,
} from '@beecount/ui'

import type { BackupRestore } from '@beecount/api-client'

type Props = {
  open: boolean
  onClose: () => void
  restore: BackupRestore | null
  liveProgress?: { phase: string; bytesTransferred?: number; bytesTotal?: number } | null
  /** 用户已点过「准备恢复」时的进度查看;首次触发用 onTrigger。 */
  onTrigger?: () => Promise<void>
  onCleanup?: () => Promise<void>
  onDownloadConfig?: () => Promise<void>
}

function fmtBytes(n: number | null | undefined): string {
  if (!n) return '-'
  const units = ['B', 'KB', 'MB', 'GB', 'TB']
  let v = n
  let i = 0
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024
    i++
  }
  return `${v.toFixed(v >= 100 || i === 0 ? 0 : 2)} ${units[i]}`
}

/**
 * Restore 恢复指引 dialog —— 三段式:
 * 1. 服务端准备:点「准备恢复」→ 后台下载 + 解包到隔离目录 + 实时进度
 * 2. 展示解包路径与独立校验状态。仅 SQLite 已检查通过后给出手动恢复示例。
 * 3. CLI 自助路径(折叠区,跨机器迁移用)
 */
export function BackupRestoreGuideDialog({
  open,
  onClose,
  restore,
  liveProgress,
  onTrigger,
  onCleanup,
  onDownloadConfig,
}: Props) {
  const t = useT()
  const [showCli, setShowCli] = useState(false)
  const [triggering, setTriggering] = useState(false)
  const [cleaning, setCleaning] = useState(false)

  const phase = liveProgress?.phase || restore?.phase
  const isRunning = phase === 'downloading' || phase === 'extracting' || phase === 'verifying'
  const isDone = phase === 'done'
  const isFailed = phase === 'failed'

  const path = restore?.extracted_path || '/data/restore/<run_id>/extracted'
  const checks = restore?.verification
  const checked = checks?.status === 'sqlite_checked'
  const failedCheck = checks?.status === 'failed'
  const includeAttachments = checked && checks.attachments === 'verified' && !!checks.checked_files

  // These are local paths on the server. Keep them literal in the copied example.
  const source = "'" + path.replace(/'/g, "'\\''") + "'"
  const shellScript = `(
set -eu
SOURCE=${source}
DATA=/path/to/data
test -f "$SOURCE/db.sqlite3"
test -f "$DATA/beecount.db"
# 1. 停服后保留整个原目录的独立副本，便于回退
docker compose stop beecount-cloud
BEFORE="$DATA.before-restore-$(date +%Y%m%d-%H%M%S)"
test ! -e "$BEFORE"
cp -a "$DATA" "$BEFORE"
# 2. 不要把旧数据库的日志文件用在恢复的快照上
for suffix in -wal -shm -journal; do
  if [ -e "$DATA/beecount.db$suffix" ]; then
    mv "$DATA/beecount.db$suffix" "$BEFORE/original$suffix"
  fi
done
# 3. 替换已核验的文件
cp "$SOURCE/db.sqlite3" "$DATA/beecount.db"
${includeAttachments ? 'rsync -a "$SOURCE/attachments/" "$DATA/attachments/"' : ''}
if [ -f "$SOURCE/.jwt_secret" ]; then cp "$SOURCE/.jwt_secret" "$DATA/.jwt_secret"; fi
# 4. 启动服务，核对账本、交易、附件后在 Web UI 点「清理」按钮
docker compose start beecount-cloud
)`

  const copyAll = async () => {
    try {
      await navigator.clipboard.writeText(shellScript)
    } catch {
      // ignore
    }
  }

  return (
    <Dialog open={open} onOpenChange={(v) => !v && onClose()}>
      <DialogContent className="max-w-2xl">
        <DialogHeader>
          <DialogTitle>{t('backup.restore.title')}</DialogTitle>
        </DialogHeader>
        <div className="max-h-[70vh] space-y-3 overflow-y-auto text-xs">
          {/* 状态栏 */}
          <div className="rounded-md border border-border/60 bg-muted/30 p-3">
            {!restore && !isRunning ? (
              <div>
                <p className="mb-2 text-muted-foreground">
                  {t('backup.restore.intro')}
                </p>
                <Button
                  size="sm"
                  disabled={triggering || !onTrigger}
                  onClick={async () => {
                    if (!onTrigger) return
                    setTriggering(true)
                    try {
                      await onTrigger()
                    } finally {
                      setTriggering(false)
                    }
                  }}
                >
                  {t('backup.restore.button.trigger')}
                </Button>
              </div>
            ) : null}

            {isRunning ? (
              <div>
                <div className="mb-1 flex items-center gap-2 font-medium">
                  <span className="inline-block h-2 w-2 animate-pulse rounded-full bg-blue-500" />
                  {t(`backup.restore.phase.${phase}`)}
                </div>
                {liveProgress?.bytesTotal ? (
                  <>
                    <div className="text-[11px] text-muted-foreground">
                      {fmtBytes(liveProgress.bytesTransferred)} /{' '}
                      {fmtBytes(liveProgress.bytesTotal)}
                    </div>
                    <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-blue-500/20">
                      <div
                        className="h-full bg-blue-500 transition-all"
                        style={{
                          width: `${Math.min(
                            100,
                            ((liveProgress.bytesTransferred || 0) /
                              (liveProgress.bytesTotal || 1)) *
                              100,
                          )}%`,
                        }}
                      />
                    </div>
                  </>
                ) : null}
              </div>
            ) : null}

            {isFailed ? (
              <div>
                <div className="font-medium text-red-500">
                  ✗ {t('backup.restore.failed')}
                </div>
                {restore?.error_message ? (
                  <div className="mt-1 text-[11px] text-red-500">
                    {restore.error_message}
                  </div>
                ) : null}
                <div className="mt-2 flex gap-2">
                  <Button
                    size="sm"
                    disabled={triggering || !onTrigger}
                    onClick={async () => {
                      if (!onTrigger) return
                      setTriggering(true)
                      try {
                        await onTrigger()
                      } finally {
                        setTriggering(false)
                      }
                    }}
                  >
                    {t('backup.restore.button.retry')}
                  </Button>
                </div>
              </div>
            ) : null}

            {isDone ? (
              <div>
                <div className="font-medium text-emerald-600 dark:text-emerald-400">
                  ✓ {t('backup.restore.done')}
                </div>
                <RestoreVerification verification={checks}/>
                <div className="mt-1 break-all text-[11px] text-muted-foreground">
                  {t('backup.restore.path')}:{' '}
                  <span className="font-mono">{path}</span>
                </div>
              </div>
            ) : null}
          </div>

          {/* 用户手动替换的指引 */}
          {isDone && failedCheck && onTrigger && <Button size="sm" disabled={triggering}
            onClick={async () => {
              setTriggering(true)
              try { await onTrigger() } finally { setTriggering(false) }
            }}>{t('backup.restore.button.retry')}</Button>}
          {isDone && checked && restore?.extracted_path ? (
            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <span className="font-medium">
                  {t('backup.restore.steps.title')}
                </span>
                <Button size="sm" variant="outline" onClick={() => void copyAll()}>
                  {t('backup.restore.button.copyAll')}
                </Button>
              </div>
              <pre className="overflow-x-auto rounded-md border border-border/60 bg-muted/40 p-3 font-mono text-[10px] leading-relaxed">
{shellScript}
              </pre>
              <p className="text-[11px] text-amber-600 dark:text-amber-400">
                ⚠ {t('backup.restore.warn.replace')}
              </p>
            </div>
          ) : null}

          {/* CLI 自助路径(折叠) */}
          <div className="rounded-md border border-border/40 bg-muted/20 p-2">
            <button
              type="button"
              onClick={() => setShowCli((v) => !v)}
              className="text-left text-[11px] font-medium text-muted-foreground hover:text-foreground"
            >
              {showCli ? '▼' : '▶'} {t('backup.restore.cli.title')}
            </button>
            {showCli ? (
              <div className="mt-2 space-y-2 text-[11px]">
                <p className="text-muted-foreground">
                  {t('backup.restore.cli.desc')}
                </p>
                <ol className="list-inside list-decimal space-y-1 pl-2">
                  <li>{t('backup.restore.cli.step1')}</li>
                  <li>
                    {t('backup.restore.cli.step2')}{' '}
                    {onDownloadConfig ? (
                      <Button
                        size="sm"
                        variant="outline"
                        className="ml-1 h-5 px-1.5 text-[10px]"
                        onClick={() => void onDownloadConfig()}
                      >
                        {t('backup.runs.downloadConf')}
                      </Button>
                    ) : null}
                  </li>
                  <li>{t('backup.restore.cli.step3')}</li>
                  <li>
                    {t('backup.restore.cli.step4')}
                    <pre className="mt-1 overflow-x-auto rounded bg-muted/40 p-1 font-mono text-[10px]">
                      rclone ls {restore?.source_remote_name || '<remote>'}:
                    </pre>
                  </li>
                  <li>
                    {t('backup.restore.cli.step5')}
                    <pre className="mt-1 overflow-x-auto rounded bg-muted/40 p-1 font-mono text-[10px]">
                      rclone copy{' '}
                      {restore?.source_remote_name || '<remote>'}:
                      {restore?.backup_filename || '<filename>'} ./
                    </pre>
                  </li>
                  <li>
                    {t('backup.restore.cli.step6')}
                    <pre className="mt-1 overflow-x-auto rounded bg-muted/40 p-1 font-mono text-[10px]">
                      {restore?.backup_filename?.endsWith('.zip')
                        ? `unzip ${restore.backup_filename}    # 或双击,系统弹密码框`
                        : `tar -xzf ${restore?.backup_filename || '<filename>.tar.gz'}`}
                    </pre>
                  </li>
                  <li>{t('backup.restore.cli.step7')}</li>
                </ol>
              </div>
            ) : null}
          </div>
        </div>
        <DialogFooter>
          {onCleanup ? (
            <Button
              variant="outline"
              disabled={cleaning || !restore || isRunning}
              onClick={async () => {
                setCleaning(true)
                try {
                  await onCleanup()
                } finally {
                  setCleaning(false)
                }
              }}
            >
              {t('backup.restore.button.cleanup')}
            </Button>
          ) : null}
          <Button onClick={onClose}>{t('dialog.close')}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

export function RestoreVerification({verification}: {verification: BackupRestore['verification']}) {
  const t = useT()
  if (verification?.status === 'failed') {
    const reason = verification.reason || ''
    const known = ['archive', 'schema', 'integrity', 'references', 'attachments']
    return <p role="alert" className="mt-2 text-sm font-medium text-destructive">
      {t('backup.verify.failed')} · {t('backup.verify.' + (known.includes(reason) ? reason : 'unreadable'))}
    </p>
  }
  if (verification?.status !== 'sqlite_checked') {
    return <p role="status" className="mt-2 text-amber-700 dark:text-amber-400">{t('backup.verify.unsupported')}</p>
  }
  return <div role="status" className="mt-2 space-y-1">
    <p className="font-medium">{t('backup.verify.sqlite', {
      books: verification.ledger_count ?? '—', rows: verification.entry_count ?? '—',
    })}</p>
    <p>{t('backup.verify.files.' + (verification.attachments || 'unknown'), {n: verification.checked_files ?? '—'})}</p>
    <p className="text-muted-foreground">{t('backup.verify.scope')}</p>
  </div>
}
