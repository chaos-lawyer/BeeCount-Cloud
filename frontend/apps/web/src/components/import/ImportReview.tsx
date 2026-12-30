import { transactionAmountClass } from '@beecount/web-features'
import { useState } from 'react'
import { Button, Input, useT } from '@beecount/ui'
import type { ImportStats, ImportSummary, PreviewImportOptions } from '@beecount/api-client'

export function canImport(stats: ImportStats) {
  return stats.parse_errors_total === 0 && stats.create_count > 0 &&
    stats.review_count === 0 && stats.missing_rates.length === 0
}

interface Props {
  summary: ImportSummary
  disabled: boolean
  onRatesDirty?: (dirty: boolean) => void
  onApply: (patch: PreviewImportOptions) => Promise<void>
}

export function ImportReview({ summary, disabled, onApply, onRatesDirty }: Props) {
  const t = useT()
  const { stats, review_transactions: reviews = [] } = summary
  const [rates, setRates] = useState<Record<string, string>>(summary.rates ?? {})
  const units = [...new Set([...Object.keys(summary.rates ?? {}), ...(stats.missing_rates ?? [])])]
  if (!reviews.length && !units.length) return null
  return (
    <section className="space-y-3 rounded-lg border border-border p-4 text-sm">
      {units.length > 0 && (
        <form className="space-y-2" onSubmit={(event) => {
          event.preventDefault()
          void onApply({ rates })
        }}>
          <p>{t('import.plan.ratesHint', { base: stats.base_currency })}</p>
          {units.map((unit) => (
            <label key={unit} className="flex items-center gap-2">
              1 {unit} =
              <Input
                className="w-32" type="number" min="0.000000000001" step="any" required
                value={rates[unit] ?? ''} disabled={disabled}
                onChange={(event) => {
                  const next = { ...rates, [unit]: event.target.value }
                  setRates(next)
                  onRatesDirty?.(units.some(key => next[key] !== summary.rates?.[key]))
                }}
              />
              {stats.base_currency}
              {summary.rates?.[unit] && <span className="text-muted-foreground">
                {t('import.plan.applied', { rate: summary.rates[unit] })}
              </span>}
            </label>
          ))}
          <Button size="sm" type="submit" disabled={disabled}>{t('import.mapping.applyAndPreview')}</Button>
        </form>
      )}
      {reviews.length > 0 && (
        <>
          <p>{t('import.plan.similarHint')}</p>
          <ul className="max-h-72 divide-y overflow-auto">
            {reviews.map((tx) => (
              <li key={tx.source_row_number} className="flex flex-wrap items-center justify-between gap-2 py-2">
                <div>
                  <p className="font-medium">
                    L{tx.source_row_number} · <span className={transactionAmountClass(tx)}>{tx.amount} {tx.currency_code}</span> · {tx.account_name ||
                      [tx.from_account_name, tx.to_account_name].filter(Boolean).join(' → ')}
                  </p>
                  <p className="text-xs">{[
                    tx.has_time === false ? new Date(tx.happened_at).toLocaleDateString() : new Date(tx.happened_at).toLocaleString(),
                    tx.source, tx.order_id, tx.category_name, tx.note,
                  ].filter(Boolean).join(' · ')}</p>
                  <p className="text-xs text-muted-foreground">
                    {tx.matched_row ? `L${tx.matched_row}` : t('import.plan.existing')} · {tx.matched_description || '—'}
                  </p>
                </div>
                <div className="flex gap-2">
                  {(['create', 'skip'] as const).map((choice) => (
                    <Button
                      key={choice} size="sm" disabled={disabled}
                      aria-pressed={choice === tx.action}
                      variant={choice === tx.action ? 'default' : 'outline'}
                      onClick={() => void onApply({ decisions: { [tx.source_row_number]: choice } })}
                    >{t(choice === 'create' ? 'import.plan.keep' : 'import.plan.skip')}</Button>
                  ))}
                </div>
              </li>
            ))}
          </ul>
        </>
      )}
    </section>
  )
}
