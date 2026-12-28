import { useState } from 'react'
import { ArrowDown, ArrowUp, ArrowUpDown, CalendarDays, ChevronDown, X } from 'lucide-react'
import { useT } from '@beecount/ui'
import { Modal } from './Shared'
import { emptyRange, invalidRange, type DateOrder, type DateRange, type InboxDate, type LineDate } from './dateFilter'

type Field = InboxDate | LineDate

export function useDates<F extends Field>(fields: readonly F[], transactionTime = false) {
  const [field, setField] = useState<F>(fields[0])
  const [range, setRange] = useState(emptyRange)
  const [order, setOrder] = useState<DateOrder>('desc')
  function apply(next: F, value: DateRange) {
    if (next !== field) setOrder('desc')
    setField(next)
    setRange(value)
  }
  function sort(next: F) {
    if (next === field) setOrder(order === 'desc' ? 'asc' : 'desc')
    else apply(next, { ...range, fromTime: '', toTime: '' })
  }
  return { fields, field, order, range, transactionTime, clear: () => setRange(emptyRange), active: !!(range.from || range.to), apply, sort }
}

type Dates<F extends Field> = ReturnType<typeof useDates<F>>

export function DateHeading<F extends Field>({ dates, field }: { dates: Dates<F>; field: F }) {
  const t = useT()
  const active = field === dates.field
  const Icon = !active ? ArrowUpDown : dates.order === 'desc' ? ArrowDown : ArrowUp
  const label = t('recon.dates.' + field)
  const action = t(active && dates.order === 'desc' ? 'recon.dates.asc' : 'recon.dates.desc')
  return <button type="button" className="rc-sort" data-order={active ? dates.order : undefined}
    aria-label={active ? label + ' · ' + t('recon.dates.' + dates.order) : label}
    title={action} onClick={() => dates.sort(field)}>
    {label}<Icon size={14} aria-hidden/>
  </button>
}

function DateDialog<F extends Field>({ dates, close }: { dates: Dates<F>; close: () => void }) {
  const t = useT()
  const [field, setField] = useState(dates.field)
  const [range, setRange] = useState(dates.range)
  const withSeconds = field === 'date' && dates.transactionTime
  const timed = field === 'uploaded_at' || withSeconds
  const invalid = invalidRange(range)
  function boundary(key: 'from' | 'to') {
    const clock = key === 'from' ? 'fromTime' : 'toTime'
    return <div className="rc-date-bound">
      <label className="rc-field">{t(key === 'from' ? 'shell.filter.dateFrom' : 'shell.filter.dateTo')}
        <input type="date" value={range[key]} onChange={e => {
          const day = e.target.value
          setRange({ ...range, [key]: day, [clock]: day ? range[clock] : '' })
        }}/>
      </label>
      {timed && <label className="rc-field">{t('recon.dates.' + clock)}
        <input type="time" value={range[clock]} disabled={!range[key]} step={withSeconds ? 1 : 60}
          onChange={e => {
            const value = e.target.value
            setRange({ ...range, [clock]: withSeconds && value.length === 5 ? value + ':00' : value })
          }}/>
      </label>}
    </div>
  }
  return <Modal title={t('recon.dates.range')} close={close} error={invalid ? t('recon.dates.invalid') : undefined}
    footer={<>
      <button className="rc-link order-first mr-auto" onClick={() => setRange(emptyRange)}>{t('recon.dates.reset')}</button>
      <button className="rc-btn rc-primary" disabled={invalid} onClick={() => { dates.apply(field, range); close() }}>
        {t('common.confirm')}
      </button>
    </>}>
    <div className="rc-tabs">
      {dates.fields.map(key => <button key={key} className="rc-btn" aria-pressed={key === field}
        onClick={() => {
          if (field !== key) setRange({ ...range, fromTime: '', toTime: '' })
          setField(key)
        }}>{t('recon.dates.' + key)}</button>)}
    </div>
    <div className={'rc-date-fields' + (timed ? ' rc-timed' : '')}>
      {boundary('from')}
      {boundary('to')}
    </div>
    <p className="text-xs text-muted-foreground">{t('recon.dates.hint.' + (withSeconds ? 'time' : field))}</p>
  </Modal>
}

export function DateControls<F extends Field>({ dates }: { dates: Dates<F> }) {
  const t = useT()
  const [open, setOpen] = useState(false)
  const { active, field, range } = dates
  const start = [range.from, range.fromTime].filter(Boolean).join(' ')
  const end = [range.to, range.toTime].filter(Boolean).join(' ')
  const period = start === end ? start : [start || '…', end || '…'].join(' – ')
  const fieldLabel = t('recon.dates.' + field)
  const prompt = field === dates.fields[0] ? t('recon.dates.range') : fieldLabel
  const Icon = dates.order === 'desc' ? ArrowDown : ArrowUp
  return <div className="rc-date-tools">
    <button type="button" className={'rc-btn rc-period' + (active ? ' rc-soft' : '')}
      aria-haspopup="dialog" aria-expanded={open} onClick={() => setOpen(true)}>
      <CalendarDays size={14}/><span>{active ? fieldLabel + ' · ' + period : prompt}</span>
      <ChevronDown size={13}/>
    </button>
    {active && <button className="rc-icon" aria-label={t('recon.dates.reset')} title={t('recon.dates.reset')}
      onClick={dates.clear}><X size={15}/></button>}
    <button type="button" className="rc-btn rc-order" onClick={() => dates.sort(field)}>
      <Icon size={14}/>{t('recon.dates.' + dates.order)}
    </button>
    {open && <DateDialog dates={dates} close={() => setOpen(false)}/>}
  </div>
}
