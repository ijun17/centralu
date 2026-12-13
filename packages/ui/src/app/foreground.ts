export function isForeground(hasFocus: boolean, visibility: DocumentVisibilityState): boolean {
  return hasFocus && visibility === 'visible'
}
