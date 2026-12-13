export function frameDragEndInPage(nav: unknown = typeof navigator === 'undefined' ? undefined : navigator): boolean {
  return typeof nav === 'object' && nav !== null && 'userAgentData' in nav
}
