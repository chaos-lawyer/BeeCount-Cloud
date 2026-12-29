import {
  ArrowLeftRight, CalendarDays, ChartPie, Grid2X2, LayoutDashboard, Menu, PanelLeftClose,
  PanelLeftOpen, Plus, ScrollText, Search, Settings, Tag, Users, Wallet, type LucideIcon,
} from 'lucide-react'
import { lazy, Suspense, useEffect, useMemo, useRef, useState } from 'react'
import { Link, useLocation, useNavigate } from 'react-router-dom'

import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  useT,
} from '@beecount/ui'
import { NAV_GROUPS, type AppSection } from '@beecount/web-features'

import { AnnualHost } from '../annual-story/AnnualHost'
import { AvatarDropdown, TOOLS } from '../components/AvatarDropdown'
import { NotificationCenter } from '../components/NotificationCenter'
import { useAuth } from '../context/AuthContext'

import { useLedgers } from '../context/LedgersContext'
import { parseRoute, routePath } from '../state/router'
import { useSidebar } from '../layout/AppLayout'
import { dispatchOpenNewTx } from '../lib/txDialogEvents'

// CommandPalette + AnnualReportLauncher 都不在首屏关键路径,只在用户主动
// 打开时才需要,懒加载省 ~150KB(framer-motion / cmdk / 年度报告整包)
const CommandPalette = lazy(() =>
  import('../components/CommandPalette').then((m) => ({ default: m.CommandPalette })),
)

const sectionIcons: Partial<Record<AppSection, LucideIcon>> = {
  overview: LayoutDashboard, transactions: ArrowLeftRight, categories: Grid2X2, tags: Tag, accounts: Wallet,
}
const toolbarButton = 'inline-flex size-9 shrink-0 items-center justify-center rounded-lg hover:bg-muted'

interface Props {
  onOpenLogs: () => void
  onOpenAbout: () => void
}

