import { Home, LayoutGrid, Receipt, Tag, Wallet } from 'lucide-react'

import type { AppSection } from '@beecount/web-features'
import { useT } from '@beecount/ui'

interface Props {
  activeSection: AppSection
  onNavigate: (section: AppSection) => void
}

// Keep the five thumb-friendly destinations independent of desktop preferences.
export function MobileBottomNav({ activeSection, onNavigate }: Props) {
  const t = useT()

  const tabs: Array<{ section: AppSection; label: string; Icon: typeof Home }> = [
    { section: 'overview', label: t('nav.overview'), Icon: Home },
    { section: 'transactions', label: t('nav.transactions'), Icon: Receipt },
    { section: 'accounts', label: t('nav.accounts'), Icon: Wallet },
    { section: 'categories', label: t('nav.categories'), Icon: LayoutGrid },
    { section: 'tags', label: t('nav.tags'), Icon: Tag }
  ]

  return (
    <nav
      className="fixed inset-x-0 bottom-0 z-40 border-t border-border bg-card md:hidden"
      style={{ paddingBottom: 'env(safe-area-inset-bottom)' }}
    >
      <div className="mx-auto flex max-w-3xl items-stretch">
        {tabs.map(({ section, label, Icon }) => {
          const active = activeSection === section
          return (
            <button
              key={section}
              type="button"
              onClick={() => onNavigate(section)}
              aria-current={active ? 'page' : undefined}
              className={`flex min-h-16 min-w-0 flex-1 flex-col items-center justify-center gap-0.5 py-1.5 text-xs transition-colors ${
                active ? 'font-semibold text-foreground' : 'font-medium text-muted-foreground'
              }`}
            >
              <span className={`grid h-[30px] w-[52px] max-w-full place-items-center rounded-full ${active ? 'bg-secondary text-secondary-foreground' : ''}`}>
                <Icon className="size-5" aria-hidden strokeWidth={active ? 2.3 : 1.8} />
              </span>
              <span className="max-w-full truncate px-1">{label}</span>
            </button>
          )
        })}
      </div>
    </nav>
  )
}
