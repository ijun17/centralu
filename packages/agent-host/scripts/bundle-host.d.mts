export function asciiOnly(script: string): string
export function hostScript(o: { root: string; buildId: string }): Promise<string>
export function bundleHostScript(o: { root: string; outfile: string; buildId: string }): Promise<void>
export const HOST_NODE_FLAGS: string[]
export function bundleInfoText(o: { root: string; buildId: string }): string
