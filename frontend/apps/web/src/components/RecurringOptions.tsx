import { useState } from 'react'
import { type RuleConfig } from '@beecount/api-client'
import { Input, useT } from '@beecount/ui'

const presets = [0, 1, 3, 7]

export function RecurringOptions({ rule, edit }: {
  rule: RuleConfig
  edit: (changes: Partial<RuleConfig>) => void
}) {
  const t = useT()
  const mode = rule.execution_mode ?? 'auto'
  const days = rule.reminder_days
  const [custom, setCustom] = useState(days != null && !presets.includes(days))
  return <div className="col-span-2 space-y-3 rounded-xl border p-3">
    <fieldset className="min-w-0">
      <legend className="mb-2 text-sm font-medium">{t('recurring.mode')}</legend>
      <div className="grid grid-cols-3 gap-1 rounded-lg bg-muted p-1">
        {(['auto', 'confirm', 'remind'] as const).map(value =>
          <label key={value} className="flex min-w-0 cursor-pointer">
            <input className="peer sr-only" type="radio" name="execution_mode" value={value}
              checked={value === mode}
              onChange={() => edit({execution_mode: value, ...(value === 'remind' && { notify_after: false })})} />
            <span className="flex min-h-9 flex-1 items-center justify-center rounded-md px-1 text-center text-xs font-medium text-muted-foreground transition-colors peer-checked:bg-background peer-checked:text-foreground peer-checked:shadow-sm peer-focus-visible:ring-2 peer-focus-visible:ring-ring sm:text-sm">
              {t('recurring.mode.' + value)}
            </span>
          </label>)}
      </div>
      <p className="mt-2 text-xs leading-relaxed text-muted-foreground">{t('recurring.hint.' + mode)}</p>
    </fieldset>
    <div className="flex flex-wrap items-end gap-3">
      <label className="grid min-w-0 flex-1 gap-1.5 text-sm font-medium">
        {t('recurring.advance')}
        <select className="h-10 min-w-0 rounded-md border border-input bg-background px-2 text-sm"
          value={custom ? 'custom' : days ?? 'off'}
          onChange={e => {
            const value = e.target.value
            setCustom(value === 'custom')
            edit({reminder_days: value === 'off' ? null : value === 'custom' ? days ?? 2 : Number(value)})
          }}>
          <option value="off">{t('recurring.advanceOff')}</option>
          {presets.map(n => <option key={n} value={n}>{n === 0 ? t('recurring.sameDay') : t('recurring.before', { n })}</option>)}
          <option value="custom">{t('recurring.custom')}</option>
        </select>
      </label>
      {custom && <label className="grid gap-1.5 text-sm font-medium">
        {t('recurring.days')}
        <Input className="w-28" type="number" required min={0} max={365} step={1} value={days ?? ''}
          onChange={e => edit({reminder_days: e.target.value === '' ? null : Number(e.target.value)})} />
      </label>}
    </div>
    {mode === 'auto' && days === 0 && <p className="text-xs leading-relaxed text-muted-foreground">
      {t('recurring.midnightHint')}
    </p>}
    {mode !== 'remind' && <label className="flex min-h-8 cursor-pointer items-center gap-2 text-sm">
      <input className="size-4 accent-primary" type="checkbox" checked={!!rule.notify_after}
        onChange={e => edit({notify_after:e.target.checked})} />
      {t('recurring.notifyAfter')}
    </label>}
  </div>
}
