import type { ReactNode } from 'react'
import { useAuth } from '../context/AuthContext'
import { NavigationPreferences } from './NavigationPreferences'

type AppLayoutProps = {
  header: ReactNode
  children: ReactNode
}

export function AppLayout({ header, children }: AppLayoutProps) {
  const { sessionUserId } = useAuth()
  return (
    <NavigationPreferences key={sessionUserId} userId={sessionUserId}>
      <div className="mx-auto min-h-screen max-w-[1648px] bg-background px-3 pb-6 text-foreground md:px-6">
        {header}
        <main className="w-full">{children}</main>
      </div>
    </NavigationPreferences>
  )
}