export function AppHeader({ onOpenLogs, onOpenAbout }: Props) {
  const t = useT()
  const { desktop, expanded, toggle } = useSidebar()
  const navigate = useNavigate()
  const location = useLocation()
  const { profileMe, isAdmin, logout, sessionUserId } = useAuth()
  const { ledgers, activeLedgerId, setActiveLedgerId, currentLedger } = useLedgers()
  const [annualReportOpen, setAnnualReportOpen] = useState(false)
  const [paletteOpen, setPaletteOpen] = useState(false)

  // Cmd+K (Mac) / Ctrl+K (其他) 打开命令面板
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault()
        setPaletteOpen((v) => !v)
        return
      }
      if (e.key === 'Escape' && paletteOpen) {
        setPaletteOpen(false)
      }
    }
    window.addEventListener('keydown', handler)
    return () => window.removeEventListener('keydown', handler)
  }, [paletteOpen])

  const currentSection: AppSection = useMemo(() => {
    const parsed = parseRoute(location.pathname)
    return parsed.kind === 'app' ? parsed.section : 'transactions'
  }, [location.pathname])

  const visibleNavGroups = useMemo(
    () => NAV_GROUPS.filter((group) => (group.key === 'admin' ? isAdmin : true)),
    [isAdmin]
  )
  const headerCoreItems = useMemo(
    () => visibleNavGroups.find((group) => group.key === 'bookkeeping')?.items || [],
    [visibleNavGroups]
  )
  const avatarMenuItems = useMemo(
    () => visibleNavGroups.find((g) => g.key === 'settings')?.items || [],
    [visibleNavGroups]
  )
  const pinKey = 'tools:pinned:' + sessionUserId
  const [pinned, setPinned] = useState<AppSection[]>([])
  useEffect(() => {
    try {
      const keys: unknown = JSON.parse(localStorage.getItem(pinKey) || '[]')
      setPinned(TOOLS.filter(tool => Array.isArray(keys) && keys.includes(tool.key)).map(tool => tool.key))
    } catch { setPinned([]) }
  }, [pinKey])
  const togglePin = (key: AppSection) => {
    const next = pinned.includes(key) ? pinned.filter(k => k !== key) : [...pinned, key]
    setPinned(next)
    try { localStorage.setItem(pinKey, JSON.stringify(next)) } catch { /* Session only. */ }
  }

  // React Router 的延迟加载页面会先挂出占位符。等目标标题就位后再移交焦点。
  const pendingHeading = useRef<AppSection | null>(null)
  useEffect(() => {
    if (pendingHeading.current !== currentSection) return
    pendingHeading.current = null
    const main = document.querySelector('main')
    if (!main) return
    let observer: MutationObserver | undefined
    const focus = () => {
      const heading = main.querySelector<HTMLElement>('h1, [data-page-heading], h2, h3')
      if (!heading) return false
      heading.tabIndex = -1
      heading.focus({ preventScroll: true })
      heading.scrollIntoView({ block: 'nearest' })
      observer?.disconnect()
      return true
    }
    const frame = requestAnimationFrame(() => {
      if (focus()) return
      observer = new MutationObserver(focus)
      observer.observe(main, { childList: true, subtree: true })
    })
    const timer = window.setTimeout(() => observer?.disconnect(), 5000)
    return () => {
      window.clearTimeout(timer)
      cancelAnimationFrame(frame)
      observer?.disconnect()
    }
  }, [location.key, currentSection])

  const goToSection = (section: AppSection) => {
    pendingHeading.current = section
    navigate(routePath({ kind: 'app', ledgerId: '', section }))
  }

  const avatar = profileMe?.email && (
    <AvatarDropdown
      sidebar={desktop}
      expanded={expanded}
      profileMe={{
        email: profileMe.email, display_name: profileMe.display_name ?? null,
        avatar_url: profileMe.avatar_url ?? null, avatar_version: profileMe.avatar_version ?? null,
      }}
      currentSection={currentSection}
      isAdminUser={isAdmin}
      avatarMenuItems={avatarMenuItems}
      pinned={pinned}
      onPin={togglePin}
      onNavigate={goToSection}
      onLogout={logout}
      onOpenAbout={onOpenAbout}
      onOpenAnnualReport={() => setAnnualReportOpen(true)}
    />
  )
  const activeLabel = t(expanded ? 'home.collapseRail' : 'home.expandRail')
  const tools = [...TOOLS].sort((a, b) => Number(pinned.includes(b.key)) - Number(pinned.includes(a.key)))
  const railItem = (section: AppSection, label: string, Icon: LucideIcon) => {
    const selected = currentSection === section || (section === 'settings-profile' && currentSection.startsWith('settings-'))
    return (
      <button key={section} type="button" title={label} aria-label={label}
        aria-current={selected ? 'page' : undefined} onClick={() => goToSection(section)}
        className={`flex min-h-11 w-full items-center gap-3 rounded-[9px] py-2 text-left text-sm transition-colors focus-visible:outline-white ${
          expanded ? 'px-3.5' : 'justify-center'
        } ${selected ? 'bg-white/10 font-semibold text-[#ffda51]' : 'text-[#d0dde1] hover:bg-white/10 hover:text-white'}`}>
        <Icon aria-hidden className="size-[19px] shrink-0" />
        {expanded && <span className="min-w-0 break-words">{label}</span>}
      </button>
    )
  }

  return (
    <>
      {desktop && (
        <aside className="fixed inset-y-0 left-0 z-40 flex w-[var(--rail)] flex-col bg-[#142c35] px-3 pb-3 dark:bg-[#13262e]">
          <button type="button" aria-label={t('shell.goHome')} onClick={() => goToSection('overview')}
            className={`flex h-[82px] shrink-0 items-center gap-2.5 text-white ${expanded ? 'px-1.5' : 'justify-center'}`}>
            <img alt="" className="size-[34px] shrink-0 rounded-[11px] bg-[#f8c91c]" src="/branding/logo.svg" />
            {expanded && <span className="text-left text-[18px] font-bold leading-tight">{t('shell.appName')}</span>}
          </button>
          <nav aria-label={t('nav.group.bookkeeping')} className="flex-1 space-y-1 overflow-y-auto py-3">
            {headerCoreItems.map(item => railItem(item.key, t(item.labelKey), sectionIcons[item.key] || Grid2X2))}
            {expanded
              ? <div className="px-3.5 pb-1.5 pt-5 text-xs font-medium text-[#b0c5cc]">{t('home.ledgerTools')}</div>
              : <div className="py-2"><div className="mx-2 border-t border-white/15" /></div>}
            {tools.map(tool => railItem(tool.key, t(tool.label), tool.key === 'budgets' ? ChartPie : tool.icon))}
          </nav>
          <div className="shrink-0">
            {railItem('settings-profile', t('nav.group.settings'), Settings)}
            {avatar && <div className="mt-3 border-t border-white/15 px-1 pt-3">{avatar}</div>}
          </div>
        </aside>
      )}

      <header className="sticky top-0 z-40 flex min-h-14 items-center justify-between gap-1 border-b bg-card px-2 sm:gap-3 sm:px-5 md:min-h-[70px] xl:pl-6 xl:pr-[30px]">
        <div className="flex min-w-0 items-center sm:gap-2">
          {desktop ? (
            <button type="button" onClick={toggle} aria-expanded={expanded} aria-label={activeLabel}
              title={activeLabel} className={toolbarButton}>
              {expanded ? <PanelLeftClose size={18} /> : <PanelLeftOpen size={18} />}
            </button>
          ) : (
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <button type="button" className={toolbarButton} aria-label={t('shell.more')}><Menu size={19} /></button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="start" className="max-h-[75dvh] w-56 overflow-y-auto">
                <DropdownMenuLabel>{t('nav.group.bookkeeping')}</DropdownMenuLabel>
                {headerCoreItems.map(item => (
                  <DropdownMenuItem key={item.key} onSelect={() => goToSection(item.key)}>{t(item.labelKey)}</DropdownMenuItem>
                ))}
                <DropdownMenuSeparator />
                <DropdownMenuLabel>{t('home.ledgerTools')}</DropdownMenuLabel>
                {tools.map(tool => (
                  <DropdownMenuItem key={tool.key} onSelect={() => goToSection(tool.key)}>{t(tool.label)}</DropdownMenuItem>
                ))}
                <DropdownMenuItem onSelect={() => goToSection('calendar')}>{t('nav.calendar')}</DropdownMenuItem>
                {isAdmin && <DropdownMenuItem onSelect={onOpenLogs}>{t('logs.open')}</DropdownMenuItem>}
              </DropdownMenuContent>
            </DropdownMenu>
          )}
          <div className="hidden h-4 border-l sm:block" aria-hidden />
          {ledgers.length ? (
            <Select value={activeLedgerId || undefined} onValueChange={setActiveLedgerId}>
              <SelectTrigger aria-label={t('shell.ledger')}
                className="w-auto min-w-0 max-w-[min(32vw,22rem)] gap-1 truncate border-0 bg-transparent px-1 text-sm font-semibold shadow-none hover:bg-muted sm:gap-2 sm:px-2 sm:text-[15px] [&>span]:min-w-0">
                <SelectValue placeholder={t('shell.ledger')} />
              </SelectTrigger>
              <SelectContent>
                {ledgers.map(ledger => (
                  <SelectItem key={ledger.ledger_id} value={ledger.ledger_id}>
                    <span className="inline-flex max-w-full items-center gap-1.5 align-middle">
                      <span className="truncate">{ledger.ledger_name}</span>
                      {ledger.is_shared && <span className="inline-flex shrink-0 items-center gap-1 text-xs text-muted-foreground">
                        <Users className="size-3.5" />{ledger.member_count || 1}
                      </span>}
                    </span>
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          ) : (
            <button type="button" onClick={() => navigate('/app/ledgers?create=1')}
              className="flex h-9 min-w-0 items-center gap-1 rounded-lg bg-secondary px-2 text-sm font-medium text-secondary-foreground">
              <Plus className="size-4 shrink-0" /><span className="truncate">{t('shell.ledger.empty')}</span>
            </button>
          )}
        </div>

        <div className="flex shrink-0 items-center gap-0 sm:gap-1.5">
          <button type="button" title={t('cmdk.headerButton')} aria-label={t('cmdk.headerButton')}
            onClick={() => setPaletteOpen(true)}
            className="inline-flex h-9 w-9 items-center justify-center gap-2 rounded-lg text-muted-foreground hover:bg-muted sm:w-auto sm:border sm:bg-background/60 sm:px-3 sm:text-[13px] lg:w-48 xl:w-60">
            <Search className="size-[17px]" />
            <span className="hidden flex-1 text-left sm:inline">{t('cmdk.headerButton')}</span>
            <kbd className="hidden rounded-md border bg-card px-1.5 py-px font-sans text-xs md:inline">
              {navigator.platform.includes('Mac') ? '⌘ K' : '⌃ K'}
            </kbd>
          </button>
          <Link to="/app/calendar" title={t('nav.calendar')} aria-label={t('nav.calendar')}
            className="hidden size-9 items-center justify-center rounded-lg hover:bg-muted sm:flex">
            <CalendarDays className="size-[19px]" />
          </Link>
          {tools.filter(tool => pinned.includes(tool.key)).map(({ key, icon: Icon, label }) => (
            <button type="button" key={key} title={t(label)} aria-label={t(label)}
              aria-current={currentSection === key ? 'page' : undefined} onClick={() => goToSection(key)}
              className="hidden size-9 items-center justify-center rounded-lg hover:bg-muted aria-[current=page]:bg-secondary xl:flex">
              <Icon size={18} />
            </button>
          ))}
          <NotificationCenter />
          {isAdmin && desktop && (
            <button type="button" title={t('logs.open')} aria-label={t('logs.open')}
              onClick={onOpenLogs} className={toolbarButton}><ScrollText size={18} /></button>
          )}
          {ledgers.some((ledger) => ledger.role === 'owner' || ledger.role === 'editor') && (
            <button type="button" aria-label={t('cmdk.action.newTransaction')} title={t('cmdk.action.newTransaction')}
              onClick={() => dispatchOpenNewTx()}
              className="mx-1 inline-flex h-[38px] shrink-0 items-center justify-center gap-1.5 rounded-[10px] bg-primary px-2.5 text-sm font-semibold text-primary-foreground hover:brightness-95 sm:ml-2 sm:mr-0 sm:px-4">
              <Plus className="size-[18px]" /><span className="hidden sm:inline">{t('cmdk.action.newTransaction')}</span>
            </button>
          )}
          {!desktop && avatar}
        </div>
      </header>
      {currentLedger && (profileMe || annualReportOpen) && (
        <AnnualHost
          key={sessionUserId}
          manual={annualReportOpen}
          close={() => setAnnualReportOpen(false)}
          onHome={currentSection === 'overview'}
          eligible={!!profileMe && !paletteOpen && !location.search && !location.hash}
        />
      )}
      {paletteOpen ? (
        <Suspense fallback={null}>
          <CommandPalette
            open={paletteOpen}
            onClose={() => setPaletteOpen(false)}
            onOpenAnnualReport={() => setAnnualReportOpen(true)}
          />
        </Suspense>
      ) : null}
    </>
  )
}
