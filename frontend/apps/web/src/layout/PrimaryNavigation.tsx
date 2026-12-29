import { useLayoutEffect, useRef, useState } from 'react'
import { CalendarDays, ChevronDown, Menu, SlidersHorizontal, Sparkles } from 'lucide-react'
import type { AppSection } from '@beecount/web-features'
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger, useT,
} from '@beecount/ui'

import { countFittingLinks } from '../lib/topNavigation'
import { useNavigationPreferences } from './NavigationPreferences'

const menuItem = 'gap-2 rounded-lg px-3 py-2 focus:bg-muted focus:text-foreground'
const tab = 'flex h-9 shrink-0 items-center justify-center gap-1 whitespace-nowrap rounded-full px-3 text-sm font-medium transition-colors duration-[180ms] min-[1200px]:px-3.5'
const active = 'bg-secondary text-secondary-foreground'
const inactive = 'text-muted-foreground hover:bg-muted hover:text-foreground'

export function PrimaryNavigation({ current, goTo, onAnnualReport }: {
  current: AppSection
  goTo: (page: AppSection) => void
  onAnnualReport: () => void
}) {
  const t = useT()
  const { items, edit } = useNavigationPreferences()
  const nav = useRef<HTMLElement>(null)
  const more = useRef<HTMLButtonElement>(null)
  const [count, setCount] = useState(0)
  const tabs = items.filter(item => item.visible)

  // Use the actual space between ledger and toolbar. Keep overflowed labels
  // measurable so locale, font and zoom changes can move them back in place.
  useLayoutEffect(() => {
    const bar = nav.current!
    const trigger = more.current!
    const labels = Array.from(bar.querySelectorAll<HTMLElement>('[data-nav-link]'))
    function fit() {
      const gap = parseFloat(getComputedStyle(bar).columnGap) || 0
      const width = bar.getBoundingClientRect().width - trigger.getBoundingClientRect().width
      setCount(countFittingLinks(width, labels.map(label => label.getBoundingClientRect().width), gap))
    }
    fit()
    const observer = new ResizeObserver(fit)
    for (const el of [bar, trigger, ...labels]) observer.observe(el)
    return () => observer.disconnect()
  }, [items, t])

  const overflow = [...tabs.slice(count), ...items.filter(item => !item.visible)]
  const inMenu = overflow.some(item => item.key === current)
  return (
    <nav ref={nav} aria-label={t('nav.group.bookkeeping')}
      className="relative flex shrink-0 items-center justify-center gap-1 md:order-2 md:min-w-0 md:flex-1">
      {tabs.map(({ key, labelKey }, index) => (
        <button type="button" key={key} data-nav-link={key} onClick={() => goTo(key)}
          aria-current={current === key && index < count ? 'page' : undefined}
          aria-hidden={index >= count || undefined} tabIndex={index >= count ? -1 : 0}
          className={`${tab} hidden md:flex ${current === key ? active : inactive} ${index >= count ? 'invisible absolute left-0' : ''}`}>
          {t(labelKey)}
        </button>
      ))}
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <button type="button" aria-label={t('shell.more')} ref={more}
            className={`${tab} max-md:w-8 max-md:px-1 max-md:text-muted-foreground ${inMenu ? 'md:bg-secondary md:text-secondary-foreground' : inactive}`}>
            <Menu aria-hidden size={18} className="md:hidden" />
            <span className="hidden md:inline">{t('shell.more')}</span>
            <ChevronDown className="hidden md:block" size={14} aria-hidden />
          </button>
        </DropdownMenuTrigger>
        <DropdownMenuContent sideOffset={10} collisionPadding={10}
          className="max-h-[var(--radix-dropdown-menu-content-available-height)] w-56 overflow-y-auto rounded-xl p-1.5 shadow-lg">
          {overflow.map(item => (
            <DropdownMenuItem key={item.key} onSelect={() => goTo(item.key)}
              aria-current={current === item.key ? 'page' : undefined}
              className={`${menuItem} aria-[current=page]:bg-secondary aria-[current=page]:text-secondary-foreground`}>
              {t(item.labelKey)}
            </DropdownMenuItem>
          ))}
          <DropdownMenuItem onSelect={() => goTo('calendar')} className={`${menuItem} md:hidden`}>
            <CalendarDays size={16} aria-hidden />{t('nav.calendar')}
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={onAnnualReport} className={menuItem}>
            <Sparkles size={16} aria-hidden />{t('nav.annualReport')}
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem onSelect={() => edit(more.current!)} className={menuItem}>
            <SlidersHorizontal size={16} aria-hidden />{t('navigation.edit')}
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </nav>
  )
}
