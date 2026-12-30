import { useEffect, useRef, useState } from 'react'
import { ChevronDown, ChevronLeft, ChevronRight } from 'lucide-react'

import {
  Button, Dialog, DialogContent, DialogHeader, DialogTitle, DialogTrigger, useLocale,
} from '@beecount/ui'

type Scope = 'month' | 'year' | 'all'

interface Props {
  scope: Scope
  period: string
  latest: string
  onChange: (scope: Scope, period: string) => void
}

const earliest = '2000-01'

function monthKey(year: number, month: number) {
  return year + '-' + String(month).padStart(2, '0')
}

// Periods are ledger labels, not UTC dates. Keep the selected month when
// stepping years unless that would place it in a future billing period.
export function adjacentOverviewPeriod(scope: Scope, period: string, latest: string, delta: -1 | 1) {
  if (scope === 'all') return period
  const [year, month] = period.split('-').map(Number)
  if (scope === 'year') {
    const next = year + delta
    if (next < 2000 || next > Number(latest.slice(0, 4))) return period
    const value = monthKey(next, month)
    return value > latest ? latest : value
  }
  const date = new Date(year, month - 1 + delta, 1)
  const value = monthKey(date.getFullYear(), date.getMonth() + 1)
  return value < earliest || value > latest ? period : value
}

function PeriodGrid({ annual, period, latest, choose }: {
  annual: boolean
  period: string
  latest: string
  choose: (period: string) => void
}) {
  const { t, locale } = useLocale()
  const [year, month] = period.split('-').map(Number)
  const [draft, setDraft] = useState(year)
  const lastYear = Number(latest.slice(0, 4))
  const years = Array.from({ length: lastYear - 2000 + 1 }, (_, i) => lastYear - i)
  if (annual) {
    return <div className="grid grid-cols-4 gap-2">
      {years.map(value => {
        const next = monthKey(value, month)
        return <Button key={value} type="button" className="h-10 px-1 tabular-nums"
          variant={value === year ? 'default' : 'outline'} aria-pressed={value === year}
          onClick={() => choose(next > latest ? latest : next)}>{value}</Button>
      })}
    </div>
  }
  const formatter = new Intl.DateTimeFormat(locale, { month: 'short' })
  return <>
    <div className="flex items-center gap-2">
      <Button type="button" variant="ghost" size="icon" aria-label={t('home.picker.previousYear')}
        disabled={draft <= 2000} onClick={() => setDraft(draft - 1)}><ChevronLeft size={16} /></Button>
      <select aria-label={t('home.picker.selectYear')} className="h-10 min-w-0 flex-1 rounded-lg border bg-card px-3 text-center text-sm font-semibold tabular-nums focus-visible:ring-2 focus-visible:ring-ring"
        value={draft} onChange={e => setDraft(Number(e.target.value))}>
        {years.map(value => <option key={value}>{value}</option>)}
      </select>
      <Button type="button" variant="ghost" size="icon" aria-label={t('home.picker.nextYear')}
        disabled={draft >= lastYear} onClick={() => setDraft(draft + 1)}><ChevronRight size={16} /></Button>
    </div>
    <div className="grid grid-cols-3 gap-2">
      {Array.from({ length: 12 }, (_, i) => {
        const value = monthKey(draft, i + 1)
        return <Button key={value} type="button" className="h-11 px-1"
          variant={value === period ? 'default' : 'outline'} aria-pressed={value === period}
          disabled={value > latest} onClick={() => choose(value)}>
          {formatter.format(new Date(draft, i, 1))}
        </Button>
      })}
    </div>
  </>
}

