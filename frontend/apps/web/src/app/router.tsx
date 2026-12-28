import { type ReactNode } from 'react'
import { Navigate, useLocation } from 'react-router-dom'

interface RequireAuthProps {
  isAuthed: boolean
  children: ReactNode
}

// Only restore the statement inbox and an opaque statement ID. Ignore
// user-supplied redirect paths, hosts and unrelated query parameters.
export function loginDestination(state: unknown): string {
  const from = (state as { from?: { pathname?: string; search?: string } } | null)?.from
  const inbox = '/app/reconciliation'
  if (from?.pathname !== inbox) return '/app/overview'
  const id = new URLSearchParams(typeof from.search === 'string' ? from.search : '').get('statement')
  return id && /^[a-zA-Z0-9_-]{1,128}$/.test(id) ? inbox + '?statement=' + id : inbox
}

export function RequireAuth({ isAuthed, children }: RequireAuthProps) {
  const location = useLocation()
  if (!isAuthed) {
    return <Navigate to="/login" replace state={{ from: location }} />
  }
  return <>{children}</>
}
