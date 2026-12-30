// Page-level keys must never leak out of a modal, an editor or menu typeahead.
export function pageKey(event: KeyboardEvent, key: string) {
  if (event.key.toLowerCase() !== key || event.defaultPrevented || event.isComposing || event.keyCode === 229 ||
    event.repeat || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return false
  const target = event.target
  if (target instanceof HTMLElement && target.isContentEditable) return false
  if (target instanceof Element && target.closest(
    'input, textarea, select, [role="textbox"], [role="combobox"], [role="searchbox"], [role="spinbutton"]'
  )) return false
  return !document.querySelector(
    'dialog[open], [role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"], [data-radix-popper-content-wrapper]'
  )
}