export function OverviewPeriodPicker({ scope, period, latest, onChange }: Props) {
  const { t, locale } = useLocale()
  const [open, setOpen] = useState(false)
  const date = useRef<HTMLButtonElement>(null)
  const swipe = useRef<{ id: number; x: number; y: number }>()
  const suppressClick = useRef(false)
  const lastWheel = useRef({ time: -Infinity, sign: 0 })
  const previous = adjacentOverviewPeriod(scope, period, latest, -1)
  const next = adjacentOverviewPeriod(scope, period, latest, 1)
  const annual = scope === 'year'
  const title = t(annual ? 'home.picker.selectYear' : 'home.picker.selectMonth')
  const [year, month] = period.split('-').map(Number)
  const label = new Intl.DateTimeFormat(locale, {
    year: 'numeric', month: annual ? undefined : 'short',
  }).format(new Date(year, month - 1, 1))

  // React's delegated wheel listener is passive. Only the date itself
  // consumes wheel events, leaving page scroll and browser zoom intact.
  useEffect(() => {
    const button = date.current
    if (!button || open) return
    const wheel = (event: WheelEvent) => {
      if (event.ctrlKey || event.metaKey || event.shiftKey || Math.abs(event.deltaX) >= Math.abs(event.deltaY)) return
      event.preventDefault()
      const sign = Math.sign(event.deltaY)
      const last = lastWheel.current
      lastWheel.current = { time: event.timeStamp, sign }
      if (sign === last.sign && event.timeStamp - last.time < 150) return
      const target = sign < 0 ? previous : next
      if (target !== period) onChange(scope, target)
    }
    button.addEventListener('wheel', wheel, { passive: false })
    return () => button.removeEventListener('wheel', wheel)
  }, [scope, period, previous, next, open, onChange])

  return <>
    <div className="order-last flex w-full flex-wrap items-center gap-1 md:contents">
      <div className="inline-flex items-center rounded-[10px] bg-muted p-1" role="group" aria-label={t('home.period')}>
        {(['month', 'year', 'all'] as const).map(value => (
          <button key={value} type="button" aria-pressed={scope === value} data-testid={'overview-scope-' + value}
            onClick={() => onChange(value, period)}
            className={`h-9 min-w-8 rounded-lg px-2 min-[370px]:min-w-10 min-[370px]:px-3 text-[13px] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring sm:h-7 ${scope === value
              ? 'bg-card font-semibold text-foreground shadow-sm'
              : 'font-medium text-muted-foreground hover:text-foreground'}`}>
            {t(value === 'all' ? 'home.scope.all' : 'home.picker.' + value)}
          </button>
        ))}
      </div>
      {scope !== 'all' && <div className="ml-auto inline-flex items-center md:order-2 md:ml-0 rounded-[10px] border bg-card">
        <Button type="button" variant="ghost" size="icon" className="size-9 min-[370px]:size-10 sm:size-[34px]"
          disabled={previous === period} aria-label={t(annual ? 'home.picker.previousYear' : 'calendar.prevMonth')}
          onClick={() => onChange(scope, previous)}><ChevronLeft size={16} /></Button>
        <Dialog open={open} onOpenChange={setOpen}>
          <DialogTrigger asChild>
            <Button ref={date} type="button" variant="ghost" data-testid="overview-period-picker"
              className="h-10 min-w-[96px] min-[370px]:min-w-[110px] touch-pan-x touch-pinch-zoom select-none gap-1 overflow-hidden px-1 min-[370px]:px-2 text-[13px] tabular-nums sm:h-[34px]"
              aria-label={title + ' · ' + label} aria-keyshortcuts="ArrowLeft ArrowRight"
              onKeyDown={event => {
                if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return
                if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return
                event.preventDefault()
                const target = event.key === 'ArrowLeft' ? previous : next
                if (target !== period) onChange(scope, target)
              }}
              onPointerDown={event => {
                suppressClick.current = false
                if (event.pointerType === 'mouse') return
                swipe.current = event.isPrimary ? { id: event.pointerId, x: event.clientX, y: event.clientY } : undefined
              }}
              onPointerMove={event => {
                const start = swipe.current
                if (start?.id !== event.pointerId) return
                const dy = event.clientY - start.y
                if (Math.abs(dy) > 8) suppressClick.current = true
                event.currentTarget.style.setProperty('--drag', (16 * dy / (24 + Math.abs(dy))) + 'px')
              }}
              onPointerCancel={event => {
                swipe.current = undefined
                event.currentTarget.style.removeProperty('--drag')
              }}
              onPointerUp={event => {
                const start = swipe.current
                if (start?.id !== event.pointerId) return
                swipe.current = undefined
                event.currentTarget.style.removeProperty('--drag')
                const dy = event.clientY - start.y
                if (Math.abs(dy) < 24 || Math.abs(dy) <= Math.abs(event.clientX - start.x)) return
                suppressClick.current = true
                const target = dy < 0 ? next : previous
                if (target !== period) onChange(scope, target)
              }}
              onClick={event => {
                if (event.detail && suppressClick.current) event.preventDefault()
              }}>
              <span aria-live="polite" className="motion-safe:translate-y-[var(--drag,0px)]">{label}</span>
              <ChevronDown size={14} aria-hidden className="text-muted-foreground" />
            </Button>
          </DialogTrigger>
          <DialogContent aria-describedby={undefined} className="max-h-[85dvh] max-w-sm overflow-y-auto p-5">
            <DialogHeader><DialogTitle>{title}</DialogTitle></DialogHeader>
            <PeriodGrid annual={annual} period={period} latest={latest} choose={target => {
              setOpen(false)
              if (target !== period) onChange(scope, target)
            }} />
          </DialogContent>
        </Dialog>
        <Button type="button" variant="ghost" size="icon" className="size-9 min-[370px]:size-10 sm:size-[34px]"
          disabled={next === period} aria-label={t(annual ? 'home.picker.nextYear' : 'calendar.nextMonth')}
          onClick={() => onChange(scope, next)}><ChevronRight size={16} /></Button>
      </div>}
    </div>
    {next !== period && <Button type="button" variant="ghost" size="sm"
      className="h-9 px-2 text-[13px] md:order-1" onClick={() => onChange(scope, latest)}>
      {t('home.picker.current')}
    </Button>}
  </>
}
