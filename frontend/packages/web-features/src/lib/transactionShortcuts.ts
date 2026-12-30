type Key = Pick<KeyboardEvent, 'key' | 'code' | 'ctrlKey' | 'metaKey' | 'shiftKey' | 'altKey'
  | 'isComposing' | 'keyCode' | 'repeat' | 'defaultPrevented'>

// Some input methods report only keyCode 229 for the Enter that commits a candidate.
export function composingOrHandled(event: Key) {
  return event.isComposing || event.keyCode === 229 || event.defaultPrevented || event.repeat
}

export function transactionShortcut(event: Key, plainEnter: boolean) {
  if (composingOrHandled(event) || event.shiftKey) return
  if (event.altKey) {
    if (event.ctrlKey || event.metaKey) return // includes AltGraph
    // Option on macOS can change event.key to a symbol. Use the physical key for these bindings.
    switch (event.code) {
      case 'Digit1': return 'expense'
      case 'Digit2': return 'income'
      case 'Digit3': return 'transfer'
      case 'KeyA': return 'amount'
      case 'KeyC': return 'category'
      case 'KeyM': return 'note'
    }
    return
  }
  if (event.key !== 'Enter' || (event.metaKey && event.ctrlKey)) return
  if (event.ctrlKey || event.metaKey) return 'again'
  if (plainEnter) return 'save'
}
