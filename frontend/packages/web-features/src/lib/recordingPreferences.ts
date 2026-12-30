import { useSyncExternalStore } from 'react'

const hideTagsKey = 'beecount:hide-recording-tags'
const preferCategoryAccountKey = 'beecount:prefer-category-account'
const eventName = 'beecount:recording-preferences'
// Keep the current tab usable when the browser denies persistent storage.
const unsaved = new Map<string, string>()

function readPreference(key: string) {
  if (unsaved.has(key)) return unsaved.get(key)
  try {
    return localStorage.getItem(key)
  } catch {
    return null
  }
}

function savePreference(key: string, value: string) {
  try {
    localStorage.setItem(key, value)
    unsaved.delete(key)
  } catch {
    unsaved.set(key, value)
  }
  window.dispatchEvent(new Event(eventName))
}

function subscribe(onChange: () => void) {
  window.addEventListener('storage', onChange)
  window.addEventListener(eventName, onChange)
  return () => {
    window.removeEventListener('storage', onChange)
    window.removeEventListener(eventName, onChange)
  }
}

export function useHideRecordingTags(): readonly [boolean, (value: boolean) => void] {
  const hidden = useSyncExternalStore(subscribe, () => readPreference(hideTagsKey) === 'true', () => false)
  return [hidden, value => savePreference(hideTagsKey, String(value))]
}

export function usePreferCategoryAccount(): readonly [boolean, (value: boolean) => void] {
  const enabled = useSyncExternalStore(subscribe, () => readPreference(preferCategoryAccountKey) !== 'false', () => true)
  return [enabled, value => savePreference(preferCategoryAccountKey, String(value))]
}

export type RecordingGrid = 'category' | 'account'

// Zero keeps the existing automatic account layout. CategorySelector needs a
// positive integer to group parents and place their children after each row.
export const columnOptions: Record<RecordingGrid, readonly number[]> = {
  category: [3, 4, 5, 6],
  account: [0, 1, 2, 3, 4],
}

export function recordingColumns(grid: RecordingGrid, value: string | null | undefined) {
  return columnOptions[grid].find(n => String(n) === value) ?? (grid === 'category' ? 4 : 0)
}

export function useRecordingColumns(grid: RecordingGrid) {
  const key = `beecount:recording-${grid}-columns`
  const columns = useSyncExternalStore(subscribe,
    () => recordingColumns(grid, readPreference(key)),
    () => recordingColumns(grid, null),
  )
  return [columns, (value: string) => savePreference(key, String(recordingColumns(grid, value)))] as const
}
