import type { ReactNode } from 'react'
import { CircleAlert, CreditCard, Info } from 'lucide-react'
import { Dialog, DialogContent, DialogTitle, useLocale, useT } from '@beecount/ui'
import { accountBrandIconUrl, bankBrandLabel, resolveAccountBrand } from '@beecount/web-features'
import type { StatementSummary, StatementLine, StatementTx } from '@beecount/api-client'
import { minor } from './reviewModel'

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
  const bank = resolveAccountBrand('credit_card', data.bank, data.bank_code)
  return <div className="flex min-w-0 items-center gap-3">
    <span className="grid h-11 w-11 shrink-0 place-items-center rounded-full border bg-white text-zinc-600">
      {bank ? <img width="32" height="32" alt="" src={accountBrandIconUrl(bank.key)}/> : <CreditCard/>}
    </span>
    <div className="text-left">
      <h2 className="text-base font-semibold">{bank ? bankBrandLabel(bank, locale) : data.bank}
        {' · '}{t('recon.month', { month: data.period_end.slice(0, 7) })}</h2>
      <div className="mt-1 text-xs text-muted-foreground">{data.period_start} – {data.period_end} · {data.currency}</div>
    </div>
  </div>
}

export function LineInfo({ line }: { line: StatementLine }) {
  const t = useT()
  return <div className="rc-line">
    <div><strong>{line.description}</strong>
      <p>{line.date || line.posted} · {t('recon.kind.' + line.kind)} · {t('recon.tail', { n: line.last4 })}</p>
    </div>
    <strong className="rc-money">{minor(-line.amount_minor, 'CNY', true)}</strong>
  </div>
}

export function TxInfo({ tx }: { tx: StatementTx }) {
  const t = useT()
  return <div className="rc-line">
    <div className="min-w-0">
      <strong>{tx.note || tx.category_name || t('recon.kind.' + tx.type)}</strong>
      <p>{[tx.date + ' ' + (tx.time || ''), [tx.from_account_name, tx.account_name].filter(Boolean).join(' → '), tx.category_name].filter(Boolean).join(' · ')}</p>
    </div>
    <strong className="rc-money">{minor(tx.amount_minor * (tx.type === 'expense' ? -1 : 1), 'CNY', true)}</strong>
  </div>
}

export function NoteDiff({ before, after }: { before?: string | null; after: string | null }) {
  const t = useT()
  return <div className="rc-diff">
    {before !== undefined && <>{before || t('recon.blank')} → </>}
    <strong>{after || t('recon.blank')}</strong>
  </div>
}
