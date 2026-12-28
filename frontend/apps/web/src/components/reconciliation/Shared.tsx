import type { ReactNode } from 'react'
import { CircleAlert, CreditCard, FileSpreadsheet, Info, Mail } from 'lucide-react'
import { Dialog, DialogContent, DialogTitle, useLocale, useT } from '@beecount/ui'
import { AccountIcon, bankBrandLabel, resolveAccountBrand } from '@beecount/web-features'
import type { StatementSummary, StatementLine, StatementMailbox, StatementTx } from '@beecount/api-client'
import { bindingKey, minor } from './reviewModel'

export function MailboxLine({ mailbox, busy, check }: {
  mailbox?: StatementMailbox; busy: boolean; check: () => void
}) {
  const { t, locale } = useLocale()
  if (!mailbox?.enabled) return null
  const state = busy ? 'checking' : mailbox.state
  const time = mailbox.last_checked_at && new Date(mailbox.last_checked_at).toLocaleString(locale, {
    dateStyle: 'short', timeStyle: 'short', timeZone: 'Asia/Shanghai',
  })
  return <div className="mb-3 flex flex-wrap items-center gap-x-3 gap-y-2 rounded-lg bg-muted/40 px-3 py-2 text-xs">
    <span className="flex items-center gap-1 font-medium"><Mail size={14}/>{t('recon.mail.title')}</span>
    <span role="status" className={state === 'ok' ? 'rc-success' : state.endsWith('error') ? 'text-destructive' : ''}>
      {t('recon.mail.' + state, { n: mailbox.added })}
    </span>
    <span className="text-muted-foreground">{t('recon.mail.last', { time: time || '—' })}</span>
    <span>{t('recon.mail.skipped', { n: mailbox.skipped })}{mailbox.skipped > 0 && t('recon.mail.manual')}</span>
    <button className="rc-btn ml-auto" disabled={state === 'checking'} onClick={check}>{t('recon.mail.check')}</button>
  </div>
}

export function Modal({ title, children, close, footer, busy, error }: {
  title: string; children: ReactNode; close: () => void; footer?: ReactNode; busy?: boolean; error?: string
}) {
  const t = useT()
  return <Dialog open onOpenChange={open => { if (!open && !busy) close() }}>
    <DialogContent className="rc rc-modal" aria-describedby={undefined} showCloseButton={!busy}>
      <DialogTitle className="border-b px-5 py-4 pr-10">{title}</DialogTitle>
      <div className="min-h-0 space-y-3 overflow-y-auto p-5">{children}</div>
      <div className="space-y-2 border-t p-3">
        {error && <Hint warn>{error}</Hint>}
        <div className="flex flex-wrap justify-end gap-2">
          <button className="rc-btn" onClick={close} disabled={busy}>{t(footer ? 'common.cancel' : 'common.close')}</button>
          {footer}
        </div>
      </div>
    </DialogContent>
  </Dialog>
}

export function Hint({ children, warn }: { children: ReactNode; warn?: boolean }) {
  const Icon = warn ? CircleAlert : Info
  return <div className={'rc-hint ' + (warn ? 'rc-red' : 'rc-blue')} role={warn ? 'alert' : undefined}>
    <Icon size={16}/><div>{children}</div>
  </div>
}

export function Bank({ data }: { data: StatementSummary }) {
  const { locale, t } = useLocale()
  const table = data.format === 'table'
  const bank = resolveAccountBrand(table ? data.bank_code : 'credit_card', data.bank, data.bank_code)
  const name = table && data.bank_code === 'generic' ? t('recon.table.generic') :
    bank ? bankBrandLabel(bank, locale) : data.bank
  return <div className="flex min-w-0 items-center gap-3">
    <span className="grid h-11 w-11 shrink-0 place-items-center rounded-full border bg-white text-zinc-600">
      {bank ? <AccountIcon type="other" brandIcon={bank.key} size={32}/> :
        table ? <FileSpreadsheet/> : <CreditCard/>}
    </span>
    <div className="min-w-0 text-left">
      <h2 className="text-base font-semibold">{name}
        {!table && ' · ' + t('recon.month', { month: data.period_end.slice(0, 7) })}</h2>
      <div className="mt-1 text-xs text-muted-foreground">{data.period_start} – {data.period_end} · {data.currency}</div>
    </div>
  </div>
}

export function SourceLabel({ line, table }: { line: StatementLine; table: boolean }) {
  const t = useT()
  const binding = bindingKey(line)
  const kind = table && !line.included ? 'recon.table.referenceKind' : 'recon.kind.' + line.kind
  return <>{t(kind)}{binding && ' · ' + (table ? binding : t('recon.tail', { n: binding }))}</>
}

export function LineInfo({ line, table }: { line: StatementLine; table: boolean }) {
  const t = useT()
  const dates = [
    line.date && [t('recon.dates.date'), line.date, line.time].filter(Boolean).join(' '),
    line.posted !== line.date && t('recon.posted', { date: line.posted }),
  ].filter(Boolean).join(' · ')
  return <div className="rc-line">
    <div><strong>{line.description}</strong>
      <p>{dates} · <SourceLabel line={line} table={table}/></p>
    </div>
    <strong className="rc-money">{minor(-line.amount_minor, 'CNY', true)}</strong>
  </div>
}

export function TxInfo({ tx, transferOut = false }: { tx: StatementTx; transferOut?: boolean }) {
  const t = useT()
  return <div className="rc-line">
    <div className="min-w-0">
      <strong>{tx.note || tx.category_name || t('recon.kind.' + tx.type)}</strong>
      <p>{[tx.date + ' ' + (tx.time || ''), [tx.from_account_name, tx.account_name].filter(Boolean).join(' → '), tx.category_name].filter(Boolean).join(' · ')}</p>
    </div>
    <strong className="rc-money">{minor(tx.amount_minor * (tx.type === 'expense' || transferOut ? -1 : 1), 'CNY', true)}</strong>
  </div>
}

export function NoteDiff({ before, after }: { before?: string | null; after: string | null }) {
  const t = useT()
  return <div className="rc-diff">
    {before !== undefined && <>{before || t('recon.blank')} → </>}
    <strong>{after || t('recon.blank')}</strong>
  </div>
}
