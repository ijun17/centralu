/** A row's press, then the menu closed: `pick(onRename)` for each row of a menu given `pick = thenClose(onClose)` */
export const thenClose = (onClose: () => void) => (fn: () => void) => () => {
  fn()
  onClose()
}

/** The line that sets a menu's parts apart: its dangerous action (Delete, Archive) from the everyday ones */
export function MenuDivider() {
  return <div className="my-1 border-t border-line" />
}
