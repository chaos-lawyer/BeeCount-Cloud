import { useSyncExternalStore } from 'react'
import { API_BASE } from '@beecount/api-client'
import { makeCacheScope } from '../lib/persistentCache'
import { Replica } from './db'
import { Workspace, type SyncState } from './workspace'

export type { Operation } from './db'
const initial: SyncState = {
  online: true, syncing: false, failed: false, unavailable: false, lastSync: 0, operations: [],
}
const listeners = new Set<() => void>()
let state = initial
let active: Workspace | undefined

export const getLocalSync = () => state
function subscribe(fn: () => void) {
  listeners.add(fn)
  return () => { listeners.delete(fn) }
}
function update(patch: Partial<SyncState>) {
  state = { ...state, ...patch }
  for (const fn of listeners) fn()
}

export function useLocalSync() {
  return useSyncExternalStore(subscribe, getLocalSync)
}

export function startWorkspace(uid: string, token: string) {
  if (!uid || typeof window === 'undefined') return
  update({ ...initial, online: navigator.onLine })
  active = new Workspace(uid, token, update)
  return active
}

export function stopWorkspace() {
  active?.dispose()
  active = undefined
  state = initial
}

export function clearWorkspace(uid: string, discard: boolean) {
  stopWorkspace()
  const db = new Replica(makeCacheScope(API_BASE, uid))
  void db.clear(discard).catch(() => {}).finally(() => db.close())
}

export async function checkPendingLogout() {
  try { await active?.beforeLogout() } catch { /* use the last known queue */ }
}

export function pollLocalWorkspace() {
  if (!active || state.unavailable) return false
  active.schedule(100)
  return true
}

export async function removeLocalLedger(uid: string, id: string) {
  if (active?.uid === uid) await active.removeLedger(id)
}

export function syncNow(rebuild = false) { active?.schedule(0, rebuild) }
export async function discardOperation(id: string) { await active?.resolve(id) }
export async function resolveOperation(id: string, revision: number) { await active?.resolve(id, revision) }
