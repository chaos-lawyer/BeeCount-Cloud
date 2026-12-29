import { createContext, useContext, useEffect, useState, type ReactNode } from 'react'

type AppLayoutProps = {
  header: ReactNode
  children: ReactNode
}

const SidebarContext = createContext({ desktop: false, expanded: false, toggle: () => {} })
export const useSidebar = () => useContext(SidebarContext)

function useBreakpoint(minWidth: number) {
  const query = '(min-width: ' + minWidth + 'px)'
  const [matches, setMatches] = useState(() => typeof matchMedia !== 'undefined' && matchMedia(query).matches)
  useEffect(() => {
    const media = window.matchMedia(query)
    const update = () => setMatches(media.matches)
    update()
    media.addEventListener('change', update)
    return () => media.removeEventListener('change', update)
  }, [query])
  return matches
}

export function AppLayout({ header, children }: AppLayoutProps) {
  const desktop = useBreakpoint(960)
  const wide = useBreakpoint(1200)
  const [collapsed, setCollapsed] = useState(() => {
    try { return localStorage.getItem('beecount.sidebarCollapsed') === '1' } catch { return false }
  })
  const [showLabels, setShowLabels] = useState(false)
  const expanded = wide ? !collapsed : showLabels
  const toggle = () => {
    if (!wide) return setShowLabels(!showLabels)
    setCollapsed(!collapsed)
    try { localStorage.setItem('beecount.sidebarCollapsed', collapsed ? '0' : '1') } catch { /* Session only. */ }
  }

  return (
    <SidebarContext.Provider value={{ desktop, expanded, toggle }}>
      <div className="min-h-screen bg-background pl-[var(--rail)] text-foreground"
        style={{ '--rail': desktop ? (expanded ? '12.375rem' : '4.75rem') : '0px' } as React.CSSProperties}>
        {header}
        <main className="w-full px-3 pb-6 pt-4 sm:px-5 lg:px-6 xl:px-[30px] [&_h1]:scroll-mt-24">{children}</main>
      </div>
    </SidebarContext.Provider>
  )
}
