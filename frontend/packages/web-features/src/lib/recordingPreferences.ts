import { useSyncExternalStore } from 'react'

const key = 'beecount:hide-recording-tags'
const eventName = 'beecount:recording-preferences'

function subscribe(onChange: () => void) {
  window.addEventListener('storage', onChange)
  window.addEventListener(eventName, onChange)
  return () => {
    window.removeEventListener('storage', onChange)
    window.removeEventListener(eventName, onChange)
  }
}

export function useHideRecordingTags(): readonly [boolean, (value: boolean) => void] {
  const hidden = useSyncExternalStore(subscribe, () => localStorage.getItem(key) === 'true', () => false)
  return [hidden, (value) => {
    localStorage.setItem(key, String(value))
    window.dispatchEvent(new Event(eventName))
  }]
}
