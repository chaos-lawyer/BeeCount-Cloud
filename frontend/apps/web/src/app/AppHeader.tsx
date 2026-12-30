import { CalendarDays, Plus, Search } from 'lucide-react'
import { lazy, Suspense, useEffect, useMemo, useRef, useState } from 'react'
import { Link, useLocation, useNavigate } from 'react-router-dom'

import { useT } from '@beecount/ui'
import { NAV_GROUPS, type AppSection } from '@beecount/web-features'

import { AnnualHost } from '../annual-story/AnnualHost'
import { AvatarDropdown } from '../components/AvatarDropdown'
import { LocalSyncStatus } from '../components/LocalSyncStatus'
import { NotificationCenter } from '../components/NotificationCenter'
import { useAuth } from '../context/AuthContext'
import { useLedgers } from '../context/LedgersContext'
import { parseRoute, routePath } from '../state/router'
import { LedgerSwitcher } from '../layout/LedgerSwitcher'
import { PrimaryNavigation } from '../layout/PrimaryNavigation'
import { pageKey } from '../lib/pageShortcuts'
import { dispatchOpenNewTx } from '../lib/txDialogEvents'

// CommandPalette + AnnualReportLauncher 都不在首屏关键路径,只在用户主动
// 打开时才需要,懒加载省 ~150KB(framer-motion / cmdk / 年度报告整包)
const CommandPalette = lazy(() =>
  import('../components/CommandPalette').then((m) => ({ default: m.CommandPalette })),
)

interface Props {
  onOpenLogs: () => void
  onOpenAbout: () => void
}

export function AppHeader({ onOpenLogs, onOpenAbout }: Props) {
  const t = useT()
  const navigate = useNavigate()
  const location = useLocation()
  const { profileMe, isAdmin, logout, sessionUserId } = useAuth()
  const { ledgers, currentLedger } = useLedgers()
  const [annualReportOpen, setAnnualReportOpen] = useState(false)
  const [paletteOpen, setPaletteOpen] = useState(false)

  const currentSection: AppSection = useMemo(() => {
    const parsed = parseRoute(location.pathname)
    return parsed.kind === 'app' ? parsed.section : 'transactions'
  }, [location.pathname])

  const canRecord = ledgers.some(ledger => ledger.role === 'owner' || ledger.role === 'editor')
  // Calendar handles N itself to preserve the highlighted day.
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.repeat || e.isComposing || e.keyCode === 229) return
      if (canRecord && currentSection !== 'calendar' && !paletteOpen && pageKey(e, 'n')) {
        e.preventDefault()
        dispatchOpenNewTx()
        return
      }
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
  }, [paletteOpen, canRecord, currentSection])

  const avatarMenuItems = NAV_GROUPS.find(group => group.key === 'settings')?.items ?? []
  const [scrolled, setScrolled] = useState(false)
  useEffect(() => {
    const update = () => setScrolled(window.scrollY > 4)
    update()
    window.addEventListener('scroll', update, { passive: true })
    return () => window.removeEventListener('scroll', update)
  }, [])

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
      profileMe={{
        email: profileMe.email, display_name: profileMe.display_name ?? null,
        avatar_url: profileMe.avatar_url ?? null, avatar_version: profileMe.avatar_version ?? null,
      }}
      currentSection={currentSection}
      isAdminUser={isAdmin}
      avatarMenuItems={avatarMenuItems}
      onNavigate={goToSection}
      onLogout={logout}
      onOpenAbout={onOpenAbout}
      onOpenLogs={onOpenLogs}
    />
  )

  return (
    <>
      <div className="sticky top-0 z-40 bg-background pb-3 pt-2 md:py-4">
        <header className={`flex h-[52px] items-center gap-0.5 rounded-[14px] border bg-card px-1.5 transition-shadow duration-[180ms] sm:gap-2 sm:px-3 md:h-[60px] md:gap-3 md:px-4 ${scrolled ? 'shadow-soft' : ''}`}>
          <div className="order-1 flex min-w-0 flex-1 items-center md:flex-none md:gap-2">
            <button type="button" aria-label={t('shell.goHome')} onClick={() => goToSection('overview')}
              className="hidden h-9 shrink-0 items-center gap-2 rounded-lg md:flex">
              <img alt="" className="size-7 shrink-0" src="/branding/logo.svg" />
              <span className="hidden text-base font-semibold tracking-tight min-[960px]:block">{t('shell.appName')}</span>
            </button>
            <div className="hidden h-4 border-l md:block" aria-hidden />
            <LedgerSwitcher onCreate={() => navigate('/app/ledgers?create=1')} onManage={() => goToSection('ledgers')} />
          </div>
          <PrimaryNavigation current={currentSection} goTo={goToSection} onAnnualReport={() => setAnnualReportOpen(true)} />
          <div className="order-3 flex shrink-0 items-center gap-0.5 sm:gap-1.5">
            <button type="button" title={t('cmdk.headerButton')} aria-label={t('cmdk.headerButton')}
              onClick={() => setPaletteOpen(true)}
              className="inline-flex size-8 items-center justify-center gap-2 rounded-lg text-muted-foreground hover:bg-muted md:size-9 min-[1200px]:w-40 min-[1200px]:border min-[1200px]:bg-background/70 min-[1200px]:px-3 min-[1440px]:w-52">
              <Search size={17} aria-hidden />
              <span className="hidden flex-1 text-left text-[13px] min-[1200px]:inline">{t('cmdk.headerButton')}</span>
              <kbd className="hidden rounded-md border bg-card px-1.5 py-0.5 font-sans text-[11px] min-[1200px]:inline">
                {navigator.platform.includes('Mac') ? '⌘ K' : 'Ctrl K'}
              </kbd>
            </button>
            <Link to="/app/calendar" title={t('nav.calendar')} aria-label={t('nav.calendar')}
              aria-current={currentSection === 'calendar' ? 'page' : undefined}
              className="hidden size-9 items-center justify-center rounded-lg hover:bg-muted aria-[current=page]:bg-secondary aria-[current=page]:text-secondary-foreground md:flex">
              <CalendarDays size={18} aria-hidden />
            </Link>
            <LocalSyncStatus />
            <NotificationCenter />
            {canRecord && (
              <button type="button" aria-label={t('cmdk.action.newTransaction')} title={t('cmdk.action.newTransaction') + ' (N)'} aria-keyshortcuts="N"
                onClick={() => dispatchOpenNewTx()}
                className="inline-flex size-8 shrink-0 items-center justify-center gap-1.5 rounded-[10px] bg-primary text-sm font-semibold text-primary-foreground hover:brightness-95 sm:mx-1 sm:h-9 sm:w-auto sm:px-3">
                <Plus size={18} aria-hidden /><span className="hidden sm:inline">{t('accounts.button.record')}</span>
              </button>
            )}
            {avatar}
          </div>
        </header>
      </div>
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
