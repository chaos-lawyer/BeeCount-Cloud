import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  useT,
} from '@beecount/ui'

interface Props {
  open: boolean
  onOpenChange: (open: boolean) => void
}

export function AboutDialog({ open, onOpenChange }: Props) {
  const t = useT()
  const currentVersion =
    (import.meta.env.VITE_APP_VERSION as string | undefined)?.trim() || null

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>{t('about.title')}</DialogTitle>
        </DialogHeader>

        <div className="flex items-center justify-between rounded-xl border border-border/60 bg-muted/30 px-4 py-3.5">
          <span className="text-xs uppercase tracking-wider text-muted-foreground">
            {t('changelog.currentVersion')}
          </span>
          <span className="font-mono text-sm font-semibold">
            {currentVersion || 'dev'}
          </span>
        </div>
      </DialogContent>
    </Dialog>
  )
}
